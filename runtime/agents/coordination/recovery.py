"""Explicit owner-scoped coordinator restoration; never silently replay work."""
import threading
from pathlib import Path
from coordination.checkpoint_store import CheckpointStore, CheckpointError
from memex_db.paths import data_dir

_guard = threading.Lock()
_resuming = set()


def inspect_recovery(owner, coordination_id, session_id):
    from coordination.session import get_active_session
    if get_active_session(coordination_id) is not None:
        raise CheckpointError("This coordination is still active")
    state = CheckpointStore(data_dir() / "coordinator_checkpoints").load(str(owner or "anonymous"), coordination_id)
    if state is None or state.get("session_id") != session_id:
        raise CheckpointError("No checkpoint exists for this coordination in this conversation")
    if state.get("status") == "completed":
        raise CheckpointError("This coordination already completed")
    if not state.get("contract", {}).get("workspace_ready"):
        raise CheckpointError("Workspace preparation did not finish; inspect the workspace before starting a new run")
    path = state.get("contract", {}).get("host_path")
    if path and not Path(path).is_dir():
        raise CheckpointError("The original workspace is unavailable; restore it before resuming")
    return state


def resume_events(owner, coordination_id, session_id, replay_worker_ids):
    from coordination.orchestrator import coordinate_task
    state = inspect_recovery(owner, coordination_id, session_id)
    uncertain = {w["worker_id"] for w in state.get("workers", []) if w["state"] not in {"pending", "completed"} and w.get("phase") != "verification"}
    permitted = set(replay_worker_ids)
    if permitted != uncertain:
        raise CheckpointError("Review and explicitly authorize every interrupted worker before replay")
    key = (owner, coordination_id)
    with _guard:
        if key in _resuming:
            raise CheckpointError("This coordination is already being resumed")
        _resuming.add(key)
    try:
        contract = state["contract"]
        yield {"type": "status", "content": "Restoring the original coordination; completed worker results are retained."}
        yield from coordinate_task(
            user_input=contract["user_input"], session_id=session_id, owner_id=owner,
            coordination_id=coordination_id, gauntlet_bar=contract.get("gauntlet_bar"),
            host_path=contract.get("host_path"), session_mode=contract.get("session_mode"),
            repo_context=contract.get("repo_context"), skip_project_gate=True, already_steered=True,
            history_context=contract.get("history_context", ""), extracted_context=contract.get("extracted_context", ""),
            recovery_state=state, replay_worker_ids=list(permitted), **contract.get("options", {}),
        )
    finally:
        with _guard:
            _resuming.discard(key)
