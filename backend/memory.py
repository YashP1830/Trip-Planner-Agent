"""
Long-term memory: who this traveller is, across every trip they've planned.

Distinct from the thread-scoped short-term memory in `state.messages`, which
dies with its thread. This is per-USER and accumulates forever.

Two halves, deliberately:

  * Deterministic stats  -- tier tallies, favourite modes, average trip length.
    Computed by counting rows. Cannot drift, cannot hallucinate, and can be
    shown to the user as plain numbers they can verify.
  * An LLM narrative     -- one paragraph on travel style, capturing things
    counters can't ("prefers slow, culture-heavy trips over sightseeing
    marathons").

Counters alone are too blunt to personalise well; a pure LLM summary rewritten
each trip drifts and invents preferences. Keeping both means the facts stay
honest and the colour stays useful.
"""

from collections import Counter
from typing import Any, Dict, List, Optional

# Ordered worst-to-best so the archetype thresholds below read naturally.
TIERS = ["Low", "Mid", "High"]

ARCHETYPES = {
    "budget": "Budget traveller",
    "comfort": "Comfort-first traveller",
    "luxury": "Luxury traveller",
    "flexible": "Flexible / mixed-tier traveller",
    "new": "New traveller",
}


def derive_archetype(tier_counts: Dict[str, int]) -> str:
    """
    Reduce tier history to a single label used for phrasing suggestions.

    A clear majority (>=60%) in one tier gives that archetype; anything more
    evenly spread is 'flexible' rather than forcing a label onto someone who
    genuinely mixes. Guessing a strong preference from weak evidence produces
    confidently wrong suggestions, which is worse than staying neutral.
    """
    total = sum(tier_counts.get(t, 0) for t in TIERS)
    if total == 0:
        return "new"

    for tier, key in (("Low", "budget"), ("Mid", "comfort"), ("High", "luxury")):
        if tier_counts.get(tier, 0) / total >= 0.6:
            return key
    return "flexible"


def compute_stats(trips: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Fold every completed trip into a flat stats dict.

    `trips` rows carry: place, days, num_people, time_of_year, budget_choice,
    and the four selections.
    """
    tier_counts: Counter = Counter()
    mode_counts: Counter = Counter()
    budget_counts: Counter = Counter()
    season_counts: Counter = Counter()
    destinations: List[str] = []
    origin_counts: Counter = Counter()
    total_days = 0
    total_people = 0

    for trip in trips:
        selections = trip.get("selections") or {}
        for section, opt in selections.items():
            if not isinstance(opt, dict):
                continue
            if opt.get("tier") in TIERS:
                tier_counts[opt["tier"]] += 1
            if section == "transport" and opt.get("mode"):
                mode_counts[opt["mode"]] += 1

        if trip.get("budget_choice"):
            budget_counts[trip["budget_choice"]] += 1
        if trip.get("time_of_year"):
            # Store the month only; the year is noise for habit detection.
            season_counts[str(trip["time_of_year"]).split()[0]] += 1
        if trip.get("place"):
            destinations.append(trip["place"])
        if trip.get("origin"):
            origin_counts[trip["origin"]] += 1

        total_days += int(trip.get("days") or 0)
        total_people += int(trip.get("num_people") or 0)

    n = len(trips)
    return {
        "trips_planned": n,
        "tier_counts": dict(tier_counts),
        "dominant_tier": (tier_counts.most_common(1)[0][0] if tier_counts else None),
        "archetype": derive_archetype(tier_counts),
        "preferred_modes": [m for m, _ in mode_counts.most_common(3)],
        "budget_choices": dict(budget_counts),
        "favourite_months": [s for s, _ in season_counts.most_common(3)],
        "destinations": destinations[-10:],          # most recent 10
        # Ordered by frequency: the top entry is almost always home, and it is
        # what the new-trip form suggests first.
        "frequent_origins": [o for o, _ in origin_counts.most_common(5)],
        "home_origin": (origin_counts.most_common(1)[0][0] if origin_counts else None),
        "avg_trip_days": round(total_days / n, 1) if n else 0,
        "avg_group_size": round(total_people / n, 1) if n else 0,
        "solo_traveller": bool(n and (total_people / n) < 1.5),
    }


def profile_prompt_block(profile: Optional[Dict[str, Any]]) -> str:
    """
    Render the profile for injection into a prompt.

    Returns "" when there's nothing worth saying, so cold-start prompts aren't
    padded with empty scaffolding that the model then tries to fill in.
    """
    if not profile:
        return ""

    stats = profile.get("stats") or {}
    lines: List[str] = []

    name = profile.get("display_name")
    if name:
        lines.append(f"Traveller's name: {name} (address them by name, warmly and naturally).")
    if profile.get("country"):
        lines.append(f"Home country: {profile['country']} "
                     f"(relevant to visas, flight origins and currency).")
    if profile.get("age"):
        lines.append(f"Age: {profile['age']}.")

    trips = stats.get("trips_planned", 0)
    if trips:
        lines.append(f"Has planned {trips} trip(s) with you before.")
        arch = ARCHETYPES.get(stats.get("archetype", "new"), "")
        if arch and stats.get("archetype") != "new":
            lines.append(f"Established travel style: {arch}.")
        if stats.get("dominant_tier"):
            lines.append(f"Usually chooses {stats['dominant_tier']}-tier options.")
        if stats.get("preferred_modes"):
            lines.append(f"Favours travelling by: {', '.join(stats['preferred_modes'])}.")
        if stats.get("avg_trip_days"):
            lines.append(f"Typical trip length: {stats['avg_trip_days']} days.")
        if stats.get("solo_traveller"):
            lines.append("Usually travels solo.")
        if stats.get("destinations"):
            lines.append(f"Previously planned: {', '.join(stats['destinations'])}.")
        if stats.get("home_origin"):
            lines.append(f"Usually departs from {stats['home_origin']} "
                         f"(likely their home city).")

    if profile.get("narrative"):
        lines.append(f"Travel style summary: {profile['narrative']}")

    if not lines:
        return ""

    return (
        "\n--- WHAT YOU KNOW ABOUT THIS TRAVELLER ---\n"
        + "\n".join(f"- {line}" for line in lines)
        + "\n--- END TRAVELLER PROFILE ---\n"
    )


def fit_note_for(option: Dict[str, Any], profile: Optional[Dict[str, Any]]) -> str:
    """
    A short line explaining why an option suits (or doesn't suit) this traveller.

    Deterministic on purpose. These notes are a trust surface -- telling someone
    "this matches your usual style" is a claim about their own history, and it
    must be true. Deriving it from the tier counters means it can't be
    fabricated, and it costs no tokens.
    """
    stats = (profile or {}).get("stats") or {}
    if not stats.get("trips_planned"):
        return ""

    archetype = stats.get("archetype")
    dominant = stats.get("dominant_tier")
    tier = option.get("tier")

    if archetype == "flexible" or not dominant or not tier:
        return ""

    label = {
        "budget": "budget-conscious",
        "comfort": "comfort-first",
        "luxury": "premium",
    }.get(archetype)
    if not label:
        return ""

    if tier == dominant:
        return f"Matches your usual {label} travel style"

    order = {t: i for i, t in enumerate(TIERS)}
    if order.get(tier, 1) > order.get(dominant, 1):
        return f"A step up from your usual {label} choices"
    return f"More economical than your usual {label} choices"


NARRATIVE_PROMPT = (
    "You are building a concise travel-style profile for a returning traveller.\n\n"
    "Observed statistics:\n{stats}\n\n"
    "Their most recent trips:\n{trips}\n\n"
    "Previous summary (may be empty):\n{previous}\n\n"
    "Write 2-3 sentences describing how this person travels: their priorities, "
    "pace, and what they seem to value. Write it in third person about 'this "
    "traveller'.\n"
    "Rules:\n"
    "- Only state what the data supports. Do not invent preferences.\n"
    "- If the evidence is thin, say so plainly rather than overreaching.\n"
    "- No greeting, no bullet points, no preamble. Just the summary."
)
