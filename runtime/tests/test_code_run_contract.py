"""Regression coverage for the failed desktop Code acceptance run."""
import json
import sys
import threading
from types import SimpleNamespace
from unittest.mock import MagicMock


def test_code_dispatch_uses_isolated_container_even_with_linked_folder(monkeypatch):
    from handlers.coordinate import handle_coordinate
    seen = {}
    def coordinate(**kwargs):
        seen.update(kwargs)
        yield {"type": "status", "content": "captured"}
    monkeypatch.setitem(sys.modules, "lamport", SimpleNamespace(coordinate_task=coordinate))
    ctx = dict(session_id="test", owner_id="owner", turn_id="turn", history_context="",
               extracted_context="", ace_token=None, template_metadata=None,
               ultraplan_mode=False, dev_mode=True, research_mode=False,
               lf_trace=None, langfuse=None, use_langfuse=False, swarm_mode=False,
               code_coordinator=True, host_path=r"C:\Users\owner\Documents",
               model="qwen/qwen3-coder-next")
    list(handle_coordinate("Calculate 385 in a temporary sandbox", ctx))
    assert seen["session_mode"] == "ephemeral"
    assert seen["host_path"] is None
    assert seen["skip_project_gate"] is True
    assert seen["swarm_mode"] is False
    assert seen["dev_mode"] is True
    assert seen["selected_model"] == "qwen/qwen3-coder-next"


def test_verification_receives_deleted_file_execution_evidence():
    from coordination.session import CoordinatorSession
    session = CoordinatorSession.__new__(CoordinatorSession)
    session._checkpoint_lock = threading.RLock()
    session.coordination_id = "coord-test"
    session.run_mode = "code"
    session.container_name = "dev-task-test"
    session.role_snapshot = SimpleNamespace(to_dict=lambda: {"provider": "openrouter"})
    session.workers = {"w1": SimpleNamespace(worker_id="w1", role="coder", state=SimpleNamespace(value="completed"))}
    session.recovery_actions = {
        "w1:exec": {"worker_id": "w1", "tool_call_id": "exec", "tool_name": "run_command",
                    "arguments": {"command": "python3 /workspace/test.py"},
                    "status": "completed", "output": "385"},
        "w1:clean": {"worker_id": "w1", "tool_call_id": "clean", "tool_name": "run_command",
                     "arguments": {"command": "rm /workspace/test.py"},
                     "status": "completed", "output": "[exit 0]"},
    }
    evidence = json.loads(session.verification_evidence())
    assert evidence["tool_results"][0]["output"] == "385"
    assert evidence["tool_results"][1]["output"] == "[exit 0]"
    assert evidence["workers"][0]["worker_id"] == "w1"
    assert evidence["role_models"]["provider"] == "openrouter"
    assert "truncated" in session.verification_evidence(limit=30)
