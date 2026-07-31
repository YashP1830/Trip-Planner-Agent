import os
import re
import json
import requests
from datetime import datetime, timedelta
from dotenv import load_dotenv

# --- Load Environment Variables ---
load_dotenv()

from langchain_core.tools import tool
from langchain_tavily import TavilySearch
from langchain_community.utilities import OpenWeatherMapAPIWrapper
from serpapi import GoogleSearch 


tavily_search = TavilySearch(max_results=3)

MONTHS = ["january", "february", "march", "april", "may", "june",
          "july", "august", "september", "october", "november", "december"]


def _season_dates(time_of_year: str, nights: int = 1):
    """
    Turn "December 2026" / "December" into concrete check-in dates.

    Hotel pricing is highly seasonal, so querying a fixed "30 days from now"
    returned rates for entirely the wrong time of year. Unparseable or empty
    input falls back to that old behaviour rather than failing.
    """
    default_in = datetime.now() + timedelta(days=30)
    text = (time_of_year or "").strip().lower()
    if not text:
        return default_in.strftime("%Y-%m-%d"), (default_in + timedelta(days=nights)).strftime("%Y-%m-%d")

    month = next((i + 1 for i, m in enumerate(MONTHS) if m in text), None)
    if month is None:
        return default_in.strftime("%Y-%m-%d"), (default_in + timedelta(days=nights)).strftime("%Y-%m-%d")

    year_match = re.search(r"(20\d{2})", text)
    now = datetime.now()
    year = int(year_match.group(1)) if year_match else now.year
    # No explicit year and the month has already passed -> they mean next year.
    if not year_match and month < now.month:
        year += 1

    try:
        start = datetime(year, month, 15)
    except ValueError:
        return default_in.strftime("%Y-%m-%d"), (default_in + timedelta(days=nights)).strftime("%Y-%m-%d")
    return start.strftime("%Y-%m-%d"), (start + timedelta(days=nights)).strftime("%Y-%m-%d")


def _tavily_content(query: str) -> str:
    """
    Extract joined page content from a Tavily search.

    langchain_tavily.TavilySearch returns a DICT shaped {"results": [...], ...},
    not a bare list. Iterating the dict directly yields its string keys, so
    `res.get("content")` raised AttributeError on every single call -- swallowed
    by the callers' broad `except`, which is why safety and transport data
    silently fell back to canned text 100% of the time.
    """
    raw = tavily_search.invoke({"query": query})

    if isinstance(raw, dict):
        results = raw.get("results", [])
    elif isinstance(raw, list):
        results = raw
    else:
        return str(raw)

    parts = []
    for item in results:
        if isinstance(item, dict):
            parts.append(item.get("content", "") or "")
        elif isinstance(item, str):
            parts.append(item)
    return " ".join(p for p in parts if p)

# --- 1. Weather Tool ---
@tool
def get_weather_forecast(place: str, days: int, time_of_year: str = "") -> str:
    """Fetches a weather snapshot, framed by the season the traveller is going in."""
    season_note = f" Travelling in {time_of_year}." if time_of_year else ""
    if not os.environ.get("OPENWEATHERMAP_API_KEY"):
        return json.dumps({
            "forecast": f"Mild weather expected over {days} days.{season_note}",
            "avg_temp": "22°C", "season": time_of_year, "note": "Demo Mode",
        })
        
    try:
        weather_wrapper = OpenWeatherMapAPIWrapper()
        raw_weather = weather_wrapper.run(place)
        # Live current conditions only cover the next few days. When the trip is
        # months out, the season the traveller actually chose matters more than
        # today's reading, so both are returned and labelled.
        return json.dumps({
            "forecast": raw_weather + season_note,
            "avg_temp": "Calculated via forecast report",
            "season": time_of_year,
            "note": ("Current conditions; trip is planned for "
                     f"{time_of_year}." if time_of_year else "Current conditions."),
        })
    except Exception as e:
        return json.dumps({"forecast": f"Forecast metrics unavailable right now.", "avg_temp": "N/A", "error": str(e)})


# --- 2. Accommodation Tool (SerpApi Google Hotels) ---
@tool
def get_accommodation_cost(place: str, budget: str, time_of_year: str = "") -> str:
    """Finds live hotel offers and pricing ranges using SerpApi Google Hotels."""
    api_key = os.environ.get("SERPAPI_API_KEY")
    check_in, check_out = _season_dates(time_of_year)
    check_in_date, check_out_date = check_in, check_out

    if not api_key:
        details = {"Low": "Hostels/Homestays ($25/night)", "Mid": "3-Star Hotel ($95/night)", "High": "Luxury Resort ($350/night)"}
        return json.dumps({"option": details.get(budget, "Standard Hotel Option"), "note": "No API Key"})

    params = {
        "engine": "google_hotels",
        "q": place,
        "check_in_date": check_in_date,
        "check_out_date": check_out_date,
        "currency": "USD",
        "api_key": api_key
    }

    try:
        search = GoogleSearch(params)
        results = search.get_dict()
        
        if "properties" in results and len(results["properties"]) > 0:
            properties = results["properties"]
            if budget == "Low":
                selected = properties[-1] 
            elif budget == "High":
                selected = properties[0]  
            else:
                selected = properties[len(properties)//2]
                
            hotel_name = selected.get("name", "Standard Hotel")
            price = selected.get("rate_per_night", {}).get("lowest", "N/A")
            
            return json.dumps({
                "option": f"Live offer: {hotel_name}",
                "estimated_cost_per_night": f"{price}"
            })
            
        raise ValueError("No properties found.")
    except Exception:
        details = {"Low": "Hostels/Homestays ($25/night)", "Mid": "3-Star Hotel ($95/night)", "High": "Luxury Resort ($350/night)"}
        return json.dumps({"option": details.get(budget, "Standard Hotel Option"), "note": "Fallback active"})


# --- 3. Media & Visuals Tool ---
@tool
def get_location_images(place: str) -> str:
    """Fetches high-quality display image URLs directly matching the destination via Unsplash API."""
    access_key = os.environ.get("UNSPLASH_ACCESS_KEY")
    if not access_key:
        return json.dumps({"image_url": "https://images.unsplash.com/photo-1506461883276-594a12b11cc3"})

    try:
        url = f"https://api.unsplash.com/search/photos?query={place}&per_page=1"
        headers = {"Authorization": f"Client-ID {access_key}"}
        response = requests.get(url, headers=headers, timeout=10)
        
        if response.status_code == 200:
            data = response.json()
            if data.get("results"):
                img_url = data["results"][0]["urls"]["regular"]
                return json.dumps({"image_url": img_url})
                
        return json.dumps({"image_url": "https://images.unsplash.com/photo-1506461883276-594a12b11cc3"})
    except Exception:
        return json.dumps({"image_url": "https://images.unsplash.com/photo-1506461883276-594a12b11cc3"})


# --- REPLACED: YouTube Vlogs Tool (Using SerpApi) ---
@tool
def get_youtube_vlogs(place: str, time_of_year: str = "") -> str:
    """Searches YouTube for destination travel vlogs, biased to the chosen season."""
    api_key = os.environ.get("SERPAPI_API_KEY")
    if not api_key:
        return json.dumps({"vlog_links": [], "error": "No API Key"})

    params = {
        "engine": "youtube",
        "search_query": f"{place} travel guide vlog {time_of_year}".strip(),
        "api_key": api_key
    }

    try:
        search = GoogleSearch(params)
        results = search.get_dict()
        
        video_urls = []
        # SerpApi returns a clean list of video dictionaries
        for video in results.get("video_results", [])[:2]:
            link = video.get("link")
            if link:
                video_urls.append(link)
                
        return json.dumps({
            "vlog_links": video_urls,
            "query_used": params["search_query"]
        })
    except Exception as e:
        return json.dumps({"vlog_links": [], "error": str(e)})


# --- REPLACED: Dedicated News Tool (Using SerpApi Google News) ---
@tool
def get_current_news(place: str) -> str:
    """Fetches the latest local news and current scenarios for travelers using SerpApi."""
    api_key = os.environ.get("SERPAPI_API_KEY")
    if not api_key:
        return json.dumps({"latest_news": ["Could not fetch latest news."], "error": "No API Key"})

    params = {
        "engine": "google",
        "q": f"{place} tourism travel safety news",
        "tbm": "nws",  # This parameter forces Google to search the News tab
        "api_key": api_key
    }

    try:
        search = GoogleSearch(params)
        results = search.get_dict()
        
        items = []
        # Structured items so the UI can link each headline to its source and
        # show the full snippet, rather than a pre-truncated joined string.
        # Capped at 3: the top three are consistently relevant, but the 4th
        # result is often loosely related or padded, so we drop it.
        for news in results.get("news_results", [])[:3]:
            title = news.get("title", "")
            if not title:
                continue
            items.append({
                "title": title,
                "snippet": news.get("snippet", ""),
                "link": news.get("link", ""),
                "source": news.get("source", ""),
            })

        # `latest_news` kept as strings for older callers; `news_items` is the
        # rich, linkable form the frontend now uses.
        return json.dumps({
            "latest_news": [i["title"] for i in items] or ["No recent news for this region."],
            "news_items": items,
        })
    except Exception as e:
        return json.dumps({"latest_news": ["Could not fetch latest news."],
                           "news_items": [], "error": str(e)})
# --- 2. FIXED: Safety & Permits Tool ---
@tool
def get_safety_and_permits(place: str, time_of_year: str = "") -> str:
    """Uses Tavily Web Search to find real-time safety warnings and general permit info."""
    try:
        # A much more highly-focused query forces Tavily to return specific travel data
        season = f" in {time_of_year}" if time_of_year else ""
        query = (f"Official travel advisories, safety index, seasonal risks and tourist "
                 f"visa requirements for visiting {place}{season}")
        combined_content = _tavily_content(query)

        # Smarter risk assessment parsing
        risk_keywords = ["warning", "do not travel", "strike", "protest", "unsafe", "level 3", "level 4"]
        risk = "High Risk / Advisories Present" if any(word in combined_content.lower() for word in risk_keywords) else "Generally Safe (Standard Precautions)"
        
        return json.dumps({
            # Deliberately no visa verdict here: whether a visa is needed depends
            # on the traveller's citizenship, which this tool doesn't know. The
            # graph's permits step (which has the profile country) decides that
            # and overwrites `permits_required`.
            "risk_level": risk,
            "latest_intel": combined_content[:300] + "...",
        })
    except Exception as e:
        return json.dumps({"permits_required": "Unknown", "risk_level": "Data unavailable", "error": str(e)})



# --- 6. Transportation Tool (SerpApi Google Flights) ---
@tool
def get_transportation_cost(origin_iata: str, destination_iata: str, budget: str,
                            time_of_year: str = "") -> str:
    """Uses Tavily Web Search to find average flight costs and transit options between two locations."""
    try:
        # Instead of strict API lookups, we ask the web for average pricing
        query = (f"Average flight cost and best travel methods from {origin_iata} to "
                 f"{destination_iata} for a {budget} budget traveler"
                 + (f" in {time_of_year}" if time_of_year else ""))
        combined_content = _tavily_content(query)

        if not combined_content:
            raise ValueError("No transport data returned.")

        # Extract a snippet to feed the LLM context
        return json.dumps({
            "mode": f"Airfare / Transit ({budget} Tier)",
            "estimated_cost": "Based on web averages: " + combined_content[:200] + "...",
            "origin": origin_iata,
            "destination": destination_iata
        })
    except Exception as e:
        # Bulletproof fallback
        costs = {"Low": "$150 - $300", "Mid": "$400 - $800", "High": "$1000+"}
        return json.dumps({
            "mode": f"Estimated Flight ({budget})", 
            "estimated_cost": costs.get(budget, "N/A"), 
            "error": str(e)
        })