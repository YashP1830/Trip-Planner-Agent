"""
Trip Planner agent graph.

Human-in-the-loop is implemented with LangGraph's native `interrupt()` primitive.
A node calls `interrupt(payload)`; the graph genuinely pauses mid-node and the
payload is surfaced to the API. Resuming with `Command(resume=value)` makes that
same `interrupt()` call return `value` and execution continues from exactly
where it stopped -- it does NOT restart from START.

Anything appended to state before an `interrupt()` call would be written twice
(the node re-executes on resume), so all state writes happen after the resume
value is in hand.
"""

import asyncio
import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List

from dotenv import load_dotenv
from pydantic import BaseModel, Field

from langgraph.graph import StateGraph, START, END
from langgraph.types import interrupt
from langchain_openai import ChatOpenAI
from langchain_core.prompts import ChatPromptTemplate

from memory import profile_prompt_block, fit_note_for
from state import GraphState
from tools import (
    get_weather_forecast,
    get_transportation_cost,
    get_accommodation_cost,
    get_safety_and_permits,
    get_location_images,
    get_youtube_vlogs,
    get_current_news,
)

load_dotenv()

# Credentials come from the environment. Never hardcode a live key in source.
llm = ChatOpenAI(
    model=os.environ.get("LLM_MODEL", "gpt-4o-mini"),
    base_url=os.environ.get("OPENAI_BASE_URL", "https://api.aicredits.in/v1"),
    api_key=os.environ.get("OPENAI_API_KEY", ""),
    temperature=0.7,
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _msg(role: str, content: str, kind: str = "text") -> Dict[str, Any]:
    return {"role": role, "content": content, "kind": kind, "ts": _now()}


def _greeting(state: GraphState) -> str:
    """"Welcome back, Yash. " -- or nothing at all for a first-time traveller."""
    profile = state.get("profile") or {}
    name = profile.get("display_name")
    if not name:
        return ""
    trips = ((profile.get("stats") or {}).get("trips_planned")) or 0
    return f"Welcome back, {name}. " if trips else f"Hi {name}. "


# --------------------------------------------------------------------------
# Structured output schemas
# --------------------------------------------------------------------------
class InputRouterSchema(BaseModel):
    input_type: str = Field(description="Exactly one of: 'place', 'region', 'terrain'")


class SuitabilitySchema(BaseModel):
    possible: str = Field(description="'yes' or 'no'")
    reason: str = Field(description="One-sentence explanation of safety or accessibility")


class IataSchema(BaseModel):
    iata_code: str = Field(description="The exact 3-letter IATA airport code")


class OptionsSchema(BaseModel):
    options: List[str] = Field(description="4 to 6 concrete suggestions")


class PermitSchema(BaseModel):
    visa_required: str = Field(description="'yes', 'no', or 'depends'")
    note: str = Field(description="One concise sentence on entry/permit requirements")


def _structured(prompt: ChatPromptTemplate, schema, variables: Dict[str, Any], fallback):
    """
    Structured-output call that degrades instead of exploding.

    Not every OpenAI-compatible gateway supports tool/function calling, and a
    hard failure there used to take the whole graph down. If the structured call
    fails for any reason we return `fallback` so the run can continue.
    """
    try:
        chain = prompt | llm.with_structured_output(schema)
        return chain.invoke(variables)
    except Exception:
        return fallback


async def _astructured(prompt: ChatPromptTemplate, schema, variables: Dict[str, Any], fallback):
    """Off-loop wrapper so blocking LLM calls don't stall the event loop."""
    return await asyncio.to_thread(_structured, prompt, schema, variables, fallback)


# --------------------------------------------------------------------------
# Nodes
#
# Every node is async on purpose. LangGraph executes *sync* nodes in a thread
# pool, and `interrupt()` reads the run context from a contextvar that does not
# propagate into that pool -- a sync HITL node raises
# "Called get_config outside of a runnable context" the moment it interrupts.
# Async nodes run on the loop itself and keep the context, so HITL works.
# Blocking LLM/tool calls inside them go through asyncio.to_thread.
# --------------------------------------------------------------------------
async def router_node(state: GraphState) -> Dict[str, Any]:
    prompt = ChatPromptTemplate.from_template(
        "You are an expert travel routing AI. Analyze the user's input: '{place}'.\n"
        "Categorize it strictly into one of three types:\n"
        "1. 'place': a specific city, town, or distinct point of interest (e.g. 'Paris', 'Kyoto').\n"
        "2. 'region': a broad geographical area, state, or country (e.g. 'Europe', 'Texas').\n"
        "3. 'terrain': a raw landscape or environment description (e.g. 'snowy mountains').\n"
        "Return the exact category."
    )
    res = await _astructured(
        prompt,
        InputRouterSchema,
        {"place": state.get("place", "")},
        InputRouterSchema(input_type="place"),
    )

    target = (res.input_type or "place").strip().lower()
    if target not in {"place", "region", "terrain"}:
        target = "place"

    return {
        "routing_target": target,
        "current_step": "router",
        "messages": [
            _msg("user", f"Plan a {state.get('days')}-day trip to {state.get('place')} "
                         f"for {state.get('num_people')} people."),
            _msg("agent", _greeting(state) +
                 f"Classified '{state.get('place')}' as a **{target}**.", "routing"),
        ],
    }


async def _suggest(kind: str, subject: str, count_hint: str,
                   profile: Dict[str, Any] | None = None) -> List[str]:
    prompt = ChatPromptTemplate.from_template(
        "You are a travel expert. The traveller specified the {kind}: '{subject}'.\n"
        "Suggest {count_hint} concrete, well-known travel destinations that fit.\n"
        "{profile_block}\n"
        "Avoid suggesting anywhere they have already planned a trip to, unless "
        "nothing else fits.\n"
        "Return only the names, no descriptions."
    )
    res = await _astructured(
        prompt,
        OptionsSchema,
        {"kind": kind, "subject": subject, "count_hint": count_hint,
         "profile_block": profile_prompt_block(profile)},
        OptionsSchema(options=[]),
    )
    return [o for o in (res.options or []) if o][:6]


async def hitl_terrain_node(state: GraphState) -> Dict[str, Any]:
    """Terrain given -> ask which region within that terrain profile."""
    terrain = state.get("place") or state.get("terrain", "")
    options = await _suggest("terrain", terrain, "5 or 6 regions or areas", state.get("profile"))

    chosen = interrupt({
        "step": "hitl_terrain_prompt",
        "question": f"'{terrain}' describes a terrain. Which region would you like to explore?",
        "options": options,
        "allow_free_text": True,
    })

    chosen = str(chosen).strip()
    return {
        "terrain": terrain,
        "region": chosen,
        "current_step": "hitl_terrain_resolved",
        "messages": [
            _msg("agent", f"'{terrain}' is a terrain profile. Which region?", "hitl"),
            _msg("user", chosen),
        ],
    }


async def hitl_region_node(state: GraphState) -> Dict[str, Any]:
    """
    Region known -> ask which specific place inside it.

    Reached either directly (user typed a region) or from the terrain node,
    which matches the spec: terrain -> region -> place.
    """
    region = state.get("region") or state.get("place", "")
    options = await _suggest("region", region, "5 or 6 cities or towns", state.get("profile"))

    chosen = interrupt({
        "step": "hitl_region_prompt",
        "question": f"'{region}' is a broad region. Which place do you want to visit?",
        "options": options,
        "allow_free_text": True,
    })

    chosen = str(chosen).strip()
    return {
        "region": region,
        "place": chosen,
        "current_step": "collecting_data",
        "messages": [
            _msg("agent", f"'{region}' is a broad region. Which specific place?", "hitl"),
            _msg("user", chosen),
        ],
    }


async def process_place_node(state: GraphState) -> Dict[str, Any]:
    """Place given directly -> derive its terrain and region with the LLM."""
    place = state.get("place", "")
    prompt = ChatPromptTemplate.from_template(
        "For the destination '{place}', name its broader region and its dominant terrain.\n"
        "Return exactly two items: first the region, then the terrain."
    )
    res = await _astructured(prompt, OptionsSchema, {"place": place}, OptionsSchema(options=[]))
    opts = res.options or []

    return {
        "region": opts[0] if len(opts) > 0 else "Identified bounds",
        "terrain": opts[1] if len(opts) > 1 else "Standard landscape",
        "current_step": "collecting_data",
    }


async def feasibility_checker_node(state: GraphState) -> Dict[str, Any]:
    place = state.get("place", "")
    prompt = ChatPromptTemplate.from_template(
        "You are a strict travel safety and logistics monitor. Evaluate whether "
        "travelling to '{place}' is feasible right now.\n"
        "Consider geopolitical safety, active conflict zones, extreme seasonal "
        "weather, and physical accessibility.\n"
        "Answer 'yes' or 'no' plus a concise one-sentence reason."
    )
    res = await _astructured(
        prompt,
        SuitabilitySchema,
        {"place": place},
        SuitabilitySchema(possible="yes", reason="Feasibility check unavailable; proceeding."),
    )

    # Field is `possible` on the schema. Normalise case so routing is reliable --
    # models happily return "Yes", "NO", "yes." and so on.
    verdict = (res.possible or "yes").strip().lower()
    verdict = "no" if verdict.startswith("n") else "yes"

    return {
        "trip_possible": verdict,
        "reason": res.reason,
        "current_step": "feasibility_check",
        "messages": [_msg("agent", f"Feasibility: **{verdict}**. {res.reason}", "feasibility")],
    }


async def budget_handler_node(state: GraphState) -> Dict[str, Any]:
    chosen = interrupt({
        "step": "hitl_budget_prompt",
        "question": "Select a budget profile for this trip.",
        "options": ["Low", "Mid", "High", "Custom"],
        "allow_free_text": False,
    })

    choice = str(chosen).strip().capitalize()
    if choice not in {"Low", "Mid", "High", "Custom"}:
        choice = "Mid"

    return {
        "budget_choice": choice,
        "current_step": "budget_configured",
        "messages": [
            _msg("agent", "Which budget profile should I plan against?", "hitl"),
            _msg("user", choice),
        ],
    }


async def iata_converter_node(state: GraphState) -> Dict[str, Any]:
    prompt = ChatPromptTemplate.from_template(
        "What is the primary 3-letter IATA airport code serving '{place}'? "
        "If several exist, pick the busiest international one."
    )
    res = await _astructured(
        prompt, IataSchema, {"place": state.get("place", "")}, IataSchema(iata_code="")
    )
    return {
        "destination_iata": (res.iata_code or "").strip().upper(),
        "origin_iata": os.environ.get("DEFAULT_ORIGIN_IATA", "JAI"),
        "current_step": "iata_converted",
    }


def _safe_json(raw: str, default: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return default


def _safe_json(raw: str, default: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return default


# --------------------------------------------------------------------------
# Phase 3: choice-driven planning
#
# Research that has no decision attached (weather, safety, news, media) runs
# unattended. Anything that shapes the trip -- how you travel, where you sleep,
# how you eat, what you actually do -- is presented as options and paused on.
# --------------------------------------------------------------------------

AGENT_PICK = "__AGENT_PICK__"  # sentinel from the "Let the agent choose" button


class JourneyLeg(BaseModel):
    """One hop of a journey. Multi-leg trips are the norm, not the exception."""
    from_place: str = Field(description="Where this leg starts")
    to_place: str = Field(description="Where this leg ends")
    mode: str = Field(description="Flight, Train, Bus, Road or Ferry")
    cost: str = Field(description="Estimated cost of THIS leg only, per person")
    duration: str = Field(default="", description="Approximate travel time")


class TripOption(BaseModel):
    label: str = Field(description="Short name for the option")
    detail: str = Field(description="One sentence on what this option involves")
    cost: str = Field(description="Total estimated cost, with currency and unit")
    tier: str = Field(description="'Low', 'Mid' or 'High'")
    mode: str = Field(default="", description="For transport only: Flight, Train, Bus or Road")
    legs: List[JourneyLeg] = Field(
        default_factory=list,
        description="Transport only: every hop from origin to destination, in order",
    )


class TripOptionList(BaseModel):
    options: List[TripOption] = Field(description="The candidate options")


class RouteAnalysis(BaseModel):
    direct_available: bool = Field(
        description="True if a direct service exists from the origin to the destination"
    )
    direct_modes: List[str] = Field(
        default_factory=list,
        description="Modes with a direct service (Flight, Train, Bus, Road)",
    )
    hub_city: str = Field(
        default="",
        description="If no direct service, the nearest major transit hub to route through",
    )
    hub_access_modes: List[str] = Field(
        default_factory=list,
        description="How to reach that hub from the origin (Train, Bus, Road, Flight)",
    )
    notes: str = Field(default="", description="One sentence explaining the routing")


async def route_analysis_node(state: GraphState) -> Dict[str, Any]:
    """
    Work out how the origin actually connects to the destination.

    Runs BEFORE transport options are generated, and for a good reason: asked to
    invent transport options cold, a model will happily offer "direct flight
    Jaipur to Paris" for a route that has no such service. Establishing
    connectivity as a separate, structured step means the option generator is
    told the real shape of the journey and prices the legs that actually exist.
    """
    origin = state.get("origin", "")
    place = state.get("place", "")

    if not origin:
        return {"origin_analysis": {}, "current_step": "route_analysed"}

    prompt = ChatPromptTemplate.from_template(
        "You are a transport connectivity expert. A traveller wants to go from "
        "'{origin}' to '{place}' in {season}.\n\n"
        "Determine, realistically:\n"
        "1. Is there a DIRECT service from {origin} to {place}? Consider flights, "
        "trains, buses and driving. A small city usually has no direct "
        "international flight — be honest rather than optimistic.\n"
        "2. If direct services exist, which modes?\n"
        "3. If NOT, what is the nearest major transit hub to {origin} that does "
        "connect to {place}, and how would the traveller reach that hub?\n\n"
        "Example: from Jaipur to Paris there is usually no direct flight, so the "
        "hub is Delhi, reachable from Jaipur by train, bus or road.\n"
        "Answer only about real-world connectivity."
    )
    res = await _astructured(
        prompt,
        RouteAnalysis,
        {
            "origin": origin,
            "place": place,
            "season": state.get("time_of_year") or "the near future",
        },
        # Assuming a direct service is the safer failure: it degrades to the
        # old single-leg behaviour instead of inventing a hub that may not exist.
        RouteAnalysis(direct_available=True, direct_modes=["Flight"]),
    )

    analysis = res.model_dump()
    if analysis["direct_available"]:
        summary = (f"Direct {'/'.join(analysis['direct_modes']) or 'service'} "
                   f"available from {origin}.")
    else:
        summary = (f"No direct service from {origin}; routing via "
                   f"{analysis['hub_city'] or 'a nearby hub'}.")

    return {
        "origin_analysis": analysis,
        "current_step": "route_analysed",
        "messages": [_msg("agent", summary, "routing")],
    }


def _route_instruction(state: GraphState) -> str:
    """Turn the connectivity analysis into concrete instructions for options."""
    origin = state.get("origin", "")
    place = state.get("place", "")
    if not origin:
        return ""

    analysis = state.get("origin_analysis") or {}

    if analysis.get("direct_available"):
        modes = ", ".join(analysis.get("direct_modes") or []) or "available modes"
        return (
            f"\nJOURNEY: the traveller departs from {origin}.\n"
            f"Direct services exist ({modes}). Build single-leg options, and where "
            f"a cheaper or faster indirect routing genuinely exists, offer that too "
            f"as a separate multi-leg option.\n"
            f"Populate `legs` for EVERY option — one entry for a direct journey.\n"
        )

    hub = analysis.get("hub_city") or "the nearest major hub"
    access = ", ".join(analysis.get("hub_access_modes") or []) or "train, bus or road"
    return (
        f"\nJOURNEY: the traveller departs from {origin}.\n"
        f"There is NO direct service from {origin} to {place}. The journey must "
        f"route via {hub}, reachable from {origin} by {access}.\n"
        f"Build each option as a COMPLETE door-to-door journey and populate `legs` "
        f"with every hop in order — e.g. leg 1 {origin}->{hub}, leg 2 {hub}->{place}.\n"
        f"Price EVERY leg separately in its `cost`, including the {origin}->{hub} "
        f"leg. The option's top-level `cost` must be the TOTAL of all legs.\n"
        f"Vary the options: different modes for the first leg (train vs bus vs "
        f"road) and different service levels for the onward leg.\n"
    )


async def research_node(state: GraphState) -> Dict[str, Any]:
    """
    Unattended research fan-out.

    Blocking HTTP calls: asyncio.to_thread keeps them off the event loop, and
    gather runs them concurrently rather than serially.
    """
    place = state.get("place", "")
    days = state.get("days", 3)
    season = state.get("time_of_year", "")
    country = (state.get("profile") or {}).get("country", "")

    def _call(tool, payload):
        return asyncio.to_thread(tool.invoke, payload)

    weather, safety, media, vlogs, news, permits = await asyncio.gather(
        _call(get_weather_forecast, {"place": place, "days": days, "time_of_year": season}),
        _call(get_safety_and_permits, {"place": place, "time_of_year": season}),
        _call(get_location_images, {"place": place}),
        _call(get_youtube_vlogs, {"place": place, "time_of_year": season}),
        _call(get_current_news, {"place": place}),
        _assess_permits(place, country),
    )

    safety_out = _safe_json(safety, {})
    # The safety tool no longer guesses visas (it can't see citizenship). Fold in
    # the citizenship-aware verdict so a domestic trip never shows a visa notice.
    safety_out["permits_required"] = permits

    return {
        "sections": [
            {"tool_name": "weather", "output": _safe_json(weather, {})},
            {"tool_name": "safety", "output": safety_out},
            {"tool_name": "media", "output": _safe_json(media, {})},
            {"tool_name": "vlogs", "output": _safe_json(vlogs, {"vlog_links": []})},
            {"tool_name": "news", "output": _safe_json(news, {"latest_news": []})},
        ],
        "current_step": "research_complete",
        "messages": [_msg("agent", f"Gathered live conditions for {place}.", "tools")],
    }


async def _assess_permits(place: str, country: str) -> str:
    """
    Citizenship-aware entry requirement, resolved in one short LLM call.

    A citizen travelling within their own country needs no visa — the old tool
    hardcoded "tourist visa may be required" for everyone, so an Indian planning
    a trip inside India was wrongly warned. With no country on file we stay
    generic rather than asserting a visa is or isn't needed.
    """
    if not country:
        return "Entry requirements depend on your nationality — verify with the local embassy."

    prompt = ChatPromptTemplate.from_template(
        "A citizen of {country} is planning tourist travel to '{place}'.\n"
        "If {place} is inside {country}, this is domestic travel: NO visa or "
        "foreign-entry permit is needed (mention any local/regional permits only "
        "if genuinely required).\n"
        "Otherwise state whether a tourist visa is typically required for a "
        "{country} passport holder.\n"
        "Answer with visa_required (yes/no/depends) and one concise sentence."
    )
    res = await _astructured(
        prompt, PermitSchema, {"country": country, "place": place},
        PermitSchema(visa_required="depends",
                     note="Verify entry requirements with the local embassy."),
    )
    return res.note or "Verify entry requirements with the local embassy."


def _tier_instruction(budget: str) -> str:
    """
    How many options, at which tiers.

    'Custom' is the interesting case: rather than generating three complete
    itineraries and asking the user to pick one wholesale, each section offers
    one option per tier. The traveller composes their own mix -- splurge on the
    hotel, economise on food -- which is far more useful than three fixed plans.
    """
    if budget == "Custom":
        return (
            "Return EXACTLY 3 options: one budget ('Low'), one mid-range ('Mid') "
            "and one premium ('High'). Set each option's tier accordingly."
        )
    return (
        f"Return EXACTLY 4 distinct options, all appropriate for a '{budget}' "
        f"budget traveller. Set every option's tier to '{budget}'."
    )


def _context_for(state: GraphState) -> str:
    """Live tool data plus choices already made, trimmed for the prompt."""
    sections = {s["tool_name"]: s["output"] for s in state.get("sections", [])}
    relevant = {k: sections.get(k) for k in ("weather", "safety") if sections.get(k)}
    chosen = {
        k: {"label": v.get("label"), "cost": v.get("cost"), "tier": v.get("tier")}
        for k, v in (state.get("selections") or {}).items()
    }
    return json.dumps({"conditions": relevant, "already_chosen": chosen}, default=str)[:2500]


def make_selection_nodes(
    *, key: str, step: str, title: str, question: str, prompt_body: str,
    extra_instruction=None, allow_multi=False,
):
    """
    Build the (generator, chooser) pair for one section.

    Deliberately TWO nodes, not one. A node that interrupts re-executes from the
    top when resumed -- `interrupt()` raises, so nothing the node did is
    committed. Generating options in the same node as the pause therefore ran
    the LLM twice for every section: once to build the options, then again on
    resume, only to throw the second set away. Four sections meant four wasted
    calls per trip, and the regenerated options could even differ from the ones
    the user was looking at.

    Splitting them fixes both problems. The generator returns normally, so its
    options are checkpointed; the chooser does nothing but read that cache and
    pause. On resume only the chooser replays, and it replays against exactly
    the options that were shown.
    """

    async def generate(state: GraphState) -> Dict[str, Any]:
        budget = state.get("budget_choice") or "Mid"

        prompt = ChatPromptTemplate.from_template(
            prompt_body
            + "\n\nDestination: {place}\nRegion: {region}\nTravellers: {num_people}\n"
            "Duration: {days} days\nTime of year: {season}\n"
            "Live context: {context}\n"
            "{profile_block}{route_block}\n{tier_rule}\n"
            "Ground every option in the destination and the time of year -- "
            "seasonal pricing, availability and weather must be reflected.\n"
            "Where the traveller profile above is populated, order the options so "
            "the one closest to their established habits comes FIRST (it is also "
            "what 'let the agent choose' will take). Still offer genuine variety -- "
            "do not collapse every option into the same style."
        )
        res = await _astructured(
            prompt,
            TripOptionList,
            {
                "place": state.get("place", ""),
                "region": state.get("region", ""),
                "num_people": state.get("num_people", 1),
                "days": state.get("days", 3),
                "season": state.get("time_of_year") or "not specified",
                "context": _context_for(state),
                "profile_block": profile_prompt_block(state.get("profile")),
                "route_block": extra_instruction(state) if extra_instruction else "",
                "tier_rule": _tier_instruction(budget),
            },
            TripOptionList(options=[]),
        )

        profile = state.get("profile") or {}
        options = []
        for o in (res.options or []):
            opt = o.model_dump()
            # Computed from the user's own tier history, not generated -- these
            # notes assert something about the person and must be accurate.
            opt["fit_note"] = fit_note_for(opt, profile)
            options.append(opt)

        return {
            "option_cache": {key: options},
            "current_step": f"{key}_options_ready",
        }

    async def choose(state: GraphState) -> Dict[str, Any]:
        budget = state.get("budget_choice") or "Mid"
        options = (state.get("option_cache") or {}).get(key) or []

        if not options:
            # Never strand the user on an empty prompt: if option generation
            # failed, record a sensible default and keep the graph moving.
            fallback = {
                "label": f"Standard {key}",
                "detail": "Option generation was unavailable; using a sensible default.",
                "cost": "See itinerary",
                "tier": budget if budget != "Custom" else "Mid",
                "mode": "",
            }
            return {
                "selections": {key: fallback},
                "current_step": f"{key}_selected",
                "messages": [_msg("agent", f"Defaulted {title.lower()} (no options returned).", "hitl")],
            }

        answer = interrupt({
            "step": step,
            "title": title,
            "question": question,
            "options": options,          # rich objects, not bare strings
            "kind": "option_cards",
            "allow_agent_pick": True,
            "allow_free_text": False,
            "allow_multi": allow_multi,   # activities: pick several
        })

        auto = str(answer).strip() == AGENT_PICK
        chosen = (
            _resolve_multi(answer, options) if allow_multi
            else _resolve_choice(answer, options)
        )

        return {
            "selections": {key: chosen},
            "current_step": f"{key}_selected",
            "messages": [
                _msg("agent", question, "hitl"),
                _msg(
                    "user",
                    f"{chosen['label']} ({chosen['tier']}, {chosen['cost']})"
                    + (" — chosen by the agent" if auto else ""),
                ),
            ],
        }

    generate.__name__ = f"{key}_options_node"
    choose.__name__ = f"{key}_choose_node"
    return generate, choose


def _resolve_choice(answer: Any, options: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Turn whatever came back from the UI into one of the offered options.

    Accepts the agent-pick sentinel, an index, a full option object, or a label
    string, and always lands on a real option -- a resume value that matched
    nothing would otherwise write a malformed selection into state.
    """
    if isinstance(answer, dict) and answer.get("label"):
        for opt in options:
            if opt["label"] == answer["label"]:
                return opt
        return answer

    text = str(answer).strip()
    if text == AGENT_PICK or not text:
        return options[0]  # options are generated best-first

    if text.isdigit():
        idx = int(text)
        if 0 <= idx < len(options):
            return options[idx]

    lowered = text.lower()
    for opt in options:
        if opt["label"].lower() == lowered:
            return opt
    for opt in options:
        if lowered in opt["label"].lower():
            return opt

    return options[0]


def _resolve_multi(answer: Any, options: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Combine several chosen options into one selection (for activities).

    The UI submits a JSON array of labels; agent-pick (or an empty/garbage
    answer) falls back to the single best option. Costs are summed and rendered
    with the currency the model used, so the budget card stays consistent.
    """
    labels: List[str] = []
    if isinstance(answer, list):
        labels = [str(a) for a in answer]
    else:
        text = str(answer).strip()
        if text and text != AGENT_PICK:
            try:
                parsed = json.loads(text)
                if isinstance(parsed, list):
                    labels = [str(a) for a in parsed]
                else:
                    labels = [text]
            except (json.JSONDecodeError, ValueError):
                labels = [s.strip() for s in text.split("||") if s.strip()] or [text]

    picked = [o for o in options if o["label"] in labels] if labels else []
    if not picked:
        picked = [options[0]]  # agent-pick / no match -> best single

    if len(picked) == 1:
        return picked[0]

    # Currency symbol from the first priced option; sum the numeric parts.
    import re as _re
    total = 0.0
    symbol = ""
    for o in picked:
        c = str(o.get("cost", ""))
        if not symbol:
            sym = _re.search(r"[^\d\s,.\-]+", c)
            symbol = sym.group(0).strip() if sym else ""
        num = _re.search(r"[\d,]+(?:\.\d+)?", c)
        if num:
            total += float(num.group(0).replace(",", ""))

    return {
        "label": " + ".join(o["label"] for o in picked),
        "detail": " · ".join(o.get("detail", "") for o in picked if o.get("detail")),
        "cost": (f"{symbol}{int(total):,}" if total else "See itinerary"),
        "tier": picked[0].get("tier", ""),
        "mode": "",
        "items": picked,
    }


transport_options_node, transport_choose_node = make_selection_nodes(
    key="transport",
    step="hitl_transport_prompt",
    title="Choose how you travel",
    question="How do you want to reach your destination and get around?",
    prompt_body=(
        "You are a travel logistics expert. Propose complete door-to-door "
        "journeys to the destination, plus how to get around once there.\n"
        "Set each option's `mode` to the PRIMARY long-haul mode.\n"
        "Mention local mobility at the destination in `detail`."
    ),
    extra_instruction=_route_instruction,
)

accommodation_options_node, accommodation_choose_node = make_selection_nodes(
    key="accommodation",
    step="hitl_accommodation_prompt",
    title="Choose where you stay",
    question="Which accommodation suits you best?",
    prompt_body=(
        "You are a hotel booking specialist. Propose places to stay.\n"
        "Name real, plausible property types and areas of the destination, and "
        "quote a per-night rate in `cost`."
    ),
)

food_options_node, food_choose_node = make_selection_nodes(
    key="food",
    step="hitl_food_prompt",
    title="Choose how you eat",
    question="What kind of dining do you want on this trip?",
    prompt_body=(
        "You are a local food expert. Propose dining approaches, from street "
        "food and local canteens to fine dining.\n"
        "Reference dishes and food areas the destination is actually known for, "
        "and quote an estimated daily food spend per person in `cost`."
    ),
)

activities_options_node, activities_choose_node = make_selection_nodes(
    key="activities",
    step="hitl_activities_prompt",
    title="Choose what you do",
    question="Which set of experiences should the itinerary be built around?",
    prompt_body=(
        "You are a local experience curator. Propose themed activity bundles "
        "(for example: heritage and museums, outdoor and adventure, food and "
        "markets, relaxed and scenic).\n"
        "Name specific real attractions in `detail`, and quote the bundle's "
        "total estimated cost per person in `cost`. The traveller may pick "
        "several, so keep each bundle distinct."
    ),
    allow_multi=True,
)


_ITINERARY_TEMPLATE = (
    "You are an elite travel concierge. Create an engaging, realistic {days}-day "
    "itinerary for {place} for {num_people} traveller(s), departing from {origin}.\n"
    "{profile_block}\n"
    "If you know the traveller's name, open with a short warm line addressed to "
    "them. Where it is genuinely useful, draw a comparison to a trip they have "
    "planned before (e.g. \"a slower pace than your Kyoto trip\") -- only if the "
    "profile actually lists such a trip. Never invent past travel.\n"
    "Time of year: {season}. Treat this as authoritative -- opening hours, "
    "seasonal closures, daylight, festivals and weather must all match it.\n\n"
    "The traveller has personally chosen each of the following. Build the plan "
    "around these exact choices; do not substitute alternatives:\n{selections}\n\n"
    "Live context:\n{context}\n\n"
    "Formatting rules:\n"
    "1. Strict clean Markdown (e.g. ### Day 1: [Theme]).\n"
    "2. Break each day into **Morning**, **Midday**, **Afternoon**, **Evening**.\n"
    "3. Reference the chosen transport, stay, dining style and activities by name.\n"
    "4. Weave the live weather and safety data into the activities naturally.\n"
    "5. Account for travel time HONESTLY. {travel_note} A long journey is its "
    "own day (or its own morning) -- do NOT cram a multi-hour or overnight "
    "journey plus a full day of sightseeing into Day 1. Label travel clearly "
    "(e.g. \"### Day 1: Travel from {origin}\") and only schedule activities "
    "once the traveller has actually arrived and settled.\n"
    "6. The plan must still span exactly {days} day(s) total, travel days "
    "included.\n"
    "7. Output ONLY the day-by-day plan. Do NOT append a budget summary or cost "
    "table -- the interface renders costs separately, and a table here would "
    "duplicate it."
)


def _travel_hours(legs: List[Dict[str, Any]]) -> float:
    """Rough total journey time from leg durations like '9h', '90m', '1h30m'."""
    total = 0.0
    for leg in legs or []:
        d = str(leg.get("duration", "")).lower()
        h = re.search(r"(\d+(?:\.\d+)?)\s*h", d)
        m = re.search(r"(\d+)\s*m", d)
        if h:
            total += float(h.group(1))
        if m:
            total += int(m.group(1)) / 60.0
    return total


async def itinerary_generator_node(state: GraphState) -> Dict[str, Any]:
    sections_dict = {s["tool_name"]: s["output"] for s in state.get("sections", [])}
    selections = state.get("selections") or {}

    journey = ""
    transport = (selections.get("transport") or {})
    if transport.get("legs"):
        journey = "\nJourney breakdown (include these costs in the budget summary):\n" + "\n".join(
            f"  {i}. {leg.get('from_place')} -> {leg.get('to_place')} "
            f"by {leg.get('mode')} — {leg.get('cost')}"
            f"{' (' + leg['duration'] + ')' if leg.get('duration') else ''}"
            for i, leg in enumerate(transport["legs"], 1)
        )

    pretty = "\n".join(
        f"- {name.title()}: {opt.get('label')} "
        f"({opt.get('tier')} tier, {opt.get('cost')})"
        f"{' via ' + opt['mode'] if opt.get('mode') else ''}"
        f"\n    {opt.get('detail', '')}"
        for name, opt in selections.items()
    ) or "- No explicit selections were made."
    pretty += journey

    hours = _travel_hours(transport.get("legs"))
    if hours >= 10:
        travel_note = (
            f"The outbound journey takes roughly {round(hours)} hours, so it "
            f"consumes at least a full day — give it its own dedicated travel day."
        )
    elif hours >= 5:
        travel_note = (
            f"The outbound journey takes roughly {round(hours)} hours, so most of "
            f"the first day is travel — keep Day 1 light."
        )
    else:
        travel_note = "The outbound journey is short."

    rendered = _ITINERARY_TEMPLATE.format(
        days=state.get("days", 3),
        place=state.get("place", ""),
        num_people=state.get("num_people", 1),
        season=state.get("time_of_year") or "not specified",
        origin=state.get("origin") or "an unspecified origin",
        travel_note=travel_note,
        profile_block=profile_prompt_block(state.get("profile")),
        selections=pretty,
        context=json.dumps(sections_dict, default=str)[:5000],
    )
    res = await asyncio.to_thread(llm.invoke, rendered)

    return {
        "sections": [{"tool_name": "itinerary", "output": {"plan": res.content}}],
        "current_step": "completed",
        "messages": [_msg("agent", "Built your itinerary from the choices you made.", "itinerary")],
    }


# --------------------------------------------------------------------------
# Routing
# --------------------------------------------------------------------------
def route_after_input(state: GraphState) -> str:
    target = state.get("routing_target")
    if target == "region":
        return "hitl_region"
    if target == "terrain":
        return "hitl_terrain"
    return "process_place"


def route_after_check(state: GraphState) -> str:
    return END if state.get("trip_possible") == "no" else "budget_handler"


# --------------------------------------------------------------------------
# Assembly
# --------------------------------------------------------------------------
def build_graph(checkpointer):
    builder = StateGraph(GraphState)

    builder.add_node("router", router_node)
    builder.add_node("process_place", process_place_node)
    builder.add_node("hitl_region", hitl_region_node)
    builder.add_node("hitl_terrain", hitl_terrain_node)
    builder.add_node("feasibility_checker", feasibility_checker_node)
    builder.add_node("budget_handler", budget_handler_node)
    builder.add_node("iata_converter", iata_converter_node)
    builder.add_node("route_analysis", route_analysis_node)
    builder.add_node("research", research_node)
    # Each section is a generate -> pause pair; see make_selection_nodes.
    for _k in ("transport", "accommodation", "food", "activities"):
        builder.add_node(f"{_k}_options", globals()[f"{_k}_options_node"])
        builder.add_node(f"{_k}_choose", globals()[f"{_k}_choose_node"])
    builder.add_node("itinerary_generator", itinerary_generator_node)

    builder.add_edge(START, "router")
    builder.add_conditional_edges(
        "router", route_after_input,
        ["process_place", "hitl_region", "hitl_terrain"],
    )
    builder.add_edge("process_place", "feasibility_checker")
    # terrain -> region -> feasibility, per the spec's cascade.
    builder.add_edge("hitl_terrain", "hitl_region")
    builder.add_edge("hitl_region", "feasibility_checker")
    builder.add_conditional_edges(
        "feasibility_checker", route_after_check, [END, "budget_handler"]
    )
    builder.add_edge("budget_handler", "iata_converter")
    builder.add_edge("iata_converter", "route_analysis")
    builder.add_edge("route_analysis", "research")
    # Each selection node pauses for a human choice before the next one runs,
    # and each sees the choices already made (see _context_for).
    _flow = ["research", "transport", "accommodation", "food", "activities"]
    for _prev, _k in zip(_flow, _flow[1:]):
        _from = _prev if _prev == "research" else f"{_prev}_choose"
        builder.add_edge(_from, f"{_k}_options")
        builder.add_edge(f"{_k}_options", f"{_k}_choose")
    builder.add_edge("activities_choose", "itinerary_generator")
    builder.add_edge("itinerary_generator", END)

    return builder.compile(checkpointer=checkpointer)
