"""B8: objection channel and verifier veto."""
from __future__ import annotations

import queue
import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from coordination import veto  # noqa: E402
from coordination import work_item_bridge as bridge  # noqa: E402
from work_items import store  # noqa: E402

BLOCK = "CHANGED: a.py\nEVIDENCE: pytest ok\nNOT CHECKED: none\nUNCERTAINTY: none\nNEXT: none\n"


# -- parsing ---------------------------------------------------------------------------------------------------

def test_objection_is_parsed_from_the_return_block_and_can_span_lines():
    text = BLOCK + "OBJECTION: the task deletes the users table\nwithout a backup.\n\nVERDICT: n/a"
    assert veto.parse_objection(text) == "the task deletes the users table without a backup."


@pytest.mark.parametrize("text", [BLOCK, BLOCK + "OBJECTION: none", BLOCK + "**OBJECTION:** n/a", ""])
def test_no_objection(text):
    assert veto.parse_objection(text) is None


def test_bold_label_and_last_objection_wins():
    assert veto.parse_objection("**OBJECTION:** first\n\nOBJECTION: second") == "second"


def test_decide_escalates_without_a_replanner_and_says_so():
    action, narration = veto.decide_objection("unsafe step")
    assert action == veto.ESCALATE and "asking you" in narration and "unsafe step" in narration
    assert veto.decide_objection("x", can_replan=True)[0] == veto.REPLAN


# -- veto ------------------------------------------------------------------------------------------------------

def test_fail_with_high_confidence_still_fails_the_run():
    status, error = veto.run_outcome("Looks great overall.\nVERDICT: FAIL\n", synthesis_confidence=0.97)
    assert status == "failed" and "does not override" in error


def test_pass_completes_and_the_last_verdict_counts():
    assert veto.run_outcome("VERDICT: FAIL\n...after repair...\nVERDICT: PASS", 0.5) == ("completed", None)
    assert veto.verifier_verdict("**VERDICT:** INCONCLUSIVE") == "INCONCLUSIVE"
    assert veto.verifier_verdict("no verdict here") is None


def test_objection_leaves_the_run_waiting_but_fail_takes_precedence():
    assert veto.run_outcome("VERDICT: PASS", 0.9, objections=1)[0] == "needs_input"
    assert veto.run_outcome("VERDICT: FAIL", 0.9, objections=1)[0] == "failed"


# -- executor bridge -------------------------------------------------------------------------------------------

class Worker:
    def __init__(self, wid):
        self.worker_id, self.role, self.task = wid, "coder", "migrate the schema"
        self.work_item_id = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, *workers):
        self.coordination_id, self.owner_id = "coord-b8", "alice"
        self.workers = {w.worker_id: w for w in workers}
        self.cancel_flag = threading.Event()
        self.file_change_queue = queue.Queue()

    def is_cancelled(self):
        return False


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()


def test_objection_escalates_the_item_emits_an_event_and_is_recorded(db):
    s = Session(Worker("w1"))
    item = bridge.claim_for_worker(s, "w1")
    result = BLOCK + "OBJECTION: dropping the column loses customer data"
    assert bridge.handle_objection(s, "w1", result) == "dropping the column loses customer data"
    assert bridge.close_for_worker(s, "w1", result) == "escalated"
    it = store.get_item(item, "alice")
    assert it["closure_reason"] == "escalated: objection to user: dropping the column loses customer data"
    ev = s.file_change_queue.get_nowait()
    assert ev["type"] == "objection" and ev["action"] == "escalate" and ev["worker_id"] == "w1"
    assert len(s.objections) == 1


def test_a_failed_result_never_counts_as_an_objection(db):
    s = Session(Worker("w1"))
    bridge.claim_for_worker(s, "w1")
    assert bridge.handle_objection(s, "w1", "ERROR: OBJECTION: x") is None
    assert s.file_change_queue.empty()


def test_a_retry_clears_the_previous_objection(db):
    s = Session(Worker("w1"))
    bridge.claim_for_worker(s, "w1")
    bridge.handle_objection(s, "w1", BLOCK + "OBJECTION: bad plan")
    bridge.close_for_worker(s, "w1", BLOCK + "OBJECTION: bad plan")
    bridge.claim_for_worker(s, "w1")  # the coordinator re-dispatches after the user answered
    assert bridge.close_for_worker(s, "w1", BLOCK) == "done"


def test_return_block_spec_offers_the_objection_field():
    from prompts.role_contracts import RETURN_BLOCK_SPEC
    assert "OBJECTION (optional" in RETURN_BLOCK_SPEC
