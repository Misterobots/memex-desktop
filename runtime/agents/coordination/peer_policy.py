"""Peer policy (plan J3): how far a team member may reach into another member's work items.

Set per member in the TeamSpec (``members[].peer_policy``):

  no-intervention  only its own items
  advise           may leave advice on another member's item, but not change it
  full             may claim, close, hand off or block any item of the run (the default, which is today's behaviour)

An item is a worker's own when it was assigned to the worker's role (``destination``) or the worker holds its claim.
The executor enforces this before it touches an item on a worker's behalf (``work_item_bridge``); a refusal is
logged with the worker, item and policy, and the item is left exactly as it was.
"""
from __future__ import annotations

import logging
import threading
import time

logger = logging.getLogger("agents.coordination.peer_policy")

POLICIES = ("no-intervention", "advise", "full")
DEFAULT = "full"
ACTIONS = ("modify", "advise")
_lock = threading.Lock()


def policy_for(role: str, mode: str | None) -> str:
    """The peer policy of the team member that fills ``role`` in the run's team, or the default."""
    try:
        from specs.runtime import get_registry, team_for_mode
        reg, ref = get_registry(), team_for_mode(mode or "")
        if reg is not None and ref and ref in reg.team_refs():
            team = reg.team(ref)
            by_id = {m.id: m for m in team.team.members}
            for m in team.members:
                if m.agent.role == (role or "").lower():
                    return getattr(by_id.get(m.id), "peer_policy", DEFAULT) or DEFAULT
    except Exception as exc:
        logger.info("[PeerPolicy] team policy unavailable, using %s: %s", DEFAULT, exc)
    return DEFAULT


def is_own(worker, item: dict) -> bool:
    role = str(getattr(worker, "role", "") or "").lower()
    return item.get("claimed_by") == getattr(worker, "worker_id", None) or (item.get("destination") or "").lower() == role


def allowed(policy: str, action: str, own: bool) -> bool:
    if action not in ACTIONS:
        raise ValueError(f"unknown peer action {action!r}")
    if own:
        return True
    return policy == "full" or (action == "advise" and policy == "advise")


def check(session, worker, item: dict, action: str) -> tuple[bool, str]:
    """(allowed, reason). Logs every refusal."""
    own = is_own(worker, item)
    policy = policy_for(getattr(worker, "role", ""), getattr(session, "run_mode", "") or None)
    if allowed(policy, action, own):
        return True, ""
    reason = (f"{getattr(worker, 'worker_id', '?')} ({getattr(worker, 'role', '?')}, peer_policy {policy}) may not "
              f"{'change' if action == 'modify' else 'advise on'} {item.get('item_id')}, which belongs to "
              f"{item.get('destination') or 'another member'}")
    logger.warning("[PeerPolicy] refused: %s", reason)
    return False, reason


def advise(session, worker_id: str, item_id: str, text: str) -> dict:
    """Leave advice on another member's item, when the policy allows. Kept on the session for the item's owner."""
    from work_items import store
    worker = getattr(session, "workers", {}).get(worker_id)
    owner = str(getattr(session, "owner_id", "") or "")
    item = store.get_item(item_id, owner) if worker is not None else None
    if item is None:
        return {"ok": False, "reason": f"no item {item_id!r}"}
    ok, reason = check(session, worker, item, "advise")
    if not ok:
        return {"ok": False, "reason": reason}
    note = {"item_id": item_id, "from": worker_id, "text": " ".join((text or "").split())[:1000], "at": int(time.time())}
    with _lock:
        if not hasattr(session, "peer_advice"):
            session.peer_advice = []
        session.peer_advice.append(note)
    return {"ok": True, **note}
