"""Handover (plan E3): a fresh worker takes over the outgoing worker's work item, with a recap.

When the coordinator retries a step with a new worker (a repair pass, the failure ladder, possibly on a
different model slot), the new worker must continue the same work item, not open a second one and
leave the first orphaned in ``open``. ``handover``:

1. builds a recap in the restore-map format (E1) from what the outgoing worker produced: its own
   restore map if it wrote one, otherwise its return block, otherwise its error;
2. releases the item if the outgoing worker still holds it;
3. logs the handover on the item (``handover:<from>-><to>``, the recap as the transition note);
4. points the incoming worker at the item, so its claim re-claims it and its orientation preamble (B7)
   shows the recap. Member lessons arrive in its guidance layers as usual (B11/D2).

Never raises: a handover that cannot be recorded is logged, and the retry still runs.
"""
from __future__ import annotations

import logging

logger = logging.getLogger("agents.coordination.handover")


def recap_from(worker) -> str:
    """The outgoing worker's state in restore-map form."""
    from dev_harness.compaction import SECTIONS, parse_restore_map
    from prompts.role_contracts import parse_return_block
    text = getattr(worker, "result", None) or ""
    fields = parse_restore_map(text)
    if fields:
        return "\n".join(f"## {title}\n{fields[key]}" for key, title in SECTIONS)
    block = parse_return_block(text) or {}
    error = (getattr(worker, "error", None) or "").strip()
    rows = {
        "goal": getattr(worker, "task", "") or "see the work item",
        "work_items": getattr(worker, "work_item_id", None) or "this item",
        "decisions": block.get("CHANGED") or "none recorded",
        "open_questions": block.get("UNCERTAINTY") or (f"Why the last attempt failed: {error[:400]}" if error else "none"),
        "files_read": block.get("EVIDENCE") or "unknown",
        "files_referenced": block.get("NOT CHECKED") or "unknown",
        "next_step": block.get("NEXT") or "Check the current state, then continue the work item from where it stopped.",
    }
    return "\n".join(f"## {title}\n{rows[key]}" for key, title in SECTIONS)


def handover(session, from_worker_id: str, to_worker_id: str) -> str | None:
    """Move the outgoing worker's item to the incoming worker. Returns the item id, or None."""
    try:
        old = session.workers.get(from_worker_id)
        new = session.workers.get(to_worker_id)
        item_id = getattr(old, "work_item_id", None)
        if not (old and new and item_id) or from_worker_id == to_worker_id:
            return None
        from work_items import store
        from work_items.models import CLAIMED, TERMINAL
        owner = str(session.owner_id) if getattr(session, "owner_id", None) is not None else "anonymous"
        item = store.get_item(item_id, owner)
        if not item or item["state"] in TERMINAL:
            return None  # finished work is never redone; the new worker gets its own item
        if item["state"] == CLAIMED and item["claimed_by"] == from_worker_id:
            store.release(item_id, from_worker_id)
        store.record_handover(item_id, from_worker_id, to_worker_id, recap_from(old))
        new.work_item_id = item_id
        return item_id
    except Exception as exc:
        logger.error("[Handover] %s -> %s failed: %s", from_worker_id, to_worker_id, exc)
        return None
