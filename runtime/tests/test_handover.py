"""E3: a fresh worker takes over the outgoing worker's work item, with a recap."""
from __future__ import annotations

import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from coordination import orientation  # noqa: E402
from coordination import work_item_bridge as bridge  # noqa: E402
from coordination.handover import handover, recap_from  # noqa: E402
from work_items import store  # noqa: E402
from work_items.models import WorkItemError  # noqa: E402

BLOCK = ("CHANGED: auth.py: added the token check\nEVIDENCE: pytest -k auth\nNOT CHECKED: refresh tokens\n"
         "UNCERTAINTY: the provider's clock skew\nNEXT: wire the refresh endpoint\n")


class Worker:
    def __init__(self, wid, role="coder"):
        self.worker_id, self.role, self.task = wid, role, "Add token auth"
        self.work_item_id = None
        self.result = None
        self.error = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, *workers):
        self.coordination_id, self.owner_id = "coord-e3", "alice"
        self.workers = {w.worker_id: w for w in workers}
        self.recovery_contract = {"user_input": "Add token auth"}

    def is_cancelled(self):
        return False


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()


def test_after_a_failed_step_the_retry_worker_continues_the_same_item():
    old, new = Worker("w1"), Worker("w2")
    s = Session(old, new)
    item = bridge.claim_for_worker(s, "w1")
    old.error = "model call timed out after 300s"
    bridge.close_for_worker(s, "w1", "ERROR: model call timed out after 300s")  # released to open
    assert handover(s, "w1", "w2") == item
    assert bridge.claim_for_worker(s, "w2") == item
    bridge.close_for_worker(s, "w2", BLOCK)
    assert len(store.list_items("coord-e3", "alice")) == 1, "no orphaned second item"
    history = [(t["actor"], t["reason"]) for t in store.transitions(item, "alice")]
    assert ("w1", "claimed") in history and ("w2", "claimed") in history
    assert ("coordinator", "handover:w1->w2") in history
    assert store.get_item(item, "alice")["state"] == "done"


def test_the_new_workers_preamble_contains_the_recap():
    old, new = Worker("w1"), Worker("w2")
    s = Session(old, new)
    bridge.claim_for_worker(s, "w1")
    old.result = "Partial work.\n" + BLOCK
    handover(s, "w1", "w2")  # w1 still holds the claim: handover releases it
    bridge.claim_for_worker(s, "w2")
    text = orientation.preamble_for(s, "w2")
    assert "Handed over from w1 to w2. Recap from w1:" in text
    assert "## Next step" in text and "wire the refresh endpoint" in text
    assert "refresh tokens" in text


def test_recap_uses_the_workers_own_restore_map_when_it_wrote_one():
    from dev_harness.compaction import SECTIONS
    w = Worker("w1")
    w.result = "\n".join(f"## {title}\nmine: {key}" for key, title in SECTIONS)
    assert "mine: next_step" in recap_from(w)
    w.result, w.error = "", "permission denied writing /etc/hosts"
    assert "Why the last attempt failed: permission denied" in recap_from(w)


def test_finished_items_are_not_handed_over():
    old, new = Worker("w1"), Worker("w2")
    s = Session(old, new)
    bridge.claim_for_worker(s, "w1")
    bridge.close_for_worker(s, "w1", BLOCK)  # done
    assert handover(s, "w1", "w2") is None and new.work_item_id is None


def test_handover_never_raises_and_store_rejects_a_bad_note():
    s = Session(Worker("w1"), Worker("w2"))
    assert handover(s, "w1", "w2") is None  # no item: nothing to hand over
    item = store.create("coord-e3", "alice", title="t", body="", destination="coder")
    with pytest.raises(WorkItemError):
        store.record_handover(item, "w1", "w2", "  ")
    with pytest.raises(WorkItemError):
        store.record_handover(item, "expert:x", "w2", "recap")
