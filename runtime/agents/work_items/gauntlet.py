"""Gauntlet handoff packets -> work items (plan C3, docs/specs/WORK_ITEMS.md section 6).

The desktop keeps owning each packet's immutable goal, quality bar and effort policy
(``electron/gauntlet-handoff-store.ts``). The packet's *progress* lives here: every packet maps to one
current work item, and every status change the desktop makes is applied to that item as transitions.

Status map: ready -> open, accepted -> claimed, needs_input/blocked -> blocked, completed -> done,
cancelled -> canceled.

Migration (``import_handoffs``) runs once per desktop: packets that are not terminal become items
with ``origin='gauntlet_migration'``; terminal ones are skipped. A packet already linked is left
alone, so running it twice changes nothing.

A terminal item never changes again. When a packet comes back from a terminal status (a cancelled
Gauntlet the user continues), a new item is created with the old one as parent and becomes the
packet's current item.
"""
from __future__ import annotations

from typing import Any

from work_items import store
from work_items.models import BLOCKED, CANCELED, CLAIMED, DONE, OPEN, TERMINAL, WorkItemError

SOURCE = "gauntlet"
WORKER = "gauntlet-coordinator"  # the desktop coordinator that accepts a packet; a worker-kind actor

STATUS_TO_STATE = {
    "ready": OPEN, "accepted": CLAIMED, "needs_input": BLOCKED, "blocked": BLOCKED,
    "completed": DONE, "cancelled": CANCELED,
}
_TERMINAL_STATUSES = frozenset({"completed", "cancelled"})


def init_table() -> None:
    store.init_table()
    try:
        with store._db() as conn:
            conn.cursor().execute("""
                CREATE TABLE IF NOT EXISTS work_item_sources (
                    source TEXT NOT NULL, source_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                    item_id TEXT NOT NULL, updated_at BIGINT NOT NULL,
                    PRIMARY KEY (source, source_id, owner_id))""")
    except Exception as exc:
        raise WorkItemError(f"work_item_sources init failed: {exc}") from exc


def linked_item(owner_id: str, handoff_id: str) -> str | None:
    with store._db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT item_id FROM work_item_sources WHERE source=%s AND source_id=%s AND owner_id=%s",
                    (SOURCE, handoff_id, owner_id))
        row = cur.fetchone()
        return row[0] if row else None


def _link(owner_id: str, handoff_id: str, item_id: str) -> None:
    with store._db() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM work_item_sources WHERE source=%s AND source_id=%s AND owner_id=%s",
                    (SOURCE, handoff_id, owner_id))
        cur.execute("INSERT INTO work_item_sources (source, source_id, owner_id, item_id, updated_at) "
                    "VALUES (%s,%s,%s,%s,%s)", (SOURCE, handoff_id, owner_id, item_id, store._now()))


def _text(value: Any, limit: int = 4000) -> str:
    return str(value or "").strip()[:limit]


def _validate(packet: dict) -> dict:
    if not isinstance(packet, dict):
        raise WorkItemError("packet must be an object")
    pid, status, goal = _text(packet.get("id"), 200), _text(packet.get("status"), 40), _text(packet.get("goal"))
    if not pid or not goal:
        raise WorkItemError("packet needs id and goal")
    if status not in STATUS_TO_STATE:
        raise WorkItemError(f"unknown Gauntlet status {status!r}")
    return packet


def _result_block(packet: dict) -> dict:
    """A completed packet's own record, in the return-block shape ``done`` requires."""
    join = lambda key: "; ".join(_text(x, 500) for x in (packet.get(key) or []) if _text(x)) or ""
    return {
        "CHANGED": join("completed") or f"Recorded in Gauntlet handoff {packet['id']}",
        "EVIDENCE": f"Gauntlet handoff {packet['id']} reached completed in phase {_text(packet.get('phase'), 40) or 'unknown'}",
        "NOT CHECKED": join("pending") or "none",
        "UNCERTAINTY": join("deficits") or "none",
        "NEXT": _text(packet.get("nextAction"), 500) or "none",
    }


def _create(owner_id: str, packet: dict, origin: str, parent_id: str | None) -> str:
    bar = _text(packet.get("qualityBar"))
    body = _text(packet.get("goal")) + (f"\n\nQuality bar:\n{bar}" if bar else "")
    item_id = store.create(_text(packet.get("runId"), 200) or f"gauntlet-{packet['id']}", owner_id,
                           title=_text(packet.get("goal"), 200), body=body,
                           destination=_text(packet.get("role"), 40) or "coordinator",
                           parent_id=parent_id, origin=origin, actor="coordinator")
    _link(owner_id, packet["id"], item_id)
    return item_id


def _drive(item_id: str, owner_id: str, target: str, packet: dict) -> None:
    """Move the item from its current state to ``target`` through legal transitions only."""
    state = store.get_item(item_id, owner_id)["state"]
    if state == target:
        return
    if target == CANCELED:
        if state == CLAIMED:
            store.release(item_id, WORKER)
        store.close(item_id, "user", CANCELED, "canceled: Gauntlet handoff cancelled")
        return
    if state == BLOCKED:
        store.unblock(item_id, "user", "unblocked: Gauntlet handoff resumed")
        state = OPEN
    if target == OPEN:
        if state == CLAIMED:
            store.release(item_id, WORKER)
        return
    if state == OPEN and not store.claim(item_id, WORKER):
        raise WorkItemError(f"item {item_id} changed state concurrently")
    if target == BLOCKED:
        store.block(item_id, WORKER, user_decision=_text(packet.get("nextAction"), 500) or "Gauntlet needs input")
    elif target == DONE:
        store.close(item_id, WORKER, DONE, "completed", result_block=_result_block(packet))


def sync_handoff(owner_id: str, packet: dict, *, origin: str = "handoff") -> str:
    """Apply a packet's current status to its work item, creating one if needed. Returns the item id."""
    if not owner_id:
        raise WorkItemError("owner is required")
    packet = _validate(packet)
    init_table()
    target = STATUS_TO_STATE[packet["status"]]
    item_id = linked_item(owner_id, packet["id"])
    item = store.get_item(item_id, owner_id) if item_id else None
    if item is None or (item["state"] in TERMINAL and item["state"] != target):
        item_id = _create(owner_id, packet, origin, item["item_id"] if item else None)
    _drive(item_id, owner_id, target, packet)
    return item_id


def import_handoffs(owner_id: str, packets: list) -> dict:
    """One-time migration of the desktop's JSONL packets. Idempotent."""
    if not owner_id:
        raise WorkItemError("owner is required")
    init_table()
    out: dict[str, Any] = {"migrated": {}, "already": {}, "skipped": [], "failed": {}}
    for raw in packets or []:
        pid = _text(raw.get("id"), 200) if isinstance(raw, dict) else ""
        try:
            packet = _validate(raw)
            existing = linked_item(owner_id, pid)
            if existing:
                out["already"][pid] = existing
            elif packet["status"] in _TERMINAL_STATUSES:
                out["skipped"].append(pid)
            else:
                out["migrated"][pid] = sync_handoff(owner_id, packet, origin="gauntlet_migration")
        except WorkItemError as exc:
            out["failed"][pid or "?"] = str(exc)
    return out
