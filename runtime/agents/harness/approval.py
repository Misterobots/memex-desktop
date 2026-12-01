"""Approval relay for external harnesses (C11, H0 section 6). Only the user answers; anything else is deny.

A Claude Code permission prompt arrives as a request file from approve_mcp.py. The relay:
1. records it with approval_service.request(..., expires_at=now + the approval timeout), like Memex's own tools;
2. registers it where the runtime's Approve/Deny endpoints look (main's pending tables), so the normal approval card
   and the user's decision work unchanged, and publishes the card event;
3. waits for the user's decision. A timeout is recorded as decided_by="system:timeout" and is deny. If the approval
   store or the registry fails, the answer is deny. Nothing here, and no other actor, can answer allow.
"""
from __future__ import annotations

import logging
import sys
import threading
import time
from dataclasses import dataclass, field

logger = logging.getLogger("agents.harness.approval")


@dataclass
class Registry:
    """main's pending-approval tables: owners, events and decisions, keyed by call id."""
    owners: dict = field(default_factory=dict)
    events: dict = field(default_factory=dict)
    decisions: dict = field(default_factory=dict)


def runtime_registry() -> Registry | None:
    """The live runtime's tables, when the runtime is loaded in this process."""
    m = sys.modules.get("main")
    if m is None or not hasattr(m, "_approval_owners"):
        return None
    return Registry(m._approval_owners, m._approval_events, m._approval_decisions)


def timeout_s() -> int:
    m = sys.modules.get("main")
    if m is not None and hasattr(m, "_approval_timeout_s"):
        return int(m._approval_timeout_s())
    import os
    try:
        return max(30, int(os.environ.get("MEMEX_APPROVAL_TIMEOUT_S", "1800")))
    except ValueError:
        return 1800


def relay(owner_id: str, session_id: str, call_id: str, tool_name: str, arguments: dict, permission_mode: str, *,
          publish=lambda _d: None, svc=None, registry: Registry | None = None, timeout: float | None = None,
          now=time.time) -> str:
    """Ask the user. Returns "allow" or "deny"."""
    if svc is None:
        from dev_harness import approval_service as svc
    registry = registry if registry is not None else runtime_registry()
    wait = float(timeout if timeout is not None else timeout_s())
    if registry is None:
        logger.warning("[Harness] no approval channel in this process: %s denied", tool_name)
        return "deny"
    try:
        svc.request(owner_id=owner_id, session_id=session_id, task_id=None, call_id=call_id, tool_name=tool_name,
                    arguments=arguments, permission_mode=permission_mode, expires_at=int(now()) + int(wait))
        event = threading.Event()
        registry.events[call_id] = event
        registry.owners[call_id] = owner_id
    except Exception as exc:
        logger.warning("[Harness] approval store unavailable, %s denied: %s", tool_name, exc)
        return "deny"
    publish({"type": "tool_approval_needed", "content": f"Approval required: {tool_name}", "tool_name": tool_name,
             "tool_input": arguments, "tool_call_id": call_id, "automated": True})
    try:
        decided = event.wait(wait)
        if not decided:
            try:
                svc.decide(call_id=call_id, owner_id=owner_id, approved=False, decided_by="system:timeout", scope="once")
            except Exception as exc:
                logger.warning("[Harness] timeout audit failed: %s", exc)
            return "deny"
        return "allow" if registry.decisions.pop(call_id, False) is True else "deny"
    except Exception as exc:
        logger.warning("[Harness] approval wait failed, %s denied: %s", tool_name, exc)
        return "deny"
    finally:
        registry.events.pop(call_id, None)
        registry.owners.pop(call_id, None)
