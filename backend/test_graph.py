"""Exercise the graph's interrupt/resume flow with everything external stubbed."""
import asyncio, json, sys, types, os

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, "/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/backend")

# ---- stub tools module before graph imports it ----
fake_tools = types.ModuleType("tools")


class FakeTool:
    def __init__(self, payload):
        self.payload = payload

    def invoke(self, args):
        return json.dumps(self.payload)


for name, payload in [
    ("get_weather_forecast", {"forecast": "Sunny", "avg_temp": "22C"}),
    ("get_transportation_cost", {"mode": "Flight", "estimated_cost": "$400"}),
    ("get_accommodation_cost", {"option": "Hotel", "estimated_cost_per_night": "$95"}),
    ("get_safety_and_permits", {"risk_level": "Generally Safe", "permits_required": "Visa"}),
    ("get_location_images", {"image_url": "http://img"}),
    ("get_youtube_vlogs", {"vlog_links": ["https://youtu.be/abcdefghijk"]}),
    ("get_current_news", {"latest_news": ["All calm"]}),
]:
    setattr(fake_tools, name, FakeTool(payload))
sys.modules["tools"] = fake_tools

import graph as G
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command


# ---- stub the LLM ----
class FakeRes:
    def __init__(self, content):
        self.content = content


def fake_structured(prompt, schema, variables, fallback):
    n = schema.__name__
    if n == "InputRouterSchema":
        p = (variables.get("place") or "").lower()
        if "mountain" in p or "beach" in p:
            return schema(input_type="terrain")
        if p in ("europe", "rajasthan", "texas"):
            return schema(input_type="region")
        return schema(input_type="place")
    if n == "SuitabilitySchema":
        if "war" in (variables.get("place") or "").lower():
            return schema(possible="No.", reason="Active conflict zone.")
        return schema(possible="Yes", reason="Safe and accessible.")
    if n == "IataSchema":
        return schema(iata_code="jai")
    if n == "OptionsSchema":
        return schema(options=["Alpha", "Beta", "Gamma", "Delta"])
    return fallback


G._structured = fake_structured
G.llm = types.SimpleNamespace(invoke=lambda p: FakeRes("### Day 1: Arrival\n**Morning** ..."))

# ---------------------------------------------------------------------------
# Python 3.11 emulation shim (TEST ONLY -- production code is untouched).
#
# LangGraph propagates the run context into async nodes with
# `asyncio.create_task(coro, context=...)`, which only exists on Python >= 3.11.
# This sandbox is 3.10, so interrupt() cannot see its config. The target runtime
# is 3.11.9, where this is automatic. We reproduce that propagation by setting
# the contextvar from the config LangGraph injects, leaving node bodies as-is.
# ---------------------------------------------------------------------------
if sys.version_info < (3, 11):
    from langchain_core.runnables.config import var_child_runnable_config

    def ctxwrap(fn):
        async def inner(state, config):
            token = var_child_runnable_config.set(config)
            try:
                return await fn(state)
            finally:
                var_child_runnable_config.reset(token)
        inner.__name__ = fn.__name__
        return inner

    for _n in ("hitl_region_node", "hitl_terrain_node", "budget_handler_node"):
        setattr(G, _n, ctxwrap(getattr(G, _n)))


async def drive(app, cfg, first_input, answers, label):
    """Run to completion, feeding each interrupt the next scripted answer."""
    inp = first_input
    seen_interrupts = []
    for _ in range(10):
        async for chunk in app.astream(inp, config=cfg, stream_mode="updates"):
            if "__interrupt__" in chunk:
                seen_interrupts.append(chunk["__interrupt__"][0].value)
        snap = await app.aget_state(cfg)
        if not snap.next:
            break
        if not answers:
            raise AssertionError(f"{label}: paused but no answer left")
        inp = Command(resume=answers.pop(0))
    return snap.values, seen_interrupts


async def main():
    app = G.build_graph(MemorySaver())
    failures = []

    def check(cond, msg):
        print(("  PASS  " if cond else "  FAIL  ") + msg)
        if not cond:
            failures.append(msg)

    # --- Case 1: direct place, Mid budget ---
    print("\n[1] place -> budget HITL -> completed")
    cfg = {"configurable": {"thread_id": "t1"}}
    st, ints = await drive(app, cfg, new_state(place="Paris", days=3, num_people=2),
                           ["Mid"], "case1")
    check(st["current_step"] == "completed", f"completes (got {st['current_step']})")
    check(len(ints) == 1 and ints[0]["step"] == "hitl_budget_prompt", "exactly one budget interrupt")
    check(ints[0]["options"] == ["Low", "Mid", "High", "Custom"], "budget options offered")
    check(st["budget_choice"] == "Mid", "budget recorded")
    sm = {s["tool_name"]: s["output"] for s in st["sections"]}
    check("itinerary" in sm and sm["itinerary"]["plan"], "itinerary generated")
    # transportation/accommodation moved out of `sections` into `selections`.
    check(all(k in sm for k in ["weather", "safety", "media", "vlogs", "news"]),
          "all research sections present")
    check(set(st["selections"]) == {"transport", "accommodation", "food", "activities"},
          "all four selection sections resolved")
    check(st["destination_iata"] == "JAI", "IATA uppercased")

    # --- Case 2: region -> place HITL, then budget ---
    print("\n[2] region -> place HITL -> budget HITL")
    cfg = {"configurable": {"thread_id": "t2"}}
    st, ints = await drive(app, cfg, new_state(place="Europe", days=4),
                           ["Lisbon", "High"], "case2")
    check([i["step"] for i in ints] == ["hitl_region_prompt", "hitl_budget_prompt"],
          f"region then budget (got {[i['step'] for i in ints]})")
    check(st["place"] == "Lisbon", f"place replaced by human choice (got {st['place']})")
    check(st["region"] == "Europe", "original region retained")
    check(ints[0]["options"] == ["Alpha", "Beta", "Gamma", "Delta"], "LLM options surfaced")
    check(st["current_step"] == "completed", "completes")

    # --- Case 3: terrain -> region -> place cascade ---
    print("\n[3] terrain -> region -> place cascade")
    cfg = {"configurable": {"thread_id": "t3"}}
    st, ints = await drive(app, cfg, new_state(place="snowy mountains", days=5),
                           ["Swiss Alps", "Zermatt", "Custom"], "case3")
    check([i["step"] for i in ints] ==
          ["hitl_terrain_prompt", "hitl_region_prompt", "hitl_budget_prompt"],
          f"three-stage cascade (got {[i['step'] for i in ints]})")
    check(st["terrain"] == "snowy mountains", "terrain retained")
    check(st["region"] == "Swiss Alps", "region from human")
    check(st["place"] == "Zermatt", "place from human")
    # Phase 3 replaced the three-itinerary matrix: Custom now offers one option
    # per tier within each section, and the user mixes them.
    check(not st.get("custom_tiers"), "legacy custom_tiers matrix no longer produced")
    check(set(st["selections"]) == {"transport", "accommodation", "food", "activities"},
          f"all four sections resolved (got {sorted(st['selections'])})")
    sm3 = {x["tool_name"]: x["output"] for x in st["sections"]}
    check(bool(sm3.get("itinerary", {}).get("plan")), "single itinerary produced")

    # --- Case 4: infeasible trip ends early ---
    print("\n[4] infeasible destination aborts")
    cfg = {"configurable": {"thread_id": "t4"}}
    st, ints = await drive(app, cfg, new_state(place="war zone", days=2), [], "case4")
    check(st["trip_possible"] == "no", f"normalised 'No.' -> 'no' (got {st['trip_possible']!r})")
    check(ints == [], "no budget prompt after abort")
    check(st["current_step"] == "feasibility_check", "stops at feasibility")

    # --- Case 5: thread-scoped memory + isolation ---
    print("\n[5] thread-scoped memory")
    s1 = (await app.aget_state({"configurable": {"thread_id": "t1"}})).values
    s3 = (await app.aget_state({"configurable": {"thread_id": "t3"}})).values
    check(len(s1["messages"]) >= 4, f"t1 has memory ({len(s1['messages'])} turns)")
    check(len(s3["messages"]) > len(s1["messages"]), "t3 (3 HITLs) has more turns than t1")
    check(all("role" in m and "content" in m and "ts" in m for m in s1["messages"]),
          "message shape intact")
    check("Zermatt" in json.dumps(s3["messages"]), "t3 memory holds its own answers")
    check("Zermatt" not in json.dumps(s1["messages"]), "t1 memory NOT polluted by t3")
    check(sum(1 for m in s1["messages"] if m["content"] == "Mid") == 1,
          "resume did not duplicate the answer message")

    # --- Case 6: resume does not restart from START ---
    print("\n[6] resume continues, never restarts")
    cfg = {"configurable": {"thread_id": "t6"}}
    async for _ in app.astream(new_state(place="Europe", days=3), config=cfg,
                               stream_mode="updates"):
        pass
    ran = []
    async for chunk in app.astream(Command(resume="Porto"), config=cfg,
                                   stream_mode="updates"):
        ran.extend(k for k in chunk if k != "__interrupt__")
    check("router" not in ran, f"router did NOT re-run on resume (ran: {ran})")
    check("hitl_region" in ran, "resumed inside the interrupted node")

    print("\n" + ("ALL CHECKS PASSED" if not failures
                  else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
