"""Phase 3: multi-stage HITL, time-of-year propagation, agent-pick escape hatch."""
import asyncio, json, sys, types, os

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, "/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/backend")

# ---- stub tools, recording what they were called with ----
CALLS = []
fake_tools = types.ModuleType("tools")


class FakeTool:
    def __init__(self, name, payload):
        self.name, self.payload = name, payload

    def invoke(self, args):
        CALLS.append((self.name, args))
        return json.dumps(self.payload)


for n, p in [
    ("get_weather_forecast", {"forecast": "Cold and clear", "season": "December 2026"}),
    ("get_transportation_cost", {"mode": "Flight", "estimated_cost": "$400"}),
    ("get_accommodation_cost", {"option": "Hotel", "estimated_cost_per_night": "$95"}),
    ("get_safety_and_permits", {"risk_level": "Generally Safe", "permits_required": "Visa"}),
    ("get_location_images", {"image_url": "http://img"}),
    ("get_youtube_vlogs", {"vlog_links": ["https://youtu.be/abcdefghijk"]}),
    ("get_current_news", {"latest_news": ["All calm"]}),
]:
    setattr(fake_tools, n, FakeTool(n, p))
sys.modules["tools"] = fake_tools

import graph as G
from state import new_state
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command

PROMPTS_SEEN = []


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
        return schema(options=["Ile-de-France", "Urban"])
    if n == "TripOptionList":
        # Record what the selection prompts were given, so we can assert that
        # season and prior choices actually reach the model.
        PROMPTS_SEEN.append(variables)
        rule = variables.get("tier_rule", "")
        if "EXACTLY 3" in rule:  # Custom: one per tier
            return schema(options=[
                G.TripOption(label="Budget pick", detail="cheap", cost="$50", tier="Low", mode="Bus"),
                G.TripOption(label="Middle pick", detail="fine", cost="$200", tier="Mid", mode="Train"),
                G.TripOption(label="Premium pick", detail="lux", cost="$900", tier="High", mode="Flight"),
            ])
        return schema(options=[
            G.TripOption(label=f"Option {i}", detail=f"detail {i}", cost=f"${i}00",
                         tier="Mid", mode="Train")
            for i in range(1, 5)
        ])
    return fallback


G._structured = fake_structured
G.llm = types.SimpleNamespace(invoke=lambda p: FakeRes("### Day 1\n**Morning** Go."))

if sys.version_info < (3, 11):  # 3.11 context-propagation shim, test only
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
        if not answers:
            raise AssertionError(f"paused with no answer left at {seen[-1]['step']}")
        inp = Command(resume=answers.pop(0))
    return snap.values, seen


async def main():
    failures = []

    def check(cond, msg):
        print(("  PASS  " if cond else "  FAIL  ") + msg)
        if not cond: failures.append(msg)

    print("\n[1] fixed tier: four sequential selection prompts")
    cfg = {"configurable": {"thread_id": "p1"}}
    st, ints = await drive(
        cfg,
        new_state(place="Paris", days=4, num_people=2, time_of_year="December 2026"),
        ["Mid", "Option 2", "Option 1", "Option 3", "Option 4"],
    )
    steps = [i["step"] for i in ints]
    check(
        steps == ["hitl_budget_prompt", "hitl_transport_prompt",
                  "hitl_accommodation_prompt", "hitl_food_prompt",
                  "hitl_activities_prompt"],
        f"five prompts in order (got {steps})",
    )
    check(st["current_step"] == "completed", "run completes")

    sel = st["selections"]
    check(set(sel) == {"transport", "accommodation", "food", "activities"},
          f"all four selections stored (got {sorted(sel)})")
    check(sel["transport"]["label"] == "Option 2", "transport = the chosen option")
    check(sel["accommodation"]["label"] == "Option 1", "accommodation = the chosen option")
    check(sel["food"]["label"] == "Option 3", "food = the chosen option")
    check(sel["activities"]["label"] == "Option 4", "activities = the chosen option")

    print("\n[2] option cards carry everything the UI renders")
    card = ints[1]
    check(card["kind"] == "option_cards", "kind marks it as rich cards")
    check(card["allow_agent_pick"] is True, "agent-pick offered")
    check(len(card["options"]) == 4, f"4 options at a fixed tier (got {len(card['options'])})")
    check(
        all(all(k in o for k in ("label", "detail", "cost", "tier", "mode"))
            for o in card["options"]),
        "every option has label/detail/cost/tier/mode",
    )
    check(bool(card.get("title")) and bool(card.get("question")), "has title and question")

    print("\n[3] time of year reaches tools and prompts")
    weather_args = next(a for n, a in CALLS if n == "get_weather_forecast")
    check(weather_args.get("time_of_year") == "December 2026",
          f"weather tool got the season (got {weather_args.get('time_of_year')!r})")
    safety_args = next(a for n, a in CALLS if n == "get_safety_and_permits")
    check(safety_args.get("time_of_year") == "December 2026", "safety tool got the season")
    vlog_args = next(a for n, a in CALLS if n == "get_youtube_vlogs")
    check(vlog_args.get("time_of_year") == "December 2026", "vlog tool got the season")
    check(all(p.get("season") == "December 2026" for p in PROMPTS_SEEN),
          "every selection prompt got the season")

    print("\n[4] later prompts see earlier choices")
    first_ctx = json.loads(PROMPTS_SEEN[0]["context"])
    last_ctx = json.loads(PROMPTS_SEEN[-1]["context"])
    check(first_ctx["already_chosen"] == {}, "transport prompt sees no prior choices")
    check(set(last_ctx["already_chosen"]) == {"transport", "accommodation", "food"},
          f"activities prompt sees the three prior choices (got {sorted(last_ctx['already_chosen'])})")
    check("conditions" in last_ctx and last_ctx["conditions"].get("weather"),
          "live weather is passed into selection prompts")

    # The generate/pause split exists to stop options being regenerated on
    # resume. One generation per section is the whole point.
    check(len(PROMPTS_SEEN) == 4,
          f"options generated exactly once per section (got {len(PROMPTS_SEEN)} LLM calls)")
    shown = [o["label"] for o in ints[1]["options"]]
    check(st["selections"]["transport"] in ints[1]["options"] or
          st["selections"]["transport"]["label"] in shown,
          "the stored choice is one of the options actually shown")

    print("\n[5] Custom gives one option per tier, per section")
    CALLS.clear(); PROMPTS_SEEN.clear()
    cfg = {"configurable": {"thread_id": "p2"}}
    st, ints = await drive(
        cfg,
        new_state(place="Rome", days=3, time_of_year="March 2027"),
        ["Custom", "Premium pick", "Budget pick", "Middle pick", "Budget pick"],
    )
    tcard = ints[1]
    tiers = [o["tier"] for o in tcard["options"]]
    check(tiers == ["Low", "Mid", "High"], f"exactly one option per tier (got {tiers})")
    check(len(tcard["options"]) == 3, "three options under Custom")

    sel = st["selections"]
    check(sel["transport"]["tier"] == "High", "user took the premium transport")
    check(sel["accommodation"]["tier"] == "Low", "…but the budget hotel")
    check(sel["food"]["tier"] == "Mid", "…and mid-range food")
    check(
        len({sel[k]["tier"] for k in sel}) > 1,
        "Custom genuinely mixes tiers across sections",
    )
    check(st["current_step"] == "completed", "Custom run completes with ONE itinerary")
    sm = {s["tool_name"]: s["output"] for s in st["sections"]}
    check(bool(sm.get("itinerary", {}).get("plan")), "single itinerary produced")
    check(not st.get("custom_tiers"), "no legacy three-itinerary matrix")

    print("\n[6] agent-pick escape hatch")
    cfg = {"configurable": {"thread_id": "p3"}}
    st, ints = await drive(
        cfg,
        new_state(place="Oslo", days=2, time_of_year="June 2026"),
        ["Low", G.AGENT_PICK, G.AGENT_PICK, G.AGENT_PICK, G.AGENT_PICK],
    )
    check(st["current_step"] == "completed", "completes with every choice delegated")
    check(
        all(v["label"] == "Option 1" for v in st["selections"].values()),
        "agent-pick takes the first (best) option each time",
    )
    delegated = [m for m in st["messages"] if "chosen by the agent" in m.get("content", "")]
    check(len(delegated) == 4, f"all four delegations recorded in memory (got {len(delegated)})")

    print("\n[7] unmatched resume values never corrupt state")
    cfg = {"configurable": {"thread_id": "p4"}}
    st, _ = await drive(
        cfg,
        new_state(place="Lima", days=2),
        ["Mid", "does-not-exist", "2", "option 3", ""],
    )
    check(st["selections"]["transport"]["label"] == "Option 1",
          "garbage input falls back to the top option")
    check(st["selections"]["accommodation"]["label"] == "Option 3",
          "numeric index resolves (index 2 -> 3rd option)")
    check(st["selections"]["food"]["label"] == "Option 3",
          "case-insensitive label match works")
    check(st["selections"]["activities"]["label"] == "Option 1",
          "empty string falls back to the top option")
    check(all(isinstance(v, dict) and "cost" in v for v in st["selections"].values()),
          "every selection is a well-formed option object")

    print("\n[8] no duplicate writes across resume")
    cfg = {"configurable": {"thread_id": "p5"}}
    st, _ = await drive(
        cfg,
        new_state(place="Kyoto", days=3, time_of_year="April 2027"),
        ["High", "Option 1", "Option 2", "Option 1", "Option 2"],
    )
    labels = [m["content"] for m in st["messages"] if m["role"] == "user"]
    check(len(labels) == len(set(labels)) or len(labels) == 5 + 1,
          f"no answer recorded twice ({len(labels)} user turns)")
    names = [s["tool_name"] for s in st["sections"]]
    check(len(names) == len(set(names)), f"no duplicate sections (got {names})")

    print("\n" + ("ALL PHASE 3 CHECKS PASSED" if not failures
                  else f"{len(failures)} FAILURES: {failures}"))
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
