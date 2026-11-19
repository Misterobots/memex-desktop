"""C2: the executor claims, closes, hands off and re-claims work items (docs/specs/WORK_ITEMS.md sections 7, 10)."""
from __future__ import annotations

import queue
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
import swarm_run_store  # noqa: E402
from coordination import work_item_bridge as bridge  # noqa: E402
from work_items import store  # noqa: E402

OWNER, RUN = "alice", "coord-c2"
BLOCK = ("CHANGED: a.py: fix\nEVIDENCE: pytest ok\nNOT CHECKED: none\nUNCERTAINTY: none\nNEXT: {next}\n")


class Worker:
    def __init__(self, wid, role="coder", task="fix the bug"):
        self.worker_id, self.role, self.task = wid, role, task
        self.work_item_id = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, *workers):
        self.coordination_id, self.owner_id = RUN, OWNER
        self.workers = {w.worker_id: w for w in workers}
        self.cancel_flag = threading.Event()
        self.file_change_queue = queue.Queue()

    def is_cancelled(self):
        return self.cancel_flag.is_set()


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()
    monkeypatch.setattr(bridge, "RETRY_BASE_DELAY", 0)
    yield


def run(session, wid, result):
    item = bridge.claim_for_worker(session, wid)
    assert item
    return item, bridge.close_for_worker(session, wid, result)


def reasons(item):
    return [(t["to_state"], t["reason"]) for t in store.transitions(item, OWNER)]


def test_mocked_run_creates_claims_and_closes_items_with_reasons():
    s = Session(Worker("w1"), Worker("w2", role="tester", task="test it"))
    i1, st1 = run(s, "w1", BLOCK.format(next="none"))
    i2, st2 = run(s, "w2", BLOCK.format(next="none"))
    assert (st1, st2) == ("done", "done")
    items = store.list_items(RUN, OWNER)
    assert {i["destination"] for i in items} == {"coder", "tester"}
    assert all(i["closure_reason"] == "completed" and i["result_block"]["EVIDENCE"] == "pytest ok" for i in items)
    assert reasons(i1) == [("open", "created (decomposer)"), ("claimed", "claimed"), ("done", "completed")]


def test_blocked_return_block_blocks_the_item_on_the_user_decision():
    s = Session(Worker("w1"))
    item, st = run(s, "w1", BLOCK.format(next="BLOCKED: needs the database choice"))
    assert st == "blocked"
    assert store.get_item(item, OWNER)["blocked_on"] == "user:needs the database choice"


def test_handoff_opens_a_successor_for_the_named_member():
    s = Session(Worker("w1"))
    item, st = run(s, "w1", BLOCK.format(next="HANDOFF tester: run the integration suite"))
    assert st == "handed_off"
    succ = [i for i in store.list_items(RUN, OWNER) if i["parent_id"] == item]
    assert len(succ) == 1 and succ[0]["destination"] == "tester" and succ[0]["state"] == "open"
    assert succ[0]["origin"] == "handoff"


def test_failure_releases_and_retry_reclaims_the_same_item():
    s = Session(Worker("w1"))
    item, st = run(s, "w1", "ERROR: model timed out")
    assert st == "open"
    again, st2 = run(s, "w1", BLOCK.format(next="none"))
    assert again == item and st2 == "done"


def test_text_without_return_block_escalates_instead_of_counting_as_done():
    s = Session(Worker("w1"))
    _, st = run(s, "w1", "I looked around and it seems fine.")
    assert st == "escalated"


def test_killed_worker_item_is_reclaimed_after_recovery():
    s = Session(Worker("w1"))
    item = bridge.claim_for_worker(s, "w1")
    # The process dies here: no close. A restart runs the store recovery.
    assert store.recover_on_startup()["released"] == 1
    assert reasons(item)[-1] == ("open", "owner_lost")
    # Resume restores the worker with its checkpointed work_item_id.
    restored = Worker("w1")
    restored.work_item_id = s.workers["w1"].work_item_id
    s2 = Session(restored)
    again, st = run(s2, "w1", BLOCK.format(next="none"))
    assert again == item and st == "done"
    assert len(store.list_items(RUN, OWNER)) == 1, "recovery re-claims; it does not create a replay item"


def test_finished_item_is_never_redone_a_rerun_gets_a_child_item():
    s = Session(Worker("w1"))
    item, _ = run(s, "w1", BLOCK.format(next="none"))
    again, _ = run(s, "w1", BLOCK.format(next="none"))
    assert again != item and store.get_item(again, OWNER)["parent_id"] == item
    assert store.get_item(item, OWNER)["state"] == "done"


def _flaky(monkeypatch, name, failures, exc=None):
    """Make store.<name> raise ``failures`` times, then behave. Returns the call counter."""
    real, calls = getattr(store, name), {"n": 0}

    def wrapped(*a, **k):
        calls["n"] += 1
        if calls["n"] <= failures:
            if exc is not None:
                raise exc
            raise store.WorkItemError("work item write failed: database is locked") from RuntimeError("locked")
        return real(*a, **k)
    monkeypatch.setattr(store, name, wrapped)
    return calls


def events(session):
    out = []
    while not session.file_change_queue.empty():
        out.append(session.file_change_queue.get_nowait())
    return out


def test_transient_claim_failure_is_retried_and_succeeds_without_escalation(monkeypatch):
    s = Session(Worker("w1"))
    calls = _flaky(monkeypatch, "claim", 2)
    item, st = run(s, "w1", BLOCK.format(next="none"))
    assert st == "done" and calls["n"] == 3
    assert len(store.list_items(RUN, OWNER)) == 1, "a retry re-claims the created item, never a second one"
    assert not events(s) and not getattr(s, "work_item_errors", None)


def test_transient_close_failure_is_retried(monkeypatch):
    s = Session(Worker("w1"))
    item = bridge.claim_for_worker(s, "w1")
    calls = _flaky(monkeypatch, "close", 1)
    assert bridge.close_for_worker(s, "w1", BLOCK.format(next="none")) == "done"
    assert calls["n"] == 2 and store.get_item(item, OWNER)["state"] == "done"


def test_exhausted_close_retries_escalate_into_the_run_and_the_board(monkeypatch):
    s = Session(Worker("w1"))
    item = bridge.claim_for_worker(s, "w1")
    real_close = store.close
    attempts = {"n": 0}

    def close(item_id, actor, state, reason, **kw):
        if actor == "coordinator":
            return real_close(item_id, actor, state, reason, **kw)  # the escalation itself gets through
        attempts["n"] += 1
        raise store.WorkItemError("work item write failed: disk I/O error") from OSError("io")
    monkeypatch.setattr(store, "close", close)
    assert bridge.close_for_worker(s, "w1", BLOCK.format(next="none")) is None
    assert attempts["n"] == bridge.RETRY_ATTEMPTS
    ev = events(s)
    assert len(ev) == 1 and ev[0]["type"] == "work_item_error" and ev[0]["event_type"] == "error"
    assert ev[0]["worker_id"] == "w1" and "fix the bug" in ev[0]["content"] and "disk I/O" in ev[0]["content"]
    assert s.work_item_errors[0]["what"] == "close" and s.workers["w1"].work_item_error
    it = store.get_item(item, OWNER)
    assert it["state"] == "escalated" and it["closure_reason"].startswith("escalated: tracking failed: close")


def test_rule_violation_is_not_retried_and_escalates(monkeypatch):
    s = Session(Worker("w1"))
    calls = _flaky(monkeypatch, "create", 99, exc=store.WorkItemError("unknown origin 'x'"))
    assert bridge.claim_for_worker(s, "w1") is None
    assert calls["n"] == 1
    assert [e["type"] for e in events(s)] == ["work_item_error"]


def test_store_down_escalates_through_the_run_even_when_the_board_cannot_be_written(monkeypatch, caplog):
    s = Session(Worker("w1"))
    monkeypatch.setattr(store, "create", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down")))
    assert bridge.claim_for_worker(s, "w1") is None
    assert bridge.close_for_worker(s, "w1", BLOCK.format(next="none")) is None
    assert "db down" in caplog.text
    assert len(events(s)) == 1 and s.work_item_errors[0]["attempts"] == bridge.RETRY_ATTEMPTS


def test_reconcile_marks_runs_with_open_items_resumable_and_leaves_others_failed():
    swarm_run_store.init_table()
    now = int(time.time())
    swarm_run_store.create_run(RUN, "chat", OWNER, "t", "codebase", now)
    swarm_run_store.create_run("coord-plain", "chat", OWNER, "t", "codebase", now)
    bridge.claim_for_worker(Session(Worker("w1")), "w1")
    store.recover_on_startup()
    assert swarm_run_store.reconcile_stale_runs() == 2
    resumable = swarm_run_store.get_run(RUN, OWNER)
    assert resumable["status"] == "needs_input" and "1 open work items can resume" in resumable["error"]
    assert swarm_run_store.get_run("coord-plain", OWNER)["status"] == "failed"
