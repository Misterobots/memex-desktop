"""Work-item store (docs/specs/WORK_ITEMS.md sections 3-5, 7, 9).

Tables live in harness.sqlite via the psycopg2-shaped shim. Unlike the fire-and-forget run stores, writes RAISE
WorkItemError: losing a transition silently would defeat the point. Every state change inserts its
work_item_transitions row in the same transaction; the matching ``work_item`` event is appended to
swarm_run_event_store right after commit (a separate connection cannot join the open transaction). The transitions
table is the source of truth; the event is the replay/board projection.
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import contextmanager
from typing import Any

from memex_db import pg as psycopg2

import swarm_run_event_store
from work_items.models import (
    BLOCKED, CLAIMED, CLOSE_STATES, DONE, HANDED_OFF, NON_TERMINAL, OPEN, ORIGINS, REASON_PREFIX,
    RESULT_FIELDS, TERMINAL, TRANSITIONS, WorkItemError, actor_kind,
)

logger = logging.getLogger("agents.work_items.store")

_COLUMNS = ("item_id, coordination_id, owner_id, parent_id, title, body, destination, state, claimed_by, "
            "blocked_on, wake_after, closure_reason, result_block, origin, created_at, updated_at")
_TERMINAL_SQL = "('done','handed_off','denied','canceled','superseded','escalated')"


@contextmanager
def _db():
    conn = psycopg2.connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _now() -> int:
    return int(time.time())


def init_table() -> None:
    try:
        with _db() as conn:
            cur = conn.cursor()
            cur.execute("""
                CREATE TABLE IF NOT EXISTS work_items (
                    item_id TEXT PRIMARY KEY, coordination_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                    parent_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, destination TEXT NOT NULL,
                    state TEXT NOT NULL DEFAULT 'open', claimed_by TEXT, blocked_on TEXT, wake_after BIGINT,
                    closure_reason TEXT, result_block JSONB, origin TEXT NOT NULL DEFAULT 'decomposer',
                    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)""")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_work_items_run ON work_items (coordination_id, state)")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_work_items_owner ON work_items (owner_id, updated_at DESC)")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS work_item_transitions (
                    item_id TEXT NOT NULL, seq INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL,
                    actor TEXT NOT NULL, reason TEXT NOT NULL, note TEXT, at BIGINT NOT NULL,
                    PRIMARY KEY (item_id, seq))""")
    except Exception as exc:
        raise WorkItemError(f"work_items init failed: {exc}") from exc


# -- internals ---------------------------------------------------------------------------------------------------

def _row(cur, row, names=None) -> dict[str, Any]:
    names = names or [d[0] for d in cur.description]
    out = dict(zip(names, row))
    rb = out.get("result_block")
    if isinstance(rb, str):
        try:
            out["result_block"] = json.loads(rb)
        except ValueError:
            pass
    return out


def _fetch(cur, item_id: str) -> dict[str, Any]:
    cur.execute(f"SELECT {_COLUMNS} FROM work_items WHERE item_id=%s", (item_id,))
    r = cur.fetchone()
    if r is None:
        raise WorkItemError(f"unknown work item {item_id!r}")
    return _row(cur, r)


def _record(cur, item_id: str, frm: str | None, to: str, actor: str, reason: str, note: str | None, now: int) -> int:
    cur.execute("SELECT COALESCE(MAX(seq), -1) + 1 FROM work_item_transitions WHERE item_id=%s", (item_id,))
    seq = int(cur.fetchone()[0])
    cur.execute("INSERT INTO work_item_transitions (item_id, seq, from_state, to_state, actor, reason, note, at) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)", (item_id, seq, frm, to, actor, reason, note, now))
    return seq


def _emit(events: list[dict]) -> None:
    """Append work_item events after commit, then refresh the run's Markdown copies (section 8).

    Best effort: the transitions table is the durable record.
    """
    _append_events(events)
    try:
        from work_items import projection
        for run, owner in dict.fromkeys((ev["coordination_id"], ev["owner_id"]) for ev in events):
            projection.on_transition(run, owner)
    except Exception as exc:
        logger.warning("[WorkItems] projection hook failed: %s", exc)


def _append_events(events: list[dict]) -> None:
    for ev in events:
        try:
            swarm_run_event_store.init_table()
            with _db() as conn:
                cur = conn.cursor()
                cur.execute("SELECT COALESCE(MAX(seq), -1) + 1 FROM swarm_run_events WHERE coordination_id=%s",
                            (ev["coordination_id"],))
                seq = int(cur.fetchone()[0])
            swarm_run_event_store.append_event(ev["coordination_id"], ev["owner_id"], seq, "work_item", ev["payload"])
        except Exception as exc:  # never let the projection break a committed transition
            logger.warning("[WorkItems] event append failed: %s", exc)


def _event(item: dict, frm: str | None, to: str, actor: str, reason: str, seq: int) -> dict:
    return {"coordination_id": item["coordination_id"], "owner_id": item["owner_id"],
            "payload": {"item_id": item["item_id"], "from": frm, "to": to, "actor": actor, "reason": reason,
                        "transition_seq": seq, "destination": item.get("destination"), "title": item.get("title")}}


def _check(frm: str, to: str, actor: str) -> str:
    kind = actor_kind(actor)
    if frm in TERMINAL:
        raise WorkItemError(f"item is terminal ({frm}); work continues in a new item")
    allowed = TRANSITIONS.get((frm, to))
    if allowed is None:
        raise WorkItemError(f"illegal transition {frm} -> {to}")
    if kind not in allowed:
        raise WorkItemError(f"{kind} may not move {frm} -> {to}")
    return kind


def _validate_result_block(rb: Any) -> dict:
    if not isinstance(rb, dict) or not all(isinstance(rb.get(f), str) and rb[f].strip() for f in RESULT_FIELDS):
        raise WorkItemError("done requires a structured result_block with " + ", ".join(RESULT_FIELDS))
    return {f: rb[f] for f in RESULT_FIELDS}


def _transition(cur, item: dict, to: str, actor: str, reason: str, *, events: list[dict],
                note: str | None = None, sets: dict | None = None) -> None:
    now = _now()
    cols = {"state": to, "updated_at": now, **(sets or {})}
    assigns = ", ".join(f"{k}=%s" for k in cols)
    cur.execute(f"UPDATE work_items SET {assigns} WHERE item_id=%s AND state=%s",
                (*cols.values(), item["item_id"], item["state"]))
    if cur.rowcount != 1:
        raise WorkItemError(f"item {item['item_id']} changed state concurrently")
    seq = _record(cur, item["item_id"], item["state"], to, actor, reason, note, now)
    events.append(_event(item, item["state"], to, actor, reason, seq))


def _insert(cur, coordination_id, owner_id, *, title, body, destination, parent_id, origin, actor, events) -> str:
    if not (coordination_id and owner_id and title and destination):
        raise WorkItemError("coordination_id, owner_id, title and destination are required")
    if origin not in ORIGINS:
        raise WorkItemError(f"unknown origin {origin!r}")
    item_id, now = uuid.uuid4().hex, _now()
    cur.execute(f"INSERT INTO work_items ({_COLUMNS}) VALUES (%s,%s,%s,%s,%s,%s,%s,'open',NULL,NULL,NULL,NULL,NULL,%s,%s,%s)",
                (item_id, coordination_id, owner_id, parent_id, title, body or "", destination, origin, now, now))
    seq = _record(cur, item_id, None, OPEN, actor, f"created ({origin})", None, now)
    events.append(_event({"item_id": item_id, "coordination_id": coordination_id, "owner_id": owner_id,
                          "destination": destination, "title": title}, None, OPEN, actor, "created", seq))
    return item_id


def _run(fn):
    events: list[dict] = []
    try:
        with _db() as conn:
            result = fn(conn.cursor(), events)
    except WorkItemError:
        raise
    except Exception as exc:
        raise WorkItemError(f"work item write failed: {exc}") from exc
    _emit(events)
    return result


# -- public API (section 9) --------------------------------------------------------------------------------------

def create(coordination_id: str, owner_id: str, *, title: str, body: str, destination: str,
           parent_id: str | None = None, origin: str = "decomposer", actor: str = "coordinator") -> str:
    if actor_kind(actor) == "worker":
        raise WorkItemError("only coordinator, user or runtime create items")
    return _run(lambda cur, ev: _insert(cur, coordination_id, owner_id, title=title, body=body,
                                        destination=destination, parent_id=parent_id, origin=origin,
                                        actor=actor, events=ev))


def claim(item_id: str, worker_id: str) -> bool:
    """Atomic claim (section 5). True when this caller won; False when the item was no longer open."""
    _check(OPEN, CLAIMED, worker_id)

    def go(cur, ev):
        now = _now()
        cur.execute("UPDATE work_items SET state='claimed', claimed_by=%s, updated_at=%s "
                    "WHERE item_id=%s AND state='open'", (worker_id, now, item_id))
        if cur.rowcount != 1:
            _fetch(cur, item_id)  # raises for an unknown id
            return False
        item = _fetch(cur, item_id)
        seq = _record(cur, item_id, OPEN, CLAIMED, worker_id, "claimed", None, now)
        ev.append(_event(item, OPEN, CLAIMED, worker_id, "claimed", seq))
        return True
    return _run(go)


def release(item_id: str, worker_id: str, *, lost: bool = False) -> None:
    actor = "runtime" if lost else worker_id

    def go(cur, ev):
        item = _fetch(cur, item_id)
        _check(item["state"], OPEN, actor)
        if not lost and item["claimed_by"] != worker_id:
            raise WorkItemError("only the claiming worker may release")
        _transition(cur, item, OPEN, actor, "owner_lost" if lost else "released",
                    sets={"claimed_by": None}, events=ev)
    _run(go)


def block(item_id: str, worker_id: str, *, on_item: str | None = None, user_decision: str | None = None,
          wake_after: int | None = None) -> None:
    if bool(on_item) == bool(user_decision):
        raise WorkItemError("block needs exactly one of on_item or user_decision")
    blocked_on = on_item or f"user:{user_decision}"

    def go(cur, ev):
        item = _fetch(cur, item_id)
        _check(item["state"], BLOCKED, worker_id)
        if item["claimed_by"] != worker_id:
            raise WorkItemError("only the claiming worker may block")
        if on_item:
            _fetch(cur, on_item)
        _transition(cur, item, BLOCKED, worker_id, f"blocked_on:{blocked_on}",
                    sets={"blocked_on": blocked_on, "wake_after": wake_after}, events=ev)
    _run(go)


def unblock(item_id: str, actor: str, reason: str = "unblocked") -> None:
    def go(cur, ev):
        item = _fetch(cur, item_id)
        _check(item["state"], OPEN, actor)
        _transition(cur, item, OPEN, actor, reason,
                    sets={"blocked_on": None, "wake_after": None, "claimed_by": None}, events=ev)
    _run(go)


def handoff(item_id: str, worker_id: str, *, title: str, body: str, destination: str, note: str | None = None) -> str:
    """Close the source ``handed_off`` and create the successor ``open`` in one transaction."""
    def go(cur, ev):
        item = _fetch(cur, item_id)
        _check(item["state"], HANDED_OFF, worker_id)
        if item["claimed_by"] != worker_id:
            raise WorkItemError("only the claiming worker may hand off")
        new_id = _insert(cur, item["coordination_id"], item["owner_id"], title=title, body=body,
                         destination=destination, parent_id=item_id, origin="handoff", actor=worker_id, events=ev)
        _transition(cur, item, HANDED_OFF, worker_id, f"handed_off_to:{new_id}", note=note,
                    sets={"closure_reason": f"handed_off_to:{new_id}"}, events=ev)
        return new_id
    return _run(go)


def close(item_id: str, actor: str, state: str, reason: str, *, result_block: dict | None = None) -> None:
    if state not in CLOSE_STATES:
        raise WorkItemError(f"close state must be one of {sorted(CLOSE_STATES)}")
    if not (reason or "").strip():
        raise WorkItemError("a closure reason is required")
    prefix = REASON_PREFIX[state]
    if not reason.startswith(prefix) or (prefix.endswith(":") and not reason[len(prefix):].strip()):
        raise WorkItemError(f"{state} reason must be {prefix!r}" + ("<detail>" if prefix.endswith(":") else ""))
    if state != DONE and result_block is not None:
        raise WorkItemError("result_block is only for done")
    rb = _validate_result_block(result_block) if state == DONE else None

    def go(cur, ev):
        item = _fetch(cur, item_id)
        _check(item["state"], state, actor)
        if state == DONE and item["claimed_by"] != actor:
            raise WorkItemError("only the claiming worker may complete")
        sets = {"closure_reason": reason}
        if rb is not None:
            sets["result_block"] = json.dumps(rb)
        _transition(cur, item, state, actor, reason, sets=sets, events=ev)
    _run(go)
    sweep_unblock()


def record_handover(item_id: str, from_worker: str, to_worker: str, recap: str) -> None:
    """Plan E3: log a handover on a non-terminal item. No state change: a history row with the recap as note.

    The outgoing worker has already released the item (or lost it); the incoming worker claims it next.
    """
    if not (from_worker and to_worker and (recap or "").strip()):
        raise WorkItemError("a handover needs both workers and a recap")
    actor_kind(from_worker)
    actor_kind(to_worker)

    def go(cur, ev):
        item = _fetch(cur, item_id)
        if item["state"] in TERMINAL:
            raise WorkItemError(f"item is terminal ({item['state']}); work continues in a new item")
        now = _now()
        reason = f"handover:{from_worker}->{to_worker}"
        seq = _record(cur, item_id, item["state"], item["state"], "coordinator", reason, recap[:4000], now)
        cur.execute("UPDATE work_items SET updated_at=%s WHERE item_id=%s", (now, item_id))
        ev.append(_event(item, item["state"], item["state"], "coordinator", reason, seq))
    _run(go)


def promote_todo(coordination_id: str, owner_id: str, todo: dict, destination: str,
                 actor: str = "coordinator") -> str:
    todo = todo or {}
    title = str(todo.get("content") or todo.get("title") or "").strip()
    if not title:
        raise WorkItemError("todo needs content")
    return create(coordination_id, owner_id, title=title[:200], body=str(todo.get("body") or title),
                  destination=destination, origin="promoted_todo", actor=actor)


def list_items(coordination_id: str, owner_id: str, states: list[str] | None = None) -> list[dict]:
    if not coordination_id or not owner_id:
        return []
    sql = f"SELECT {_COLUMNS} FROM work_items WHERE coordination_id=%s AND owner_id=%s"
    params: list[Any] = [coordination_id, owner_id]
    if states:
        sql += " AND state IN (" + ",".join(["%s"] * len(states)) + ")"
        params += list(states)
    sql += " ORDER BY created_at, item_id"
    try:
        with _db() as conn:
            cur = conn.cursor()
            cur.execute(sql, params)
            return [_row(cur, r) for r in cur.fetchall()]
    except Exception as exc:
        raise WorkItemError(f"list failed: {exc}") from exc


def get_item(item_id: str, owner_id: str) -> dict | None:
    try:
        with _db() as conn:
            cur = conn.cursor()
            cur.execute(f"SELECT {_COLUMNS} FROM work_items WHERE item_id=%s AND owner_id=%s", (item_id, owner_id))
            r = cur.fetchone()
            return _row(cur, r) if r else None
    except Exception as exc:
        raise WorkItemError(f"get failed: {exc}") from exc


def transitions(item_id: str, owner_id: str) -> list[dict]:
    try:
        with _db() as conn:
            cur = conn.cursor()
            cur.execute("SELECT t.item_id, t.seq, t.from_state, t.to_state, t.actor, t.reason, t.note, t.at "
                        "FROM work_item_transitions t JOIN work_items w ON w.item_id=t.item_id "
                        "WHERE t.item_id=%s AND w.owner_id=%s ORDER BY t.seq", (item_id, owner_id))
            return [_row(cur, r) for r in cur.fetchall()]
    except Exception as exc:
        raise WorkItemError(f"transitions failed: {exc}") from exc


def open_item_count(coordination_id: str, owner_id: str) -> int:
    return len([i for i in list_items(coordination_id, owner_id) if i["state"] in NON_TERMINAL])


def sweep_unblock(now: int | None = None) -> int:
    """Re-open blocked items whose blocker closed or whose timer passed. Returns how many."""
    now = _now() if now is None else now

    def go(cur, ev):
        cur.execute(
            "SELECT item_id FROM work_items w WHERE state='blocked' AND ("
            "(blocked_on IS NOT NULL AND substr(blocked_on, 1, 5) <> 'user:' AND EXISTS ("
            f"SELECT 1 FROM work_items b WHERE b.item_id=w.blocked_on AND b.state IN {_TERMINAL_SQL})) "
            "OR (wake_after IS NOT NULL AND wake_after <= %s))", (now,))
        ids = [r[0] for r in cur.fetchall()]
        for iid in ids:
            _transition(cur, _fetch(cur, iid), OPEN, "runtime", "unblocked",
                        sets={"blocked_on": None, "wake_after": None, "claimed_by": None}, events=ev)
        return len(ids)
    return _run(go)


def recover_on_startup() -> dict[str, int]:
    """Section 7 steps 1-2: every claimed item's worker is dead after a restart, so reopen it, then sweep."""
    def go(cur, ev):
        cur.execute("SELECT item_id FROM work_items WHERE state='claimed'")
        ids = [r[0] for r in cur.fetchall()]
        for iid in ids:
            _transition(cur, _fetch(cur, iid), OPEN, "runtime", "owner_lost", sets={"claimed_by": None}, events=ev)
        return len(ids)
    released = _run(go)
    return {"released": released, "unblocked": sweep_unblock()}
