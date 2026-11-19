import sys
from pathlib import Path
import pytest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))
from coordination.checkpoint_store import CheckpointStore, CheckpointError, recovery_view


def test_restart_preserves_completed_work_and_flags_interruption(tmp_path):
    state = {"workers": [{"state": "completed", "result": "evidence"}, {"state": "running"}],
             "pending_actions": [{"name": "write_file", "approval_valid": True}]}
    CheckpointStore(tmp_path).save("owner", "run", state)
    restored = recovery_view(CheckpointStore(tmp_path).load("owner", "run"))
    assert restored["workers"][0] == state["workers"][0]
    assert restored["workers"][1]["state"] == "interrupted"
    assert restored["pending_actions"][0]["approval_valid"] is False
    assert state["workers"][1]["state"] == "running"
    assert CheckpointStore(tmp_path).load("other", "run") is None


def test_failed_serialization_preserves_last_checkpoint(tmp_path):
    store = CheckpointStore(tmp_path)
    store.save("owner", "run", {"phase": "verified"})
    with pytest.raises(TypeError): store.save("owner", "run", {"bad": object()})
    assert store.load("owner", "run") == {"phase": "verified"}
    assert not list(tmp_path.glob("*.tmp"))


def test_unknown_schema_is_rejected(tmp_path):
    store = CheckpointStore(tmp_path)
    store.save("owner", "run", {})
    path = next(tmp_path.glob("*.json"))
    path.write_text('{"schema_version": 999}', encoding="utf-8")
    with pytest.raises(CheckpointError): store.load("owner", "run")


def test_worker_dispatch_requires_checkpoint_and_persists_result():
    import ast
    import time
    from types import SimpleNamespace
    source = Path(__file__).resolve().parents[1] / "agents" / "coordination" / "executor.py"
    node = next(n for n in ast.parse(source.read_text(encoding="utf-8")).body if isinstance(n, ast.FunctionDef) and n.name == "_run_worker")
    calls = []
    worker = SimpleNamespace(state="pending", started_at=None)
    def execute(*args):
        calls.append("execute")
        worker.state = "completed"
        return "result"
    namespace = {"WorkerState": SimpleNamespace(RUNNING="running"), "time": time, "_execute_worker": execute}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)
    session = SimpleNamespace(restored_worker_ids=set(), workers={"w": worker}, checkpoint=lambda: calls.append(worker.state))
    assert namespace["_run_worker"](session, "w", None, "prompt") == "result"
    assert calls == ["running", "execute", "completed"]
    calls.clear()
    def fail(): raise OSError("disk unavailable")
    session.checkpoint = fail
    with pytest.raises(OSError): namespace["_run_worker"](session, "w", None, "prompt")
    assert not calls
