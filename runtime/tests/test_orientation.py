"""B7: orientation and re-entry preamble."""
from __future__ import annotations

import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from coordination import orientation  # noqa: E402
from coordination import work_item_bridge as bridge  # noqa: E402
from work_items import store  # noqa: E402

BLOCK = "CHANGED: login.py: form posts to /login\nEVIDENCE: pytest ok\nNOT CHECKED: CSRF\nUNCERTAINTY: none\nNEXT: none\n"


class Worker:
    def __init__(self, wid):
        self.worker_id, self.role, self.task = wid, "coder", "Build the login form"
        self.work_item_id = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, *workers):
        self.coordination_id, self.owner_id = "coord-b7", "alice"
        self.workers = {w.worker_id: w for w in workers}
        self.recovery_contract = {"user_input": "Add OAuth login to the app"}

    def is_cancelled(self):
        return False


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()


def test_first_attempt_preamble_names_the_item_goal_and_rule():
    s = Session(Worker("w1"))
    item = bridge.claim_for_worker(s, "w1")
    text = orientation.preamble_for(s, "w1")
    assert text.startswith("## Orientation")
    assert "Run goal: Add OAuth login to the app" in text and f"item {item}" in text
    assert "This is the first attempt" in text and orientation.RULE in text


def test_a_retried_item_shows_the_prior_attempt_and_how_it_ended():
    s = Session(Worker("w1"))
    bridge.claim_for_worker(s, "w1")
    bridge.close_for_worker(s, "w1", "ERROR: model timed out")  # released back to open
    bridge.claim_for_worker(s, "w1")  # the retry re-claims the same item
    text = orientation.preamble_for(s, "w1")
    assert "Earlier attempts" in text and "claimed → open by w1 (released)" in text
    assert "first attempt" not in text


def test_a_continuation_shows_the_finished_ancestor_and_its_result_block():
    s = Session(Worker("w1"))
    bridge.claim_for_worker(s, "w1")
    bridge.close_for_worker(s, "w1", BLOCK)  # done
    bridge.claim_for_worker(s, "w1")  # re-dispatch: a child item continues the work
    text = orientation.preamble_for(s, "w1")
    assert "claimed → done by w1 (completed)" in text
    assert "reported CHANGED: login.py: form posts to /login" in text and "NOT CHECKED: CSRF" in text


def test_no_item_means_no_preamble_and_errors_never_raise(monkeypatch):
    s = Session(Worker("w1"))
    assert orientation.preamble_for(s, "w1") == ""
    s.workers["w1"].work_item_id = "x"
    monkeypatch.setattr(store, "get_item", lambda *a: (_ for _ in ()).throw(RuntimeError("db down")))
    assert orientation.preamble_for(s, "w1") == ""


def test_preamble_snapshot():
    item = {"item_id": "i2", "title": "Build the login form", "destination": "coder", "parent_id": "i1"}
    chain = [
        {"item_id": "i1", "title": "Build the login form", "result_block": {"CHANGED": "form.py", "NOT CHECKED": "CSRF", "NEXT": "none"},
         "transitions": [{"from_state": None, "to_state": "open", "actor": "coordinator", "reason": "created (decomposer)"},
                         {"from_state": "open", "to_state": "claimed", "actor": "w1", "reason": "claimed"},
                         {"from_state": "claimed", "to_state": "done", "actor": "w1", "reason": "completed"}]},
        {**item, "transitions": [{"from_state": None, "to_state": "open", "actor": "coordinator", "reason": "created (decomposer)"}]},
    ]
    assert orientation.build_preamble(item, chain, "Add OAuth login") == (
        "## Orientation\n"
        "Run goal: Add OAuth login\n"
        "Your work item: Build the login form (item i2, owner coder)\n"
        "Earlier attempts at this work (oldest first):\n"
        "- Build the login form: claimed → done by w1 (completed)\n"
        "  · reported CHANGED: form.py | NOT CHECKED: CSRF | NEXT: none\n"
        f"{orientation.RULE}\n"
        "Lessons from earlier work in your role, if any, follow in the guidance below."
    )
