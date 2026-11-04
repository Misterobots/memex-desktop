"""
Guards for the three Collective defects seen in the 2026-10-05 recording:

- every Pioneer card sat on "Waiting for the first update…" while its worker ran,
  because the events this side emitted carried no worker_id and the desktop's roster
  reducer drops unattributed events;
- a worker that died instantly was reported as "step 4 completed (0.0s)" with the run
  closing on "Completed: 6 | Failed: 0", because the failure came back as a summary
  string and the caller then marked the worker COMPLETED;
- the run had no agreed project root, so the coder wrote one directory and the
  verifier read another and called the project empty.

Pure logic only — deliberately no phi/agno imports, so this runs on a host that has
neither, and the sandbox-touching behaviour is covered by the live probe recorded in
MEMEX_LOADOUT_PLAN.md rather than by a fake here.
"""
import os
import sys
import types

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from coordination.devharness_worker import (
    WorkerExecutionError, _chunk_to_dict, _stamp, _tool_subject, classify_worker_failure,
)
from coordination.session import WorkerInfo, WorkerState, _serialize_worker, worker_lifecycle_event
from coordination.workspace_ops import (
    MAX_STRUCTURE_REPAIRS, has_attached_project, project_root_for, project_slug, structure_repair_warranted,
    verification_reports_missing_structure,
)


# ── failure classification: a failed step must not read as a completed one ──────

def test_a_missing_path_is_a_structure_failure_not_a_generic_one():
    # This is the class the coordinator can recover from by re-running project setup.
    assert classify_worker_failure(FileNotFoundError(2, "No such file or directory")) == "workspace_structure"
    assert classify_worker_failure(RuntimeError("glob found nothing: /workspace/src does not exist")) == "workspace_structure"


def test_an_unrelated_failure_stays_generic_so_no_setup_loop_is_attempted():
    assert classify_worker_failure(RuntimeError("model context window exceeded")) == "worker_error"


def test_the_worker_error_is_a_runtimeerror_so_the_existing_handler_records_it():
    # run_devharness_worker's `except Exception` is what sets WorkerState.FAILED; the
    # new type has to be caught there rather than escaping as a crashed run.
    err = WorkerExecutionError("Worker (analyst) failed: nope", classify_worker_failure(FileNotFoundError()))
    assert isinstance(err, RuntimeError)
    assert err.failure_class == "workspace_structure"


def test_workerinfo_carries_the_class_and_the_snapshot_exposes_it():
    w = WorkerInfo("w-abc", "analyst", "Document the project", "implementation")
    assert w.failure_class is None
    w.state = WorkerState.FAILED
    w.error = "No such file or directory: /workspace/my-web-app/docs"
    w.failure_class = "workspace_structure"
    snap = _serialize_worker(w, now=100.0)
    assert snap["state"] == "failed"
    assert snap["failure_class"] == "workspace_structure"


def test_collective_terminal_worker_events_carry_identity_and_state():
    completed = worker_lifecycle_event(
        "w-12", "researcher", "Shannon", "completed", "Perspective finished",
    )
    assert completed == {
        "type": "swarm_worker_completed",
        "worker_id": "w-12",
        "role": "researcher",
        "pioneer_name": "Shannon",
        "state": "completed",
        "content": "Perspective finished",
    }

    failed = worker_lifecycle_event(
        "w-13", "researcher", "Minsky", "failed", "Perspective failed", error="x" * 400,
    )
    assert failed["type"] == "swarm_worker_failed"
    assert failed["worker_id"] == "w-13"
    assert failed["state"] == "failed"
    assert len(failed["error"]) == 300


# ── attribution: an event the desktop cannot bind is an event that never happened ──

def _chunk(type_, **kw):
    return types.SimpleNamespace(
        type=type_, content=kw.get("content", ""), data=kw.get("data"),
        agent_name=kw.get("agent_name"), event_type=kw.get("event_type"),
        tool_name=kw.get("tool_name"), tool_call_id=kw.get("tool_call_id"),
        tool_input=kw.get("tool_input"), tool_progress=None, artifacts=None,
    )


def test_a_tool_event_reaches_the_wire_bound_to_the_worker_that_ran_it():
    d = _chunk_to_dict(_chunk("tool_start", tool_name="write_file", tool_input={"path": "/workspace/user_projects/app/src/index.css"}))
    _stamp(d, agent_name="swarm:coder", attribution={"worker_id": "w-7", "pioneer_name": "Knuth"})
    assert d["worker_id"] == "w-7"
    assert d["pioneer_name"] == "Knuth"
    # The desktop keys its activity kind off data.type, so the raw type must survive.
    assert d["type"] == "tool_start"


def test_stamping_does_not_invent_an_identity_for_control_plane_events():
    # No worker_id (the coordinator's own narration) must stay that way — the roster
    # reducer relies on its absence to keep coordinator text off a Pioneer card.
    d = {"type": "agent_event", "content": "→ Phase 5/5: Verification"}
    _stamp(d, agent_name="swarm:coder", attribution={})
    assert "worker_id" not in d
    assert d["agent_name"] == "swarm:coder"


def test_an_existing_worker_id_is_not_overwritten():
    d = _chunk_to_dict(_chunk("agent_event", content="thinking", agent_name="x", event_type="thinking"))
    _stamp(d, agent_name="swarm:coder", attribution={"worker_id": "w-9"})
    assert d["worker_id"] == "w-9"


def test_a_tool_event_names_what_it_touched():
    assert _tool_subject({"path": "/workspace/a.py"}) == "/workspace/a.py"
    assert _tool_subject({"command": "npm test"}) == "npm test"
    assert _tool_subject({"recursive": True}) == ""
    assert _tool_subject(None) == ""


# ── one project root per run ────────────────────────────────────────────────────

def test_a_chat_run_gets_a_root_under_the_generated_projects_area():
    root = project_root_for(task_title="Build a React Web App", repo_context=None)
    assert root.endswith("user_projects/build-a-react-web-app")
    # Not directly under /workspace: on the shared sandbox that is a live repo mount.
    assert root.count("/") == 3


def test_a_repo_run_keeps_the_checked_out_workspace_as_its_root():
    assert project_root_for(task_title="anything", repo_context={"git_url": "https://x/y"}) == "/workspace"


def test_a_selected_host_directory_is_the_project_root():
    assert project_root_for(
        task_title="Create a README", repo_context=None,
        host_path=r"C:\Users\test\empty-project",
    ) == "/workspace"


def test_a_selected_host_directory_counts_as_an_attached_project():
    assert has_attached_project(
        repo_context=None, host_path=r"C:\Users\test\empty-project",
    )
    assert has_attached_project(
        repo_context={"git_url": "https://x/y"}, host_path=None,
    )
    assert not has_attached_project(repo_context=None, host_path=None)


@pytest.mark.parametrize("title,expected", [
    ("Hello, World!", "hello-world"),
    ("   ", "project"),
    ("", "project"),
    ("../../etc/passwd", "etc-passwd"),
])
def test_slugs_are_filesystem_safe(title, expected):
    assert project_slug(title) == expected


# ── the planned-for structure failure ──────────────────────────────────────────

# Captured from the 2026-10-05 recording's Verification block.
RECORDED_VERIFIER_FINDING = """The verification fails due to incomplete implementation of the project
structure and documentation. Key issues:
1. Project Structure (FAIL)
   - No evidence of required directories (/src, /tests, /config, etc.) in the workspace
   - The my-web-app directory only contains empty subdirectories (based on list_directory output)
2. Codebase Setup (FAIL)
   - No package.json file found in the workspace (glob search failed)
   - No dependencies installed (no node_modules directory)
3. Dev Environment (FAIL)
   - No Git repository initialized (no .git directory)
"""


def test_the_recorded_verifier_finding_is_recognised_as_a_structure_gap():
    assert verification_reports_missing_structure(RECORDED_VERIFIER_FINDING)


def test_a_quality_verdict_is_not_mistaken_for_a_missing_structure():
    # A run that built everything and was judged mediocre must not trigger a re-dispatch.
    assert not verification_reports_missing_structure(
        "PASS overall. The code fails one style check and the naming is inconsistent.")
    assert not verification_reports_missing_structure("")
    assert not verification_reports_missing_structure(
        "Verification PASS — all required directories and files are present under /workspace/app.")


def test_repair_is_warranted_by_either_signal_and_refused_by_neither():
    root = "/workspace/user_projects/app"
    assert structure_repair_warranted(project_root=root, repairs_used=0,
                                      worker_failure_class="workspace_structure")
    assert structure_repair_warranted(project_root=root, repairs_used=0,
                                      verification_text=RECORDED_VERIFIER_FINDING)
    assert not structure_repair_warranted(project_root=root, repairs_used=0,
                                          worker_failure_class="worker_error")
    assert not structure_repair_warranted(project_root=root, repairs_used=0)


def test_repair_stops_without_a_root_or_once_the_budget_is_spent():
    assert not structure_repair_warranted(project_root=None, repairs_used=0,
                                          worker_failure_class="workspace_structure")
    assert not structure_repair_warranted(project_root="/workspace/user_projects/app",
                                          repairs_used=MAX_STRUCTURE_REPAIRS,
                                          verification_text=RECORDED_VERIFIER_FINDING)
    assert MAX_STRUCTURE_REPAIRS == 2


def test_the_worker_classifier_and_the_verifier_read_one_marker_list():
    # Two lists that drift apart would leave a gap one path sees and the other does not.
    import coordination.devharness_worker as dh
    import coordination.workspace_ops as wo
    assert dh.STRUCTURE_MARKERS is wo.STRUCTURE_MARKERS
