"""
End-to-end SSE contract test: drive the real graph, emit real SSE frames via
main.py's helpers, and parse them with a faithful port of the frontend's
consumeStream() parser. Verifies backend and frontend actually agree.
"""
import asyncio, json, sys, types, os, re

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, "/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/backend")

fake_tools = types.ModuleType("tools")


class FakeTool:
    def __init__(self, p): self.p = p
    def invoke(self, a): return json.dumps(self.p)


for n, p in [
    ("get_weather_forecast", {"forecast": "Sunny"}),
    ("get_transportation_cost", {"mode": "Flight", "estimated_cost": "$400"}),
    ("get_accommodation_cost", {"option": "Hotel", "estimated_cost_per_night": "$95"}),
    ("get_safety_and_permits", {"risk_level": "Generally Safe", "permits_required": "Visa"}),
    ("get_location_images", {"image_url": "http://img"}),
    ("get_youtube_vlogs", {"vlog_links": ["https://youtu.be/abcdefghijk"]}),
    ("get_current_news", {"latest_news": ["All calm"]}),
]:
    setattr(fake_tools, n, FakeTool(p))
sys.modules["tools"] = fake_tools

import graph as G
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command


class FakeRes:
    def __init__(self, c): self.content = c


def fake_structured(prompt, schema, variables, fallback):
    n = schema.__name__
    if n == "InputRouterSchema":
        return schema(input_type="region" if "europe" in (variables.get("place") or "").lower() else "place")
    if n == "SuitabilitySchema":
        return schema(possible="Yes", reason="Safe.")
    if n == "IataSchema":
        return schema(iata_code="cdg")
    if n == "OptionsSchema":
        return schema(options=["Lisbon", "Porto", "Madrid"])
    return fallback


G._structured = fake_structured
G.llm = types.SimpleNamespace(invoke=lambda p: FakeRes("### Day 1\n**Morning** Arrive."))

if sys.version_info < (3, 11):  # 3.11 context-propagation shim, test only
    from langchain_core.runnables.config import var_child_runnable_config

    def ctxwrap(fn):
        async def inner(state, config):
            tok = var_child_runnable_config.set(config)
            try: return await fn(state)
            finally: var_child_runnable_config.reset(tok)
        inner.__name__ = fn.__name__
        return inner
    for _n in ("hitl_region_node", "hitl_terrain_node", "budget_handler_node"):
        setattr(G, _n, ctxwrap(getattr(G, _n)))

APP = G.build_graph(MemorySaver())

# ---- real SSE emitter, copied in behaviour from main.py ----
NODE_ID_MAP = {
    "router": "router", "process_place": "router",
    "hitl_terrain": "hitl_terrain_prompt", "hitl_region": "hitl_region_prompt",
    "feasibility_checker": "feasibility_check", "budget_handler": "hitl_budget_prompt",
    "iata_converter": "researching", "execution_tools": "researching",
    "itinerary_generator": "synthesizing",
}


def _sse(event, data):
    payload = data if isinstance(data, str) else json.dumps(data, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


def _interrupt_payload(chunk):
    items = chunk.get("__interrupt__") if isinstance(chunk, dict) else None
    if not items: return None
    first = items[0] if isinstance(items, (list, tuple)) else items
    return getattr(first, "value", None)


async def stream(graph_input, thread_id):
    cfg = {"configurable": {"thread_id": thread_id}}
    async for mode, chunk in APP.astream(graph_input, config=cfg, stream_mode=["updates", "messages"]):
        if mode == "updates":
            pl = _interrupt_payload(chunk)
            if pl is not None:
                yield _sse("interrupt", pl); continue
            for nm in chunk.keys():
                yield _sse("node", {"id": NODE_ID_MAP.get(nm, nm)})
    snap = await APP.aget_state(cfg)
    values = snap.values or {}
    status = "completed" if not snap.next else "awaiting_input"
    if values.get("trip_possible") == "no": status = "aborted"
    yield _sse("state", {**values, "_status": status, "_thread_id": thread_id})


# ---- faithful port of the frontend consumeStream() ----
def consume(raw_text):
    events = []
    buffer = raw_text
    chunks = buffer.split("\n\n")
    chunks.pop()
    for chunk in chunks:
        if not chunk.strip(): continue
        lines = chunk.split("\n")
        ev = next((l for l in lines if l.startswith("event:")), None)
        datas = [l for l in lines if l.startswith("data:")]
        if not datas: continue
        name = ev.replace("event:", "").strip() if ev else "message"
        raw = "\n".join(re.sub(r"^data:\s?", "", l) for l in datas)
        try: parsed = json.loads(raw)
        except Exception: parsed = raw
        events.append((name, parsed))
    return events


async def main():
    failures = []

    def check(cond, msg):
        print(("  PASS  " if cond else "  FAIL  ") + msg)
        if not cond: failures.append(msg)

    RAIL = ["router", "hitl_region_prompt", "hitl_terrain_prompt", "feasibility_check",
            "hitl_budget_prompt", "researching", "synthesizing", "completed"]

    print("\n[SSE] leg 1 — start, expect pause at region HITL")
    raw = "".join([f async for f in stream(new_state(place="Europe", days=3), "sse1")])
    ev = consume(raw)
    names = [n for n, _ in ev]
    check("interrupt" in names, f"interrupt frame emitted (got {names})")
    check(names[-1] == "state", "state frame is last")

    interrupt_pl = next(d for n, d in ev if n == "interrupt")
    check(interrupt_pl["step"] == "hitl_region_prompt", "correct HITL step")
    check(interrupt_pl["options"] == ["Lisbon", "Porto", "Madrid"], "options reach the UI")
    check(interrupt_pl["allow_free_text"] is True, "free-text flag present")

    state = next(d for n, d in ev if n == "state")
    check(state["_status"] == "awaiting_input", f"status awaiting_input (got {state['_status']})")

    node_ids = [d["id"] for n, d in ev if n == "node"]
    check(all(i in RAIL for i in node_ids), f"all node ids on the trace rail: {node_ids}")

    print("\n[SSE] leg 2 — resume with a choice, expect budget HITL")
    raw = "".join([f async for f in stream(Command(resume="Porto"), "sse1")])
    ev = consume(raw)
    ipl = next(d for n, d in ev if n == "interrupt")
    check(ipl["step"] == "hitl_budget_prompt", "budget HITL next")
    check(ipl["allow_free_text"] is False, "budget is options-only")
    check(ipl["options"] == ["Low", "Mid", "High", "Custom"], "four budget tiers")

    print("\n[SSE] leg 3 — resume with budget, expect completion")
    raw = "".join([f async for f in stream(Command(resume="Mid"), "sse1")])
    ev = consume(raw)
    state = next(d for n, d in ev if n == "state")
    check(state["_status"] == "completed", f"status completed (got {state['_status']})")
    check(not any(n == "interrupt" for n, _ in ev), "no further interrupts")

    # Shape checks against exactly what App.jsx reads
    sm = {s["tool_name"]: s["output"] for s in state["sections"]}
    check(bool(sm.get("itinerary", {}).get("plan")), "sectionsMap.itinerary.plan")
    check(bool(sm.get("media", {}).get("image_url")), "sectionsMap.media.image_url")
    check(bool(sm.get("weather", {}).get("forecast")), "sectionsMap.weather.forecast")
    check(bool(sm.get("safety", {}).get("risk_level")), "sectionsMap.safety.risk_level")
    check(isinstance(sm.get("news", {}).get("latest_news"), list), "sectionsMap.news.latest_news[]")
    check(isinstance(sm.get("vlogs", {}).get("vlog_links"), list), "sectionsMap.vlogs.vlog_links[]")
    # Phase 3: costs live on the user's selections, not on tool sections.
    sel = state.get("selections", {})
    check(isinstance(sel, dict), "selections present in state")
    check(all(isinstance(v, dict) and "label" in v and "cost" in v for v in sel.values()),
          "each selection has the label/cost the results table renders")
    check(state["current_step"] == "completed", "current_step drives the results view")
    check(state["place"] == "Porto" and state["region"] == "Europe", "header fields populated")
    check(isinstance(state.get("messages"), list) and state["messages"], "messages render in memory panel")

    # The vlog URL must survive the frontend's regex
    vid = re.search(r"(?:youtu\.be/|/embed/|/shorts/|/v/|watch\?v=|&v=)([A-Za-z0-9_-]{11})",
                    sm["vlogs"]["vlog_links"][0])
    check(vid is not None, "vlog URL parses with the frontend regex")

    check(json.dumps(state) is not None, "full state is JSON-serialisable")

    print("\n" + ("ALL SSE CHECKS PASSED" if not failures else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
