"""Two-process checkpoint restoration with deterministic worker execution."""
import os
from pathlib import Path
import subprocess
import sys


def test_restart_reuses_completed_result_and_requires_replay(tmp_path):
    agents = Path(__file__).resolve().parents[1] / "agents"
    script = r"""
import ast, sys, time
from pathlib import Path
from coordination.session import CoordinatorSession, WorkerState
from coordination.checkpoint_store import CheckpointStore
from memex_db.paths import data_dir
source = Path(sys.argv[2]) / "coordination" / "executor.py"
node = next(n for n in ast.parse(source.read_text(encoding="utf-8")).body if isinstance(n, ast.FunctionDef) and n.name == "_run_worker")
calls = data_dir() / "execution.txt"
def execute(session, wid, agent, prompt, child_token, role, scope):
    worker = session.workers[wid]
    with calls.open("a", encoding="utf-8") as out: out.write(worker.task + "\n")
    worker.result = "verified evidence: " + worker.task
    worker.state = WorkerState.COMPLETED
    return worker.result
namespace = {"WorkerState": WorkerState, "time": time, "_execute_worker": execute}
exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)
run = namespace["_run_worker"]
s = CoordinatorSession("conversation", "owner", coordination_id="run", selected_model="test-model")
store = CheckpointStore(data_dir() / "coordinator_checkpoints")
if sys.argv[1] == "start":
    s.recovery_contract = {"user_input": "original goal", "plan": {"verification_criteria": ["original criterion"]}, "workspace_ready": True}
    done = s.register_worker("coder", "first task", "implementation")
    run(s, done, None, "first instructions")
    interrupted = s.register_worker("coder", "second task", "implementation")
    s.workers[interrupted].state = WorkerState.RUNNING
    s.workers[interrupted].prompt = "original second instructions"
    s.record_action(interrupted, "call", "write_file", {"path": "result.txt"}, "running")
else:
    state = store.load("owner", "run")
    s.restore_checkpoint(state)
    assert s.recovery_contract["plan"]["verification_criteria"] == ["original criterion"]
    done = s.register_worker("coder", "first task", "implementation")
    assert run(s, done, None, "new instructions ignored") == "verified evidence: first task"
    interrupted = s.register_worker("coder", "second task", "implementation")
    try:
        run(s, interrupted, None, "replacement instructions")
        raise AssertionError("unapproved replay executed")
    except RuntimeError as error:
        assert "explicit replay" in str(error)
    s.replay_worker_ids.add(interrupted)
    run(s, interrupted, None, "replacement instructions")
    assert s.workers[interrupted].prompt == "original second instructions"
    verifier = s.register_worker("verifier", "verify original criterion", "verification")
    run(s, verifier, None, "verify original criterion")
    assert s.workers[verifier].state == WorkerState.COMPLETED
    assert store.load("owner", "run")["actions"][0]["status"] == "running"
"""
    env = {**os.environ, "MEMEX_DATA_DIR": str(tmp_path), "PYTHONPATH": str(agents), "MEMEX_ROLE_MODEL_SNAPSHOT_SOURCE": "env"}
    for phase in ("start", "resume"):
        result = subprocess.run([sys.executable, "-c", script, phase, str(agents)], env=env, capture_output=True, text=True, timeout=30)
        assert result.returncode == 0, result.stdout + result.stderr
    assert (tmp_path / "execution.txt").read_text().splitlines() == ["first task", "second task", "verify original criterion"]
