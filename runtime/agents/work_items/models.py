"""States, transition table and errors for work items (docs/specs/WORK_ITEMS.md section 4)."""
from __future__ import annotations

OPEN, CLAIMED, BLOCKED, HANDED_OFF = "open", "claimed", "blocked", "handed_off"
DONE, DENIED, CANCELED, SUPERSEDED, ESCALATED = "done", "denied", "canceled", "superseded", "escalated"

STATES = (OPEN, CLAIMED, BLOCKED, HANDED_OFF, DONE, DENIED, CANCELED, SUPERSEDED, ESCALATED)
TERMINAL = frozenset({DONE, HANDED_OFF, DENIED, CANCELED, SUPERSEDED, ESCALATED})
NON_TERMINAL = frozenset({OPEN, CLAIMED, BLOCKED})
CLOSE_STATES = frozenset({DONE, DENIED, CANCELED, SUPERSEDED, ESCALATED})

ORIGINS = ("decomposer", "promoted_todo", "handoff", "gauntlet_migration", "workflow")

# (from, to) -> actor kinds allowed. Kinds: worker, coordinator, user, runtime.
TRANSITIONS: dict[tuple[str, str], frozenset[str]] = {
    (OPEN, CLAIMED): frozenset({"worker"}),
    (CLAIMED, OPEN): frozenset({"worker", "runtime"}),
    (CLAIMED, BLOCKED): frozenset({"worker"}),
    (BLOCKED, OPEN): frozenset({"runtime", "user"}),
    (CLAIMED, HANDED_OFF): frozenset({"worker"}),
    (CLAIMED, DONE): frozenset({"worker"}),
    (CLAIMED, DENIED): frozenset({"coordinator", "user"}),
    (OPEN, DENIED): frozenset({"coordinator", "user"}),
    (BLOCKED, DENIED): frozenset({"coordinator", "user"}),
    (OPEN, CANCELED): frozenset({"coordinator", "user"}),
    (BLOCKED, CANCELED): frozenset({"coordinator", "user"}),
    (OPEN, SUPERSEDED): frozenset({"coordinator"}),
    (CLAIMED, SUPERSEDED): frozenset({"coordinator"}),
    (BLOCKED, SUPERSEDED): frozenset({"coordinator"}),
    (CLAIMED, ESCALATED): frozenset({"worker", "coordinator"}),
    (BLOCKED, ESCALATED): frozenset({"worker", "coordinator"}),
}

# Required closure-reason prefix per close state. A trailing ":" means a non-empty detail must follow.
REASON_PREFIX = {
    DONE: "completed",
    DENIED: "denied:",
    CANCELED: "canceled:",
    SUPERSEDED: "superseded_by:",
    ESCALATED: "escalated:",
}

RESULT_FIELDS = ("CHANGED", "EVIDENCE", "NOT CHECKED", "UNCERTAINTY", "NEXT")


class WorkItemError(Exception):
    """An illegal transition, missing field, unknown item, or failed write."""


def actor_kind(actor: str) -> str:
    """Classify an actor id. Experts never own work (plan G1)."""
    a = (actor or "").strip()
    if not a:
        raise WorkItemError("actor is required")
    low = a.lower()
    if low.startswith("expert"):
        raise WorkItemError(f"expert actors cannot change work items: {a!r}")
    if low in ("coordinator", "user", "runtime"):
        return low
    return "worker"
