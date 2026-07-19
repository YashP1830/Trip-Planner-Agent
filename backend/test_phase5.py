"""Phase 5: origin, connectivity analysis, multi-leg journeys with per-leg cost."""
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
from memory import compute_stats, profile_prompt_block
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

ROUTE_PROMPTS, SELECT_PROMPTS, ITIN = [], [], []

# Jaipur has no direct international service; Delhi does.
NO_DIRECT = {"jaipur", "udaipur"}


class FakeRes:
    def __init__(self, c): self.content = c


def fake_structured(prompt, schema, variables, fallback):
    n = schema.__name__
    if n == "InputRouterSchema":
        return schema(input_type="place")
    if n == "SuitabilitySchema":
        return schema(possible="Yes", reason="Safe.")
    if n == "IataSchema":
        return schema(iata_code="cdg")
    if n == "OptionsSchema":
        return schema(options=["A", "B"])
    if n == "RouteAnalysis":
        ROUTE_PROMPTS.append(variables)
        origin = (variables.get("origin") or "").lower()
        if origin in NO_DIRECT:
            return schema(direct_available=False, direct_modes=[],
                          hub_city="Delhi", hub_access_modes=["Train", "Bus", "Road"],
                          notes="No international service from Jaipur.")
        return schema(direct_available=True, direct_modes=["Flight"],
                      hub_city="", hub_access_modes=[], notes="Direct flights exist.")
    if n == "TripOptionList":
        SELECT_PROMPTS.append(variables)
        rb = variables.get("route_block", "")
        if "NO direct service" in rb:
            # Mimic a model honouring the multi-leg instruction.
            return schema(options=[
                G.TripOption(
                    label="Train to Delhi + flight", detail="d", cost="$430",
                    tier="Mid", mode="Flight",
                    legs=[
                        G.JourneyLeg(from_place="Jaipur", to_place="Delhi",
                                     mode="Train", cost="$30", duration="5h"),
                        G.JourneyLeg(from_place="Delhi", to_place="Paris",
                                     mode="Flight", cost="$400", duration="9h"),
                    ]),
                G.TripOption(
                    label="Bus to Delhi + flight", detail="d", cost="$412",
                    tier="Low", mode="Flight",
                    legs=[
                        G.JourneyLeg(from_place="Jaipur", to_place="Delhi",
                                     mode="Bus", cost="$12", duration="7h"),
                        G.JourneyLeg(from_place="Delhi", to_place="Paris",
                                     mode="Flight", cost="$400", duration="9h"),
                    ]),
            ])
        return schema(options=[
            G.TripOption(label="Direct flight", detail="d", cost="$400",
                         tier="Mid", mode="Flight",
                         legs=[G.JourneyLeg(from_place="Delhi", to_place="Paris",
                                            mode="Flight", cost="$400")]),
        ])
    return fallback


G._structured = fake_structured
G.llm = types.SimpleNamespace(invoke=lambda p: (ITIN.append(p), FakeRes("### Day 1"))[1])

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


async def main():
    failures = []

    def check(cond, msg):
        print(("  PASS  " if cond else "  FAIL  ") + msg)
        if not cond: failures.append(msg)

    print("\n[1] hub routing when no direct service exists")
    for lst in (ROUTE_PROMPTS, SELECT_PROMPTS, ITIN): lst.clear()
    cfg = {"configurable": {"thread_id": "r1"}}
    st, ints = await drive(
        cfg,
        new_state(place="Paris", origin="Jaipur", days=5, time_of_year="December 2026"),
        ["Mid", "Train to Delhi + flight", "x", "x", "x"],
    )
    check(st["current_step"] == "completed", "completes")
    check(ROUTE_PROMPTS and ROUTE_PROMPTS[0]["origin"] == "Jaipur",
          "connectivity analysed for the given origin")
    check(ROUTE_PROMPTS[0]["season"] == "December 2026",
          "route analysis is season-aware")

    analysis = st["origin_analysis"]
    check(analysis["direct_available"] is False, "no direct service detected")
    check(analysis["hub_city"] == "Delhi", f"hub identified (got {analysis['hub_city']})")

    tblock = SELECT_PROMPTS[0]["route_block"]
    check("NO direct service" in tblock, "transport prompt told there is no direct route")
    check("Delhi" in tblock, "transport prompt names the hub")
    check("Jaipur->Delhi" in tblock, "transport prompt spells out the first leg")
    check("Price EVERY leg separately" in tblock,
          "transport prompt demands per-leg pricing")

    print("\n[2] the chosen journey keeps its legs and costs")
    chosen = st["selections"]["transport"]
    check(len(chosen["legs"]) == 2, f"two legs stored (got {len(chosen['legs'])})")
    l1, l2 = chosen["legs"]
    check(l1["from_place"] == "Jaipur" and l1["to_place"] == "Delhi",
          "first leg is origin -> hub")
    check(l1["cost"] == "$30", f"origin->hub leg is priced (got {l1['cost']})")
    check(l2["from_place"] == "Delhi" and l2["to_place"] == "Paris",
          "second leg is hub -> destination")
    check(chosen["cost"] == "$430", "top-level cost is the journey total")

    print("\n[3] the itinerary is given the full journey and its costs")
    itin = ITIN[-1]
    check("Jaipur" in itin, "itinerary prompt knows the origin")
    check("Journey breakdown" in itin, "leg breakdown injected into the itinerary prompt")
    check("Jaipur -> Delhi by Train — $30" in itin,
          "each leg appears with its own cost in the itinerary prompt")
    # Budget summary is now rendered by the UI from selection costs, not written
    # into the itinerary markdown, so the prompt explicitly suppresses it.
    check("Do NOT append a budget summary" in itin,
          "itinerary told NOT to emit its own budget table")
    check("departing from Jaipur" in itin, "itinerary prompt states the departure city")

    print("\n[4] direct routes stay single-leg")
    for lst in (ROUTE_PROMPTS, SELECT_PROMPTS, ITIN): lst.clear()
    cfg = {"configurable": {"thread_id": "r2"}}
    st2, ints2 = await drive(
        cfg,
        new_state(place="Paris", origin="Delhi", days=4),
        ["Mid", "Direct flight", "x", "x", "x"],
    )
    check(st2["origin_analysis"]["direct_available"] is True, "direct service detected")
    rb = SELECT_PROMPTS[0]["route_block"]
    check("Direct services exist" in rb, "prompt reflects direct availability")
    check("NO direct service" not in rb, "no phantom hub instruction")
    check(len(st2["selections"]["transport"]["legs"]) == 1, "single leg stored")

    print("\n[5] missing origin degrades gracefully")
    for lst in (ROUTE_PROMPTS, SELECT_PROMPTS): lst.clear()
    cfg = {"configurable": {"thread_id": "r3"}}
    st3, _ = await drive(
        cfg, new_state(place="Rome", origin="", days=3),
        ["Mid", "Direct flight", "x", "x", "x"],
    )
    check(st3["current_step"] == "completed", "completes with no origin at all")
    check(st3["origin_analysis"] == {}, "no analysis attempted without an origin")
    check(ROUTE_PROMPTS == [], "no wasted LLM call for a missing origin")
    check(SELECT_PROMPTS[0]["route_block"] == "",
          "no journey instructions fabricated without an origin")

    print("\n[6] origin feeds long-term memory")
    hist = [
        {"origin": "Jaipur", "place": "Goa", "days": 4, "num_people": 1,
         "selections": {"transport": {"tier": "Low", "mode": "Train"}}},
        {"origin": "Jaipur", "place": "Delhi", "days": 3, "num_people": 1,
         "selections": {"transport": {"tier": "Low", "mode": "Train"}}},
        {"origin": "Mumbai", "place": "Pune", "days": 2, "num_people": 1,
         "selections": {"transport": {"tier": "Low", "mode": "Bus"}}},
    ]
    stats = compute_stats(hist)
    check(stats["home_origin"] == "Jaipur",
          f"most-used origin inferred as home (got {stats['home_origin']})")
    check(stats["frequent_origins"] == ["Jaipur", "Mumbai"],
          f"origins ranked by frequency (got {stats['frequent_origins']})")
    blk = profile_prompt_block({"display_name": "Yash", "stats": stats})
    check("Usually departs from Jaipur" in blk, "home city reaches the prompt block")
    check(compute_stats([])["frequent_origins"] == [], "no origins, no crash")
    check(compute_stats([{"place": "X", "days": 1, "num_people": 1}])["home_origin"] is None,
          "trips without an origin don't invent one")

    print("\n[7] per-user isolation still holds")
    check(st["origin"] == "Jaipur" and st2["origin"] == "Delhi",
          "each thread keeps its own origin")
    check("Jaipur" not in json.dumps(st2["origin_analysis"]),
          "Delhi thread has no trace of the Jaipur analysis")

    print("\n" + ("ALL PHASE 5 CHECKS PASSED" if not failures
                  else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
