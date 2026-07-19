from typing import Annotated, Dict, Any, List
from typing_extensions import TypedDict


def merge_sections(
    current: List[Dict[str, Any]] | None,
    new_data: List[Dict[str, Any]] | None,
) -> List[Dict[str, Any]]:
    """Upsert tool outputs by tool_name, preserving insertion order."""
    updated: Dict[str, Any] = {}
    for item in current or []:
        updated[item["tool_name"]] = item["output"]
    for item in new_data or []:
        updated[item["tool_name"]] = item["output"]
    return [{"tool_name": k, "output": v} for k, v in updated.items()]


def merge_selections(
    current: Dict[str, Any] | None,
    new_data: Dict[str, Any] | None,
) -> Dict[str, Any]:
    """
    Merge one section's choice into the rest.

    Each selection node returns only its own key. With plain dict replacement
    the transport choice would be wiped the moment accommodation was picked.
    """
    return {**(current or {}), **(new_data or {})}


def append_messages(
    current: List[Dict[str, Any]] | None,
    new_data: List[Dict[str, Any]] | None,
) -> List[Dict[str, Any]]:
    """
    Thread-scoped short-term memory.

    Every user intervention and every agent reply is appended here. Because the
    whole GraphState is checkpointed to Postgres under a thread_id, this list IS
    the conversation history for that thread: reload the thread, get the
    conversation back. Nodes can also read it to stay consistent with what was
    already said earlier in the same thread.
    """
    return (current or []) + (new_data or [])


class GraphState(TypedDict, total=False):
    # --- user inputs ---
    place: str
    terrain: str
    region: str
    num_people: int
    days: int
    time_of_year: str
    origin: str            # where the journey starts (usually home)

    # How the origin actually connects to the destination: whether a direct
    # service exists, and which hub to route through if it doesn't. Computed
    # once and reused, so the transport options can be built around real
    # connectivity instead of the model guessing per option.
    origin_analysis: Dict[str, Any]

    # --- routing / control ---
    routing_target: str      # "place" | "region" | "terrain"
    current_step: str
    trip_possible: str       # "yes" | "no"
    reason: str

    # --- budget ---
    budget_choice: str       # "High" | "Mid" | "Low" | "Custom"

    # --- geo ---
    destination_iata: str
    origin_iata: str

    # --- outputs ---
    sections: Annotated[List[Dict[str, Any]], merge_sections]
    custom_tiers: Dict[str, Any]

    # Human choices, one per section: transport, accommodation, food, activities.
    # Merged rather than replaced so each selection node only writes its own key.
    selections: Annotated[Dict[str, Any], merge_selections]

    # Generated options awaiting a choice, keyed by section. Checkpointed so
    # that resuming after an interrupt does NOT regenerate them -- see the
    # two-node split in graph.py.
    option_cache: Annotated[Dict[str, Any], merge_selections]

    # --- thread-scoped short-term memory ---
    messages: Annotated[List[Dict[str, Any]], append_messages]

    # --- long-term memory (read-only inside the graph) ---
    # Loaded from traveler_profiles at /start and carried through the run so
    # every node can personalise without hitting the database again.
    profile: Dict[str, Any]
    user_id: str


def new_state(**overrides: Any) -> Dict[str, Any]:
    """A fully-populated initial state so no node ever hits a missing key."""
    base: Dict[str, Any] = {
        "place": "",
        "terrain": "",
        "region": "",
        "num_people": 1,
        "days": 3,
        "time_of_year": "",
        "origin": "",
        "origin_analysis": {},
        "routing_target": "",
        "current_step": "",
        "trip_possible": "",
        "reason": "",
        "budget_choice": "",
        "destination_iata": "",
        "origin_iata": "",
        "sections": [],
        "custom_tiers": {},
        "selections": {},
        "option_cache": {},
        "messages": [],
        "profile": {},
        "user_id": "",
    }
    base.update(overrides)
    return base
