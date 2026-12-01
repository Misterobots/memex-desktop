"""Orientation and re-entry preamble (plan B7).

Every coordinated worker starts with a short orientation: its work item, the run's goal, what earlier
attempts at this item did and how they ended, and the rule to check the current state before acting.
Member lessons arrive in the guidance layers right after (B11/D2), so the preamble points at them
instead of repeating them.

Earlier attempts come from the work-item store: the item's own transitions (a release after a failed
attempt, owner_lost after a restart) and its ancestors (a finished or escalated item that this one
continues), with their closure reasons and result blocks.
"""
from __future__ import annotations

import logging

logger = logging.getLogger("agents.coordination.orientation")

MAX_ATTEMPTS = 6
_QUIET = {"created (decomposer)", "created", "claimed"}

RULE = ("Before you act, check the current state: read the files and results that earlier attempts left. "
        "Never redo work that is already finished; continue from where it stopped, and say in your report "
        "what you found already done.")


def _attempt_lines(chain: list[dict]) -> list[str]:
    """One line per meaningful event, oldest first, across the item and its ancestors."""
    lines: list[str] = []
    for item in chain:
        for t in item.get("transitions", []):
            if t.get("reason") in _QUIET or t.get("to_state") == "claimed":
                continue
            if str(t.get("reason", "")).startswith("handover:"):
                frm, _, to = t["reason"][len("handover:"):].partition("->")
                recap = "\n".join("    " + l for l in str(t.get("note") or "").splitlines())
                lines.append(f"- Handed over from {frm} to {to}. Recap from {frm}:\n{recap}")
                continue
            lines.append(f"- {item['title'][:80]}: {t.get('from_state') or 'new'} → {t['to_state']} "
                         f"by {t['actor']} ({t['reason']})")
        rb = item.get("result_block") or {}
        if rb:
            lines.append(f"  · reported CHANGED: {str(rb.get('CHANGED', ''))[:200]} | NOT CHECKED: "
                         f"{str(rb.get('NOT CHECKED', ''))[:160]} | NEXT: {str(rb.get('NEXT', ''))[:160]}")
    return lines[-MAX_ATTEMPTS * 2:]


def build_preamble(item: dict | None, chain: list[dict], goal: str) -> str:
    """The preamble text. ``chain`` is the item's ancestors then the item, each with ``transitions``."""
    if not item:
        return ""
    parts = ["## Orientation",
             f"Run goal: {goal.strip()[:600]}" if goal.strip() else "",
             f"Your work item: {item['title']} (item {item['item_id']}, owner {item['destination']})"]
    attempts = _attempt_lines(chain)
    if attempts:
        parts.append("Earlier attempts at this work (oldest first):\n" + "\n".join(attempts))
    else:
        parts.append("This is the first attempt at this work item.")
    parts.append(RULE)
    parts.append("Lessons from earlier work in your role, if any, follow in the guidance below.")
    return "\n".join(p for p in parts if p)


def preamble_for(session, worker_id: str) -> str:
    """The preamble for a dispatched worker, or "" when it has no work item. Never raises."""
    try:
        worker = session.workers[worker_id]
        item_id = getattr(worker, "work_item_id", None)
        if not item_id:
            return ""
        from work_items import store
        owner = str(session.owner_id) if getattr(session, "owner_id", None) is not None else "anonymous"
        chain: list[dict] = []
        current = store.get_item(item_id, owner)
        item = current
        seen = set()
        while current and current["item_id"] not in seen and len(chain) < MAX_ATTEMPTS:
            seen.add(current["item_id"])
            chain.insert(0, {**current, "transitions": store.transitions(current["item_id"], owner)})
            current = store.get_item(current["parent_id"], owner) if current.get("parent_id") else None
        goal = (getattr(session, "recovery_contract", None) or {}).get("user_input", "")
        return build_preamble(item, chain, goal)
    except Exception as exc:
        logger.warning("[Orientation] preamble for %s failed: %s", worker_id, exc)
        return ""
