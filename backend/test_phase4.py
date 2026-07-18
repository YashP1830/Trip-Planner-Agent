"""Phase 4: long-term memory — stat derivation, personalisation, isolation."""
import asyncio, json, sys, types, os

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, "/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/backend")

fake_tools = types.ModuleType("tools")


class FakeTool:
    def __init__(self, p): self.p = p
    def invoke(self, a): return json.dumps(self.p)


for n, p in [
    ("get_weather_forecast", {"forecast": "Clear"}),
    ("get_transportation_cost", {"mode": "Flight", "estimated_cost": "$400"}),
    ("get_accommodation_cost", {"option": "Hotel", "estimated_cost_per_night": "$95"}),
    ("get_safety_and_permits", {"risk_level": "Safe", "permits_required": "Visa"}),
    ("get_location_images", {"image_url": "http://img"}),
    ("get_youtube_vlogs", {"vlog_links": []}),
    ("get_current_news", {"latest_news": []}),
]:
    setattr(fake_tools, n, FakeTool(p))
sys.modules["tools"] = fake_tools

import graph as G
from memory import (compute_stats, derive_archetype, profile_prompt_block,
                    fit_note_for, ARCHETYPES)
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

PROMPTS = []


class FakeRes:
    def __init__(self, c): self.content = c


def fake_structured(prompt, schema, variables, fallback):
    n = schema.__name__
    if n == "InputRouterSchema":
        return schema(input_type="place")
    if n == "SuitabilitySchema":
        return schema(possible="Yes", reason="Safe.")
    if n == "IataSchema":
        return schema(iata_code="del")
    if n == "OptionsSchema":
        PROMPTS.append(variables)
        return schema(options=["A", "B"])
    if n == "TripOptionList":
        PROMPTS.append(variables)
        return schema(options=[
            G.TripOption(label="Cheap", detail="d", cost="$50", tier="Low", mode="Bus"),
            G.TripOption(label="Middle", detail="d", cost="$200", tier="Mid", mode="Train"),
            G.TripOption(label="Fancy", detail="d", cost="$900", tier="High", mode="Flight"),
        ])
    return fallback


ITIN_PROMPTS = []
G._structured = fake_structured
G.llm = types.SimpleNamespace(
    invoke=lambda p: (ITIN_PROMPTS.append(p), FakeRes("### Day 1\n**Morning** Go."))[1]
)

if sys.version_info < (3, 11):
    from langchain_core.runnables.config import var_child_runnable_config

    def ctxwrap(fn):
        async def inner(state, config):
            tok = var_child_runnable_config.set(config)
            try: return await fn(state)
            finally: var_child_runnable_config.reset(tok)
        inner.__name__ = fn.__name__
        return inner
    for _n in ("hitl_region_node", "hitl_terrain_node", "budget_handler_node",
               "transport_choose_node", "accommodation_choose_node",
               "food_choose_node", "activities_choose_node"):
        setattr(G, _n, ctxwrap(getattr(G, _n)))

APP = G.build_graph(MemorySaver())


async def drive(cfg, first, answers, limit=15):
    inp, seen = first, []
    for _ in range(limit):
        async for chunk in APP.astream(inp, config=cfg, stream_mode="updates"):
            if "__interrupt__" in chunk:
                seen.append(chunk["__interrupt__"][0].value)
        snap = await APP.aget_state(cfg)
        if not snap.next:
            break
        inp = Command(resume=answers.pop(0))
    return snap.values, seen


def trip(tier, mode="Flight", place="X", days=5, people=1, month="June 2026", budget="Mid"):
    return {
        "place": place, "days": days, "num_people": people,
        "time_of_year": month, "budget_choice": budget,
        "selections": {
            "transport": {"label": "t", "tier": tier, "cost": "$1", "mode": mode},
            "accommodation": {"label": "a", "tier": tier, "cost": "$1"},
            "food": {"label": "f", "tier": tier, "cost": "$1"},
            "activities": {"label": "x", "tier": tier, "cost": "$1"},
        },
    }


async def main():
    failures = []

    def check(cond, msg):
        print(("  PASS  " if cond else "  FAIL  ") + msg)
        if not cond: failures.append(msg)

    print("\n[1] archetype derivation")
    check(derive_archetype({}) == "new", "no history -> new")
    check(derive_archetype({"Low": 8, "Mid": 2}) == "budget", "80% Low -> budget")
    check(derive_archetype({"High": 7, "Mid": 3}) == "luxury", "70% High -> luxury")
    check(derive_archetype({"Mid": 6, "Low": 4}) == "comfort", "60% Mid -> comfort")
    check(derive_archetype({"Low": 4, "Mid": 3, "High": 3}) == "flexible",
          "evenly spread -> flexible, not a forced label")
    check(derive_archetype({"Low": 5, "Mid": 5}) == "flexible",
          "50/50 is below the 60% threshold -> flexible")

    print("\n[2] stats from trip history")
    trips = [
        trip("Low", "Bus", "Goa", days=4, people=1, month="January 2026"),
        trip("Low", "Bus", "Jaipur", days=6, people=1, month="January 2027"),
        trip("Low", "Train", "Manali", days=5, people=2, month="March 2026"),
    ]
    st = compute_stats(trips)
    check(st["trips_planned"] == 3, "counts trips")
    check(st["archetype"] == "budget", f"budget archetype (got {st['archetype']})")
    check(st["dominant_tier"] == "Low", "dominant tier Low")
    check(st["preferred_modes"][0] == "Bus", f"Bus is top mode (got {st['preferred_modes']})")
    check(st["avg_trip_days"] == 5.0, f"avg days 5.0 (got {st['avg_trip_days']})")
    check(st["destinations"] == ["Goa", "Jaipur", "Manali"], "destinations recorded")
    check(st["favourite_months"][0] == "January",
          f"month extracted without year (got {st['favourite_months']})")
    check(st["solo_traveller"] is True, "avg party 1.33 -> solo")
    check(compute_stats([])["trips_planned"] == 0, "empty history doesn't crash")

    print("\n[3] profile prompt block")
    check(profile_prompt_block(None) == "", "no profile -> empty block, no scaffolding")
    check(profile_prompt_block({}) == "", "empty profile -> empty block")
    blk = profile_prompt_block({
        "display_name": "Yash", "country": "India", "age": 24,
        "stats": st, "narrative": "Travels light and cheap.",
    })
    check("Yash" in blk, "name present")
    check("India" in blk, "country present")
    check("Low-tier" in blk or "Low" in blk, "dominant tier present")
    check("Goa" in blk, "past destinations present")
    check("Travels light and cheap." in blk, "narrative present")
    check("address them by name" in blk, "instructs the model to use the name")

    print("\n[4] fit notes are truthful and tier-aware")
    budget_profile = {"stats": st}
    check(fit_note_for({"tier": "Low"}, budget_profile) ==
          "Matches your usual budget-conscious travel style", "match note")
    check("step up" in fit_note_for({"tier": "High"}, budget_profile), "upgrade note")
    check("economical" in fit_note_for({"tier": "Low"},
          {"stats": compute_stats([trip("High")] * 3)}), "downgrade note")
    check(fit_note_for({"tier": "Low"}, None) == "", "no profile -> no note")
    check(fit_note_for({"tier": "Low"}, {"stats": {"trips_planned": 0}}) == "",
          "cold start -> no note (never claim history that doesn't exist)")
    mixed = compute_stats([trip("Low"), trip("Mid"), trip("High")])
    check(fit_note_for({"tier": "Low"}, {"stats": mixed}) == "",
          "flexible traveller -> no note rather than a false claim")

    print("\n[5] memory reaches the graph")
    PROMPTS.clear(); ITIN_PROMPTS.clear()
    profile = {
        "display_name": "Yash", "country": "India", "age": 24,
        "stats": st, "narrative": "Travels light and cheap.",
    }
    cfg = {"configurable": {"thread_id": "m1"}}
    values, ints = await drive(
        cfg,
        new_state(place="Delhi", days=5, time_of_year="March 2027",
                  profile=profile, user_id="u1"),
        ["Low", "Cheap", "Cheap", "Cheap", "Cheap"],
    )
    check(values["current_step"] == "completed", "run completes with a profile loaded")
    # Only prompts that shape user-facing choices need the profile.
    # process_place_node just infers region/terrain for a known place, where
    # the traveller's habits are irrelevant -- so it is excluded by design.
    selection_prompts = [p for p in PROMPTS if "tier_rule" in p]
    check(len(selection_prompts) == 4, f"4 selection prompts (got {len(selection_prompts)})")
    check(all("Yash" in p.get("profile_block", "") for p in selection_prompts),
          "every SELECTION prompt carries the traveller profile")
    check(all("budget" in p.get("profile_block", "").lower() or "Low" in p.get("profile_block", "")
              for p in selection_prompts),
          "selection prompts carry the inferred travel style, not just the name")
    check(any("Goa" in p.get("profile_block", "") for p in PROMPTS),
          "past destinations reach option generation")
    itin = ITIN_PROMPTS[-1]
    check("Yash" in itin, "itinerary prompt knows the name")
    check("Goa" in itin, "itinerary prompt can reference past trips")
    check("Never invent past travel" in itin, "itinerary is told not to fabricate history")

    greeting = values["messages"][1]["content"]
    check(greeting.startswith("Welcome back, Yash."),
          f"returning traveller greeted by name (got {greeting[:40]!r})")

    print("\n[6] fit notes ride along on the option cards")
    card = ints[1]
    notes = {o["tier"]: o.get("fit_note", "") for o in card["options"]}
    check(notes["Low"] == "Matches your usual budget-conscious travel style",
          f"Low option flagged as matching (got {notes['Low']!r})")
    check("step up" in notes["High"], "High option flagged as an upgrade")
    check(all("fit_note" in o for o in card["options"]), "every option carries the key")

    print("\n[7] cold start — a brand new user")
    PROMPTS.clear(); ITIN_PROMPTS.clear()
    cfg = {"configurable": {"thread_id": "m2"}}
    values, ints = await drive(
        cfg,
        new_state(place="Rome", days=3, profile={}, user_id="u2"),
        ["Mid", "Middle", "Middle", "Middle", "Middle"],
    )
    check(values["current_step"] == "completed", "completes with no memory at all")
    check(all(p.get("profile_block", "") == "" for p in PROMPTS),
          "prompts carry no empty profile scaffolding")
    check(all(o.get("fit_note") == "" for o in ints[1]["options"]),
          "no fit notes invented for a user with no history")
    greeting = values["messages"][1]["content"]
    check(not greeting.startswith("Welcome back"),
          f"no false familiarity (got {greeting[:40]!r})")

    print("\n[8] first-time named user is greeted, not welcomed 'back'")
    cfg = {"configurable": {"thread_id": "m3"}}
    values, _ = await drive(
        cfg,
        new_state(place="Oslo", days=2, user_id="u3",
                  profile={"display_name": "Ana", "stats": {"trips_planned": 0}}),
        ["Mid", "Middle", "Middle", "Middle", "Middle"],
    )
    g = values["messages"][1]["content"]
    check(g.startswith("Hi Ana."), f"greets a new named user correctly (got {g[:30]!r})")

    print("\n[9] profiles do not leak between users")
    check("Yash" not in json.dumps(values["messages"]),
          "user u3's thread contains nothing from u1")
    m1 = (await APP.aget_state({"configurable": {"thread_id": "m1"}})).values
    check(m1["profile"]["display_name"] == "Yash", "u1 thread kept its own profile")
    check(m1["user_id"] == "u1" and values["user_id"] == "u3",
          "each thread carries its own user_id")

    print("\n" + ("ALL PHASE 4 CHECKS PASSED" if not failures
                  else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
