"""F2/F3: a verifier PASS is a candidate; only a judgment (user or judge agent) accepts or rejects it."""
from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_store  # noqa: E402
from coordination import judgment  # noqa: E402
from dev_harness import decision_judge  # noqa: E402
from work_items import proofs  # noqa: E402
from work_items.models import WorkItemError  # noqa: E402

RUN, OWNER = "coord-f3", "alice"
PASS = "VERDICT: PASS\nChecked with call_abc and read-3."


@pytest.fixture(autouse=True)
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("MEMEX_JUDGE_POLICY", raising=False)
    swarm_run_store.init_table()
    proofs.init_table()
    swarm_run_store.create_run(RUN, "chat", OWNER, "t", "codebase", int(time.time()))


def _awaiting():
    pid = judgment.emit_candidate(OWNER, RUN, PASS)
    status = judgment.final_status("completed", pid)
    swarm_run_store.finish_run(RUN, status=status, workers_total=3, workers_completed=3, summary="did it")
    return pid, status


def test_a_pass_is_a_candidate_and_the_run_awaits_judgment():
    pid, status = _awaiting()
    assert status == "awaiting_judgment"
    assert proofs.acceptance_state(pid, OWNER) == "candidate"
    assert judgment.emit_candidate(OWNER, RUN, "VERDICT: FAIL") is None
    assert judgment.final_status("completed", None) == "completed"
    assert judgment.final_status("failed", pid) == "failed"


def test_accept_completes_the_run_and_keeps_its_counts():
    pid, _ = _awaiting()
    out = judgment.record_judgment(OWNER, pid, "accept", judged_by="user", judge_id="user:alice")
    run = swarm_run_store.get_run(RUN, OWNER)
    assert out["run_status"] == "completed" and run["status"] == "completed"
    assert run["workers_total"] == 3 and run["summary"] == "did it"
    assert proofs.acceptance_state(pid, OWNER) == "accepted"


def test_reject_fails_the_run_and_a_proof_is_judged_once():
    pid, _ = _awaiting()
    judgment.record_judgment(OWNER, pid, "reject", judged_by="user", judge_id="user:alice", evidence="tests missing")
    run = swarm_run_store.get_run(RUN, OWNER)
    assert run["status"] == "failed" and "Rejected by you: tests missing" in run["error"]
    with pytest.raises(WorkItemError):
        judgment.record_judgment(OWNER, pid, "accept", judged_by="user", judge_id="user:alice")


def test_policy_defaults_to_user_and_env_overrides(monkeypatch):
    assert judgment.judge_policy("code") in judgment.POLICIES
    monkeypatch.setenv("MEMEX_JUDGE_POLICY", "judge_agent")
    assert judgment.judge_policy("code") == "judge_agent"
    monkeypatch.setenv("MEMEX_JUDGE_POLICY", "auto_accept")  # not a policy: ignored
    assert judgment.judge_policy(None) != "auto_accept"


def test_judge_agent_records_its_decision(monkeypatch):
    pid, _ = _awaiting()
    monkeypatch.setattr(decision_judge, "configured", lambda: ("http://judge", "m"))
    monkeypatch.setattr(decision_judge, "judge_acceptance", lambda *a, **k: ("accept", 0.9, ["call_abc"]))
    assert judgment.judge_with_agent(OWNER, pid, "goal", PASS) == "accept"
    j = proofs.latest_judgment(pid, OWNER)
    assert j["judged_by"] == "judge_agent" and "call_abc" in (j["evidence"] or "")


def test_judge_agent_unconfigured_or_unsure_leaves_it_to_the_user(monkeypatch):
    pid, _ = _awaiting()
    monkeypatch.setattr(decision_judge, "configured", lambda: None)
    assert judgment.judge_with_agent(OWNER, pid, "goal", PASS) == "needs_user"
    monkeypatch.setattr(decision_judge, "configured", lambda: ("http://judge", "m"))
    monkeypatch.setattr(decision_judge, "judge_acceptance", lambda *a, **k: ("needs_user", 0.6, []))
    assert judgment.judge_with_agent(OWNER, pid, "goal", PASS) == "needs_user"

    def boom(*a, **k):
        raise ValueError("decision model chose an unknown option 'yes'")
    monkeypatch.setattr(decision_judge, "judge_acceptance", boom)
    assert judgment.judge_with_agent(OWNER, pid, "goal", PASS) == "needs_user"
    assert proofs.acceptance_state(pid, OWNER) == "candidate"


def test_an_off_menu_verdict_is_impossible():
    ids = ["call_abc"]
    assert decision_judge.acceptance_from_response({"answers": {"acceptance": {"choice": "reject"}}}, ids)[0] == "reject"
    with pytest.raises(ValueError):
        decision_judge.acceptance_from_response({"answers": {"acceptance": {"choice": "looks good"}}}, ids)
    probs = {"answers": {"acceptance": {"probabilities": {"accept": 0.2, "needs_user": 0.7, "ship_it": 0.99}}}}
    assert decision_judge.acceptance_from_response(probs, ids)[0] == "needs_user"
    req = decision_judge.build_acceptance_request("m", "goal", PASS, ids)
    assert set(req["questions"]["acceptance"]["criteria"]) == {"accept", "reject", "needs_user"}


def test_routes_list_and_judge(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from work_items.routes import router
    pid, _ = _awaiting()
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    h = {"X-authentik-uid": OWNER}
    got = client.get(f"/api/v1/work-items/runs/{RUN}/proofs", headers=h).json()
    assert got["proofs"][0]["acceptance"] == "candidate"
    url = f"/api/v1/work-items/proofs/{pid}/judgment"
    assert client.post(url, json={"verdict": "maybe"}, headers=h).status_code in (400, 422)
    assert client.post("/api/v1/work-items/proofs/nope/judgment", json={"verdict": "accept"}, headers=h).status_code == 404
    assert client.post(url, json={"verdict": "accept"}, headers={"X-authentik-uid": "bob"}).status_code == 404
    assert client.post(url, json={"verdict": "accept"}, headers=h).json()["run_status"] == "completed"
    assert client.post(url, json={"verdict": "reject"}, headers=h).status_code == 409
