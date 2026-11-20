"""J4: honest status. A missing heartbeat is unknown, a stop part-way is partial, and every change has a reason."""
from __future__ import annotations

import sys
from unittest.mock import MagicMock

import pytest

for _mod in ("phi", "phi.agent", "phi.model.ollama"):
    sys.modules.setdefault(_mod, MagicMock())  # executor imports phi; not installed in every test environment

import importlib


def _m():
    """The live coordination.session module (another test may have reloaded it, which replaces its classes)."""
    return importlib.import_module("coordination.session")


class Sink:
    enabled = True

    def __init__(self):
        self.records = []

    def record(self, chunk):
        self.records.append(chunk)


@pytest.fixture(autouse=True)
def names():
    m = _m()
    g = globals()
    g["CoordinatorSession"], g["StateTransitionError"], g["WorkerState"] = m.CoordinatorSession, m.StateTransitionError, m.WorkerState


@pytest.fixture
def session(tmp_path, monkeypatch, names):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    s = CoordinatorSession("sess-j4", owner_id="alice", coordination_id="coord-j4")
    s.trace = Sink()
    return s


def test_a_missing_heartbeat_makes_a_running_worker_unknown_and_a_heartbeat_brings_it_back(session):
    wid = session.register_worker("coder", "Add auth", "implementation")
    w = session.workers[wid]
    w.state, w.started_at, w.last_heartbeat = WorkerState.RUNNING, 1000.0, 1000.0
    assert session.mark_unresponsive(now=1100.0, timeout=180) == []
    assert session.mark_unresponsive(now=1200.0, timeout=180) == [wid]
    assert w.state == WorkerState.UNKNOWN
    assert session.trace.records[-1] == {"type": "worker_state", "worker_id": wid, "from": "running", "to": "unknown",
                                         "reason": "no heartbeat for 200s", "at": session.trace.records[-1]["at"]}
    session.heartbeat(wid, now=1300.0)
    assert w.state == WorkerState.RUNNING and session.trace.records[-1]["reason"] == "heartbeat resumed"
    # Finished workers are never marked unknown.
    w.state = WorkerState.COMPLETED
    assert session.mark_unresponsive(now=9999.0, timeout=180) == []


def test_a_transition_without_a_reason_raises(session):
    wid = session.register_worker("coder", "x", "implementation")
    with pytest.raises(StateTransitionError):
        session.set_worker_state(wid, WorkerState.FAILED, "  ")
    with pytest.raises(StateTransitionError):
        session.transition_run("failed", "")
    session.transition_run("failed", "verifier FAIL: tests missing")
    assert session.trace.records[-1]["type"] == "run_state" and session.trace.records[-1]["reason"] == "verifier FAIL: tests missing"
    assert session.state_log[-1]["to"] == "failed"


def test_recorded_actions_count_as_heartbeats(session, monkeypatch):
    monkeypatch.setattr(CoordinatorSession, "checkpoint", lambda self: None)
    wid = session.register_worker("coder", "x", "implementation")
    w = session.workers[wid]
    w.state, w.last_heartbeat = WorkerState.UNKNOWN, 0.0
    session.record_action(wid, "c1", "read_file", {"path": "a"}, "completed", "ok")
    assert w.state == WorkerState.RUNNING and w.last_heartbeat > 0


def test_a_worker_stopped_after_doing_some_work_is_partial(session, monkeypatch):
    from coordination import executor, work_item_bridge
    monkeypatch.setattr(CoordinatorSession, "checkpoint", lambda self: None)
    monkeypatch.setattr(work_item_bridge, "claim_for_worker", lambda s, w: None)
    monkeypatch.setattr(work_item_bridge, "close_for_worker", lambda s, w, r: None)
    monkeypatch.setattr(work_item_bridge, "handle_objection", lambda s, w, r: None)
    wid = session.register_worker("coder", "x", "implementation")

    def execute(s, worker_id, *a, **k):
        s.record_action(worker_id, "c1", "edit_file", {}, "completed", "ok")
        s.workers[worker_id].cancel()
        return ""
    monkeypatch.setattr(executor, "_execute_worker", execute)
    executor._run_worker(session, wid, agent=None, prompt="x")
    assert session.workers[wid].state.value == "partial"
    assert session.trace.records[-1]["reason"] == "stopped after 1 completed action(s)"
