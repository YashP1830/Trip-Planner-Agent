"""Phase 6: citizenship-aware permits, multi-select activities, travel-day split."""
import asyncio, json, sys, types, os

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, "/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/backend")

CALLS = []
fake_tools = types.ModuleType("tools")


class FakeTool:
    def __init__(self, name, payload):
        self.name, self.payload = name, payload
    def invoke(self, args):
        CALLS.append((self.name, args))
        return json.dumps(self.payload)


for n, p in [
    ("get_weather_forecast", {"forecast": "Clear"}),
    ("get_transportation_cost", {"mode": "Flight", "estimated_cost": "$400"}),
    ("get_accommodation_cost", {"option": "Hotel", "estimated_cost_per_night": "$95"}),
    ("get_safety_and_permits", {"risk_level": "Generally Safe"}),
    ("get_location_images", {"image_url": "http://img"}),
    ("get_youtube_vlogs", {"vlog_links": []}),
    ("get_current_news", {"latest_news": ["x"], "news_items": [{"title": "x", "snippet": "s", "link": "http://n"}]}),
]:
    setattr(fake_tools, n, FakeTool(n, p))
sys.modules["tools"] = fake_tools

import graph as G
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

PERMIT_VARS = []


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
        return schema(options=["A", "B"])
    if n == "PermitSchema":
        PERMIT_VARS.append(variables)
        # Simulate a sensible model: domestic (place inside country) -> no visa.
        place = (variables.get("place") or "").lower()
        country = (variables.get("country") or "").lower()
        if country == "india" and place in ("goa", "jaipur", "kerala"):
            return schema(visa_required="no",
                          note="Domestic trip within India — no visa or permit needed.")
        return schema(visa_required="yes",
                      note="A tourist visa is typically required.")
    if n == "TripOptionList":
        rule = variables.get("tier_rule", "")
        n_opts = 3 if "EXACTLY 3" in rule else 4
        return schema(options=[
            G.TripOption(label=f"Opt{i}", detail=f"d{i}", cost=f"₹{i}000",
                         tier="Mid", mode="Train")
            for i in range(1, n_opts + 1)
        ])
    return fallback


G._structured = fake_structured
G.llm = types.SimpleNamespace(invoke=lambda p: FakeRes("### Day 1\nGo."))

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


async def drive(cfg, first, answers, limit=20):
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

    print("\n[1] domestic traveller gets no visa notice")
    cfg = {"configurable": {"thread_id": "d1"}}
    st, ints = await drive(
        cfg,
        new_state(place="Goa", origin="Jaipur", days=4,
                  profile={"display_name": "Yash", "country": "India"}, user_id="u1"),
        ["Mid", "Opt1", "Opt1", "Opt1", '["Opt1"]'],
    )
    safety = {s["tool_name"]: s["output"] for s in st["sections"]}["safety"]
    check("no visa" in safety["permits_required"].lower()
          or "domestic" in safety["permits_required"].lower(),
          f"India→Goa: no visa (got {safety['permits_required']!r})")
    check(PERMIT_VARS and PERMIT_VARS[0]["country"] == "India",
          "permit assessment received the traveller's country")

    print("\n[2] foreign traveller still gets a visa notice")
    cfg = {"configurable": {"thread_id": "d2"}}
    st2, _ = await drive(
        cfg,
        new_state(place="Paris", origin="Delhi", days=4,
                  profile={"display_name": "Yash", "country": "India"}, user_id="u1"),
        ["Mid", "Opt1", "Opt1", "Opt1", '["Opt1"]'],
    )
    s2 = {s["tool_name"]: s["output"] for s in st2["sections"]}["safety"]
    check("visa" in s2["permits_required"].lower(), "India→Paris: visa mentioned")

    print("\n[3] no country on file -> generic, no false visa claim")
    cfg = {"configurable": {"thread_id": "d3"}}
    st3, _ = await drive(
        cfg, new_state(place="Rome", days=3, user_id="u2"),
        ["Mid", "Opt1", "Opt1", "Opt1", '["Opt1"]'],
    )
    s3 = {s["tool_name"]: s["output"] for s in st3["sections"]}["safety"]
    check("nationality" in s3["permits_required"].lower()
          or "embassy" in s3["permits_required"].lower(),
          f"generic permit line (got {s3['permits_required']!r})")

    print("\n[4] activities is multi-select and combines picks")
    act_prompt = next(i for i in ints if i["step"] == "hitl_activities_prompt")
    check(act_prompt.get("allow_multi") is True, "activities interrupt flags allow_multi")
    # In case 1 we answered activities with '["Opt1"]' (single) — verify a
    # genuine multi-pick combines. Re-run a trip choosing two activities.
    cfg = {"configurable": {"thread_id": "m1"}}
    stm, _ = await drive(
        cfg, new_state(place="Goa", origin="Jaipur", days=4,
                       profile={"country": "India"}, user_id="u1"),
        ["Mid", "Opt1", "Opt1", "Opt1", '["Opt1", "Opt2"]'],
    )
    act = stm["selections"]["activities"]
    check(act["label"] == "Opt1 + Opt2", f"labels combined (got {act['label']!r})")
    check(len(act.get("items", [])) == 2, "both picks retained as items")
    check(act["cost"].startswith("₹") and "3" in act["cost"],
          f"costs summed with currency kept (got {act['cost']!r})")

    print("\n[5] other sections stay single-select")
    check("items" not in stm["selections"]["transport"], "transport is single-select")

    print("\n[6] travel-hours helper drives the day split")
    check(G._travel_hours([{"duration": "9h"}, {"duration": "5h"}]) == 14.0, "sums leg hours")
    check(G._travel_hours([{"duration": "1h30m"}]) == 1.5, "parses h+m")
    check(G._travel_hours([]) == 0.0, "no legs -> 0")

    print("\n" + ("ALL PHASE 6 CHECKS PASSED" if not failures
                  else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
