import asyncio
import warnings
import hmac
import json
import os
import sys
from contextlib import asynccontextmanager
from typing import Any, Dict, Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from langgraph.types import Command

from graph import build_graph, llm
from memory import NARRATIVE_PROMPT, ARCHETYPES, compute_stats
from persistence import persistence
from state import new_state

load_dotenv()

# LangGraph propagates the run context into async nodes using
# `asyncio.create_task(coro, context=...)`, which is Python 3.11+. On 3.10 the
# context is lost and every `interrupt()` dies with the deeply unhelpful
# "Called get_config outside of a runnable context". Fail loudly and early
# instead. (This project's venv is 3.11.9.)
if sys.version_info < (3, 11):
    raise RuntimeError(
        f"Python 3.11+ is required for human-in-the-loop interrupts "
        f"(running {sys.version_info.major}.{sys.version_info.minor})."
    )

# The compiled graph is built at startup, once the Postgres checkpointer exists.
GRAPH = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global GRAPH
    checkpointer = await persistence.open()
    GRAPH = build_graph(checkpointer)
    yield
    await persistence.close()


app = FastAPI(lifespan=lifespan)

# Phase 2: the browser no longer talks to this service -- Express does. CORS is
# therefore not the security boundary here and is left closed by default; the
# shared-secret dependency below is what actually guards these routes.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o for o in os.environ.get("CORS_ORIGINS", "").split(",") if o],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

INTERNAL_API_KEY = os.environ.get("INTERNAL_API_KEY", "")


async def require_internal(
    x_internal_key: str = Header(default=""),
    x_user_id: str = Header(default=""),
) -> str:
    """
    Gate every route behind the shared secret Express holds, and take the
    caller's identity from the X-User-Id header.

    Trusting a header for identity is only safe because this service is bound to
    localhost and requires a secret no browser has. Express authenticates the
    JWT and sets X-User-Id itself; a client cannot forge it without the secret.
    """
    if not INTERNAL_API_KEY:
        raise HTTPException(
            status_code=500,
            detail="INTERNAL_API_KEY is not configured on the Python service.",
        )
    # compare_digest avoids leaking the secret through response-time differences
    if not hmac.compare_digest(x_internal_key, INTERNAL_API_KEY):
        raise HTTPException(status_code=401, detail="Invalid internal API key.")
    if not x_user_id:
        raise HTTPException(status_code=401, detail="Missing X-User-Id.")
    return x_user_id


class StartFlowRequest(BaseModel):
    thread_id: str
    place: str
    origin: str = ""
    num_people: int = 1
    days: int = 3
    time_of_year: str = ""


class ContinueFlowRequest(BaseModel):
    thread_id: str
    user_input: str


# Maps real graph node names onto the ids the frontend's Agent Trace rail uses.
# Previously empty, which meant the rail never matched a node and every step
# stayed greyed out for the whole run.
NODE_ID_MAP = {
    "router": "router",
    "process_place": "router",
    "hitl_terrain": "hitl_terrain_prompt",
    "hitl_region": "hitl_region_prompt",
    "feasibility_checker": "feasibility_check",
    "budget_handler": "hitl_budget_prompt",
    "iata_converter": "researching",
    "route_analysis": "researching",
    "research": "researching",
    # Generator and chooser share a rail step: the user sees one stage.
    "transport_options": "hitl_transport_prompt",
    "transport_choose": "hitl_transport_prompt",
    "accommodation_options": "hitl_accommodation_prompt",
    "accommodation_choose": "hitl_accommodation_prompt",
    "food_options": "hitl_food_prompt",
    "food_choose": "hitl_food_prompt",
    "activities_options": "hitl_activities_prompt",
    "activities_choose": "hitl_activities_prompt",
    "itinerary_generator": "synthesizing",
}


async def update_profile_after_trip(
    user_id: str, thread_id: str, values: Dict[str, Any]
) -> None:
    """
    Fold a finished trip into the traveller's long-term profile.

    Stats are recomputed from the full history rather than incremented, so they
    can never drift out of step with the underlying rows — and re-deriving them
    is what makes "reset and rebuild" possible at all.
    """
    await persistence.record_trip(user_id, thread_id, values)

    history = await persistence.list_trip_history(user_id)
    stats = compute_stats(history)

    existing = await persistence.get_profile(user_id) or {}
    narrative = existing.get("narrative") or ""
    try:
        rendered = NARRATIVE_PROMPT.format(
            stats=json.dumps(stats, default=str),
            trips=json.dumps(history[:5], default=str)[:2000],
            previous=narrative or "(none yet)",
        )
        res = await asyncio.to_thread(llm.invoke, rendered)
        narrative = (res.content or "").strip() or narrative
    except Exception as exc:
        # Keep the previous narrative rather than blanking it: stale prose is
        # better than none, and the stats above are already up to date.
        print(f"[memory] narrative generation failed: {exc}")

    await persistence.save_derived(user_id, stats, narrative)


def _sse(event: str, data: Any) -> str:
    payload = data if isinstance(data, str) else json.dumps(data, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


def _config(thread_id: str) -> Dict[str, Any]:
    return {"configurable": {"thread_id": thread_id}}


def _interrupt_payload(chunk: Any) -> Optional[Dict[str, Any]]:
    """Pull the payload out of LangGraph's __interrupt__ update."""
    items = chunk.get("__interrupt__") if isinstance(chunk, dict) else None
    if not items:
        return None
    first = items[0] if isinstance(items, (list, tuple)) else items
    return getattr(first, "value", None)


async def run_graph_stream(graph_input: Any, thread_id: str, user_id: str):
    """
    Drive the graph and forward four SSE event types:

      node      a graph node finished -> advance the Agent Trace rail live
      token     an LLM streamed a partial chunk -> show text as it is written
      interrupt the graph paused for human input -> render the HITL card
      state     final checkpointed state once the run pauses or completes
    """
    config = _config(thread_id)
    try:
        async for mode, chunk in GRAPH.astream(
            graph_input, config=config, stream_mode=["updates", "messages"]
        ):
            if mode == "updates":
                payload = _interrupt_payload(chunk)
                if payload is not None:
                    yield _sse("interrupt", payload)
                    continue
                for node_name in chunk.keys():
                    yield _sse("node", {"id": NODE_ID_MAP.get(node_name, node_name)})
            elif mode == "messages":
                message_chunk, _meta = chunk
                content = getattr(message_chunk, "content", None)
                if content:
                    yield _sse("token", content)
    except Exception as exc:  # surface failures instead of a silent dead stream
        yield _sse("error", {"message": str(exc)})

    snapshot = await GRAPH.aget_state(config)
    values = snapshot.values or {}

    # `next` is non-empty while the graph is parked at an interrupt.
    status = "completed" if not snapshot.next else "awaiting_input"
    if values.get("trip_possible") == "no":
        status = "aborted"
    await persistence.touch_thread(thread_id, status, user_id)

    # Long-term memory updates only on a *finished* trip. A half-abandoned run
    # is a weak signal -- the user never committed to those choices -- and an
    # aborted one says nothing about preference at all.
    if status == "completed" and values.get("selections"):
        try:
            await update_profile_after_trip(user_id, thread_id, values)
        except Exception as exc:
            # Memory is an enhancement. Failing to learn from a trip must never
            # break delivery of the trip the user just waited for.
            print(f"[memory] profile update failed for {user_id}: {exc}")

    yield _sse("state", {**values, "_status": status, "_thread_id": thread_id})


@app.post("/api/trip/start")
async def start_trip(req: StartFlowRequest, user_id: str = Depends(require_internal)):
    await persistence.upsert_thread(
        req.thread_id,
        user_id=user_id,
        title=req.place or "Untitled trip",
        place=req.place,
        num_people=req.num_people,
        days=req.days,
    )
    # Long-term memory is read once here and carried in state, so the four
    # option-generation nodes personalise without four extra DB round-trips.
    profile = await persistence.get_profile(user_id) or {}
    initial = new_state(
        place=req.place,
        origin=req.origin.strip(),
        num_people=req.num_people,
        days=req.days,
        time_of_year=req.time_of_year,
        profile=profile,
        user_id=user_id,
    )
    return StreamingResponse(
        run_graph_stream(initial, req.thread_id, user_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/trip/continue")
async def continue_trip(
    req: ContinueFlowRequest, user_id: str = Depends(require_internal)
):
    """
    Resume a paused graph.

    Command(resume=...) hands the value straight back to the `interrupt()` call
    that is still parked inside the node, and execution picks up from there.
    The old implementation passed a whole state dict as graph input, which made
    LangGraph start over at START -- the router re-ran and re-asked the same
    question forever.
    """
    # Ownership first: without this, knowing a thread_id would let anyone drive
    # someone else's graph.
    if not await persistence.owns_thread(req.thread_id, user_id):
        raise HTTPException(status_code=404, detail="Thread not found.")

    snapshot = await GRAPH.aget_state(_config(req.thread_id))
    if not snapshot.next:
        raise HTTPException(
            status_code=409,
            detail="This thread is not waiting for input.",
        )

    return StreamingResponse(
        run_graph_stream(Command(resume=req.user_input), req.thread_id, user_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/threads")
async def list_threads(limit: int = 50, user_id: str = Depends(require_internal)):
    return {"threads": await persistence.list_threads(user_id, limit)}


@app.get("/api/threads/{thread_id}")
async def get_thread(thread_id: str, user_id: str = Depends(require_internal)):
    """Rehydrate a past thread straight from the Postgres checkpoint."""
    # The checkpointer knows nothing about users, so ownership has to be
    # verified against the index before any state is read back.
    if not await persistence.owns_thread(thread_id, user_id):
        raise HTTPException(status_code=404, detail="Thread not found.")

    snapshot = await GRAPH.aget_state(_config(thread_id))
    if not snapshot.values:
        raise HTTPException(status_code=404, detail="Thread not found.")

    status = "completed" if not snapshot.next else "awaiting_input"
    if snapshot.values.get("trip_possible") == "no":
        status = "aborted"

    pending = None
    if snapshot.next:
        interrupts = getattr(snapshot, "interrupts", None) or ()
        if interrupts:
            pending = getattr(interrupts[0], "value", None)

    return {
        "state": {**snapshot.values, "_status": status, "_thread_id": thread_id},
        "pending_interrupt": pending,
    }


@app.delete("/api/threads/{thread_id}")
async def delete_thread(thread_id: str, user_id: str = Depends(require_internal)):
    if not await persistence.delete_thread(thread_id, user_id):
        raise HTTPException(status_code=404, detail="Thread not found.")
    return {"ok": True}


class ProfilePatch(BaseModel):
    display_name: Optional[str] = None
    country: Optional[str] = None
    age: Optional[int] = None


def _profile_response(profile: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    profile = profile or {}
    stats = profile.get("stats") or {}
    return {
        "profile": {
            "display_name": profile.get("display_name"),
            "country": profile.get("country"),
            "age": profile.get("age"),
            "narrative": profile.get("narrative"),
            "stats": stats,
            "archetype": stats.get("archetype", "new"),
            "archetype_label": ARCHETYPES.get(stats.get("archetype", "new")),
            "updated_at": profile.get("updated_at"),
        }
    }


@app.get("/api/profile")
async def get_profile(user_id: str = Depends(require_internal)):
    return _profile_response(await persistence.get_profile(user_id))


@app.patch("/api/profile")
async def patch_profile(req: ProfilePatch, user_id: str = Depends(require_internal)):
    if req.age is not None and not (13 <= req.age <= 120):
        raise HTTPException(status_code=400, detail="Age must be between 13 and 120.")
    updated = await persistence.upsert_personal(
        user_id,
        display_name=(req.display_name or None),
        country=(req.country or None),
        age=req.age,
    )
    return _profile_response(updated)


@app.delete("/api/profile/learned")
async def reset_learned(user_id: str = Depends(require_internal)):
    """Forget inferred behaviour. Name, country and age are kept."""
    await persistence.reset_learned(user_id)
    return _profile_response(await persistence.get_profile(user_id))


@app.get("/api/profile/history")
async def profile_history(user_id: str = Depends(require_internal)):
    return {"history": await persistence.list_trip_history(user_id)}


@app.get("/api/health")
async def health():
    return {"ok": GRAPH is not None}

warnings.filterwarnings("ignore", message=".*PydanticSerializationUnexpectedValue.*")