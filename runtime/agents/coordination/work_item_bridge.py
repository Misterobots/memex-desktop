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

When a store write fails:

1. **Retry.** A transient failure (the database raised, or another writer moved the item
   between our read and our write) is retried up to ``RETRY_ATTEMPTS`` times with doubling
   backoff. Each retry re-reads the item, so a concurrent change is decided on fresh state.
   A rule violation (illegal transition, missing field) is a bug, not bad luck, and is not
   retried.
2. **Escalate.** When the retries run out, or on a rule violation, the failure goes into the
   run, not only the log: an error event on the worker's card says which step is untracked
   and why, the failure is recorded on the worker and the session (``work_item_errors``), and
   the item, if it exists and the store answers, is closed ``escalated`` by the coordinator so
   the board shows it needs a look instead of looking claimed forever.

The worker's own result is still returned: losing the record of the work must not also throw
the work away.
"""
from __future__ import annotations

import logging
import re
import time

logger = logging.getLogger("agents.coordination.work_item_bridge")

_HANDOFF = re.compile(r"^\s*HAND\s*-?\s*OFF\b(?:\s+to)?\s+([A-Za-z_][\w-]*)\s*:\s*(.+)$", re.I | re.S)

RETRY_ATTEMPTS = 3
RETRY_BASE_DELAY = 0.25  # seconds; doubles each retry


class _Untracked(Exception):
    """A write that failed for good (retries exhausted, or a rule violation)."""

    def __init__(self, what: str, cause: BaseException, attempts: int):
        super().__init__(f"{what} failed after {attempts} attempt(s): {cause}")
        self.what, self.cause, self.attempts = what, cause, attempts


def _store():
    from work_items import store
    return store


def is_expert(session, worker) -> bool:
    """Plan G1: a worker whose spec (the deployed agent for its role, or core:<role>) is kind expert."""
    try:
        from specs.runtime import worker_config
        return worker_config(str(getattr(worker, "role", "") or "").lower(),
                             getattr(session, "run_mode", "") or None).kind == "expert"
    except Exception:
        return False


def _ids(session) -> tuple[str | None, str | None]:
    owner = getattr(session, "owner_id", None)
    return getattr(session, "coordination_id", None), (str(owner) if owner is not None else "anonymous")


def _transient(exc: BaseException) -> bool:
    """True for failures worth retrying: the database itself, or a lost race."""
    from work_items.models import WorkItemError
    if not isinstance(exc, WorkItemError):
        return True
    if "changed state concurrently" in str(exc):
        return True
    cause = exc.__cause__
    return cause is not None and not isinstance(cause, WorkItemError)


def _with_retry(what: str, fn):
    attempt = 0
    while True:
        attempt += 1
        try:
            return fn()
        except Exception as exc:
            if attempt >= RETRY_ATTEMPTS or not _transient(exc):
                raise _Untracked(what, exc, attempt) from exc
            delay = RETRY_BASE_DELAY * (2 ** (attempt - 1))
            logger.warning("[WorkItems] %s failed (attempt %d/%d), retrying in %.2fs: %s",
                           what, attempt, RETRY_ATTEMPTS, delay, exc)
            if delay:
                time.sleep(delay)


def _escalate(session, worker_id: str, err: _Untracked) -> None:
    """Put a failed write in front of the user and on the board (step 2 in the module doc)."""
    worker = getattr(session, "workers", {}).get(worker_id)
    item_id = getattr(worker, "work_item_id", None)
    task = getattr(worker, "task", "") or worker_id
    message = (f"Work tracking failed for \"{task[:120]}\": {err.what} did not save after "
               f"{err.attempts} attempt(s) ({err.cause}). The work continues, but this step is "
               f"not recorded on the task board and will not resume on its own after a restart.")
    logger.error("[WorkItems] %s (worker %s, item %s)", err, worker_id, item_id)
    record = {"worker_id": worker_id, "item_id": item_id, "what": err.what, "error": str(err.cause),
              "attempts": err.attempts, "at": time.time()}
    if worker is not None:
        worker.work_item_error = record
    errors = getattr(session, "work_item_errors", None)
    if errors is None:
        try:
            session.work_item_errors = errors = []
        except Exception:
            errors = []
    errors.append(record)
    q = getattr(session, "file_change_queue", None)
    if q is not None:
        try:
            q.put_nowait({"type": "work_item_error", "event_type": "error", "worker_id": worker_id,
                          "item_id": item_id, "content": message})
        except Exception:
            pass
    if item_id:
        from work_items.models import CLAIMED, BLOCKED, ESCALATED
        try:
            st = _store()
            _, owner = _ids(session)
            item = st.get_item(item_id, owner)
            if item and item["state"] in (CLAIMED, BLOCKED):
                st.close(item_id, "coordinator", ESCALATED, f"escalated: tracking failed: {err.what}: {err.cause}"[:500])
        except Exception as exc:  # the store is down; the run event above is the record
            logger.error("[WorkItems] could not mark item %s escalated: %s", item_id, exc)


def parse_handoff(block: dict | None) -> tuple[str, str] | None:
    """``(destination, ask)`` when the return block's NEXT field hands the work on."""
    if not block:
        return None
    m = _HANDOFF.match(block.get("NEXT", "") or "")
    return (m.group(1).lower(), m.group(2).strip()) if m else None


def claim_for_worker(session, worker_id: str) -> str | None:
    """Ensure ``worker_id`` holds a claimed item; returns its id (None when tracking failed)."""
    from work_items.models import CLAIMED, OPEN, WorkItemError
    worker = getattr(session, "workers", {}).get(worker_id)
    run, owner = _ids(session)
    if worker is None or not run:
        return None  # not a coordinated run: nothing to track
    if is_expert(session, worker):
        logger.info("[WorkItems] %s is an expert: advisors never claim work items", worker_id)
        return None
    worker.work_item_error = None
    worker.objection = None

    def attempt():
        st = _store()
        st.init_table()
        item_id = getattr(worker, "work_item_id", None)
        item = st.get_item(item_id, owner) if item_id else None
        if item and item["state"] == CLAIMED and item["claimed_by"] == worker_id:
            return item_id
        refused_parent = None
        if item and item["state"] == OPEN:
            # Plan J3: claiming someone else's item is a change to it; the member's peer policy must allow that.
            # When it doesn't, that item is left alone and this worker continues in an item of its own.
            from coordination.peer_policy import check
            ok, reason = check(session, worker, item, "modify")
            if not ok:
                worker.peer_refusal = reason
                refused_parent, item = item["item_id"], None
        if item and item["state"] == OPEN and st.claim(item_id, worker_id):
            return item_id  # re-claim (retry, or resume after owner_lost)
        if item and item["state"] == OPEN:
            raise WorkItemError(f"item {item_id} changed state concurrently")  # lost the claim race; re-read
        parent = item_id if item else refused_parent  # terminal, lost or refused: work continues in a new item
        new_id = st.create(run, owner, title=(worker.task or worker.role)[:200], body=worker.task or "",
                           destination=worker.role.lower(), parent_id=parent, origin="decomposer")
        # Remember it before claiming, so a retry re-claims this item instead of creating another.
        worker.work_item_id = new_id
        if not st.claim(new_id, worker_id):
            raise WorkItemError(f"item {new_id} changed state concurrently")
        return new_id

    try:
        return _with_retry("claim", attempt)
    except _Untracked as err:
        _escalate(session, worker_id, err)
        return None


def handle_objection(session, worker_id: str, result: str) -> str | None:
    """Plan B8: a worker's OBJECTION is escalated to the user and narrated. Returns the objection text."""
    from coordination.failure_ladder import is_failed_result
    from coordination.veto import decide_objection, parse_objection
    if is_failed_result(result):
        return None
    objection = parse_objection(result)
    if not objection:
        return None
    worker = getattr(session, "workers", {}).get(worker_id)
    _action, narration = decide_objection(objection)
    record = {"worker_id": worker_id, "item_id": getattr(worker, "work_item_id", None), "objection": objection,
              "action": _action, "at": time.time()}
    if worker is not None:
        worker.objection = objection
    objections = getattr(session, "objections", None)
    if objections is None:
        try:
            session.objections = objections = []
        except Exception:
            objections = []
    objections.append(record)
    logger.warning("[Objection] worker %s: %s", worker_id, objection)
    q = getattr(session, "file_change_queue", None)
    if q is not None:
        try:
            q.put_nowait({"type": "objection", "event_type": "status", "worker_id": worker_id,
                          "item_id": record["item_id"], "objection": objection, "action": _action,
                          "content": narration})
        except Exception:
            pass
    return objection


def close_for_worker(session, worker_id: str, result: str) -> str | None:
    """Close or release the worker's item from its result. Returns the new state, or None."""
    from coordination.failure_ladder import is_failed_result
    from prompts.role_contracts import is_blocked, parse_return_block
    from work_items.models import CLAIMED, DONE, ESCALATED
    worker = getattr(session, "workers", {}).get(worker_id)
    item_id = getattr(worker, "work_item_id", None)
    if not item_id or getattr(worker, "work_item_error", None):
        return None  # never claimed, or already escalated at claim time
    _, owner = _ids(session)
    cancelled = getattr(session, "is_cancelled", lambda: False)() or worker.cancel_flag.is_set()
    block = parse_return_block(result or "")

    def attempt():
        st = _store()
        item = st.get_item(item_id, owner)
        if not item or item["state"] != CLAIMED or item["claimed_by"] != worker_id:
            return item["state"] if item else None
        if cancelled or is_failed_result(result):
            st.release(item_id, worker_id)
            return "open"
        objection = getattr(worker, "objection", None)
        if objection:
            st.close(item_id, worker_id, ESCALATED, f"escalated: objection to user: {objection}"[:500])
            return ESCALATED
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

    try:
        return _with_retry("close", attempt)
    except _Untracked as err:
        _escalate(session, worker_id, err)
        return None
