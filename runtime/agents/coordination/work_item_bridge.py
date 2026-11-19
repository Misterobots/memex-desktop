"""Executor <-> work-item store (plan C2, docs/specs/WORK_ITEMS.md sections 5, 7).

Every coordinated worker dispatch runs against a work item: the decomposed subtask becomes an
``open`` item whose destination is the worker's role, the worker claims it, and the worker's
return block decides how it closes:

- a full return block            -> ``done`` with the block attached (B2 feeds closure)
- ``NEXT: BLOCKED: <decision>``  -> ``blocked`` on that user decision
- ``NEXT: HANDOFF <role>: <ask>`` -> ``handed_off``, with a successor item open for <role>
- a failed / empty result        -> released back to ``open`` so a retry or a resume re-claims it
- text without a return block    -> ``escalated`` (the coordinator must look; it is not "done")

After a restart the store reopens claimed items with ``owner_lost``; the restored worker keeps
its ``work_item_id`` in the checkpoint, so resuming re-claims that same item instead of
creating a new one. Finished items are never redone.

Store writes raise ``WorkItemError``. Here they are logged at ERROR and the run continues:
a tracking failure must be loud, but it must not kill the user's work mid-flight.
"""
from __future__ import annotations

import logging
import re

logger = logging.getLogger("agents.coordination.work_item_bridge")

_HANDOFF = re.compile(r"^\s*HAND\s*-?\s*OFF\b(?:\s+to)?\s+([A-Za-z_][\w-]*)\s*:\s*(.+)$", re.I | re.S)


def _store():
    from work_items import store
    return store


def _ids(session) -> tuple[str | None, str | None]:
    owner = getattr(session, "owner_id", None)
    return getattr(session, "coordination_id", None), (str(owner) if owner is not None else "anonymous")


def parse_handoff(block: dict | None) -> tuple[str, str] | None:
    """``(destination, ask)`` when the return block's NEXT field hands the work on."""
    if not block:
        return None
    m = _HANDOFF.match(block.get("NEXT", "") or "")
    return (m.group(1).lower(), m.group(2).strip()) if m else None


def claim_for_worker(session, worker_id: str) -> str | None:
    """Ensure ``worker_id`` holds a claimed item; returns its id (None when tracking failed)."""
    from work_items.models import CLAIMED, OPEN, WorkItemError
    try:
        worker = session.workers[worker_id]
        run, owner = _ids(session)
        if not run:
            return None  # not a coordinated run: nothing to track
        st = _store()
        st.init_table()
        item_id = getattr(worker, "work_item_id", None)
        item = st.get_item(item_id, owner) if item_id else None
        if item and item["state"] == CLAIMED and item["claimed_by"] == worker_id:
            return item_id
        if item and item["state"] == OPEN and st.claim(item_id, worker_id):
            return item_id  # re-claim (retry, or resume after owner_lost)
        parent = item_id if item else None  # terminal or lost: work continues in a new item
        new_id = st.create(run, owner, title=(worker.task or worker.role)[:200], body=worker.task or "",
                           destination=worker.role.lower(), parent_id=parent, origin="decomposer")
        if not st.claim(new_id, worker_id):
            raise WorkItemError(f"fresh item {new_id} could not be claimed")
        worker.work_item_id = new_id
        return new_id
    except Exception as exc:
        logger.error("[WorkItems] claim for %s failed: %s", worker_id, exc)
        return None


def close_for_worker(session, worker_id: str, result: str) -> str | None:
    """Close or release the worker's item from its result. Returns the new state, or None."""
    from coordination.failure_ladder import is_failed_result
    from prompts.role_contracts import is_blocked, parse_return_block
    from work_items.models import CLAIMED, DONE, ESCALATED
    worker = session.workers.get(worker_id) if hasattr(session, "workers") else None
    item_id = getattr(worker, "work_item_id", None)
    if not item_id:
        return None
    _, owner = _ids(session)
    try:
        st = _store()
        item = st.get_item(item_id, owner)
        if not item or item["state"] != CLAIMED or item["claimed_by"] != worker_id:
            return item["state"] if item else None
        cancelled = getattr(session, "is_cancelled", lambda: False)()
        if cancelled or worker.cancel_flag.is_set() or is_failed_result(result):
            st.release(item_id, worker_id)
            return "open"
        block = parse_return_block(result or "")
        decision = is_blocked(block)
        if decision:
            st.block(item_id, worker_id, user_decision=decision[:500])
            return "blocked"
        handoff = parse_handoff(block)
        if handoff:
            dest, ask = handoff
            st.handoff(item_id, worker_id, title=ask[:200], body=ask, destination=dest,
                       note=(block or {}).get("CHANGED"))
            return "handed_off"
        if block is None:
            st.close(item_id, worker_id, ESCALATED, "escalated: worker returned no structured return block")
            return ESCALATED
        st.close(item_id, worker_id, DONE, "completed", result_block=block)
        return DONE
    except Exception as exc:
        logger.error("[WorkItems] close for %s (item %s) failed: %s", worker_id, item_id, exc)
        return None
