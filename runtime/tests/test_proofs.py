"""Proof / judgment tests (plan F1, S3)."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

from work_items import proofs, store  # noqa: E402
from work_items.models import WorkItemError  # noqa: E402

OWNER = "alice"


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    proofs.init_table()


@pytest.fixture
def item():
    return store.create("run-1", OWNER, title="t", body="b", destination="coder")


def mk(item, **kw):
    args = dict(artifact_type="test", verdict="pass", created_by="coder-spec", item_id=item, candidate_sha="abc123",
                evidence_path="out/test.log")
    args.update(kw)
    return proofs.create_proof(OWNER, **args)


def test_create_and_read_proof(item):
    p = mk(item)
    got = proofs.get_proof(p, OWNER)
    assert got["artifact_type"] == "test" and got["candidate_sha"] == "abc123" and got["coordination_id"] == "run-1"
    assert [x["proof_id"] for x in proofs.list_proofs(OWNER, item_id=item)] == [p]
    assert [x["proof_id"] for x in proofs.list_proofs(OWNER, coordination_id="run-1")] == [p]


def test_proof_for_run_without_item():
    p = proofs.create_proof(OWNER, coordination_id="run-9", artifact_type="screenshot", verdict="pass", created_by="qa")
    assert proofs.get_proof(p, OWNER)["item_id"] is None


@pytest.mark.parametrize("kw", [dict(artifact_type="vibes"), dict(verdict="great"), dict(created_by=""),
                                dict(item_id=None), dict(coordination_id="run-1")])
def test_invalid_proofs_rejected(item, kw):
    with pytest.raises(WorkItemError):
        mk(item, **kw)


def test_proof_for_unknown_or_foreign_item_rejected(item):
    with pytest.raises(WorkItemError):
        mk("nope")
    with pytest.raises(WorkItemError):
        proofs.create_proof("mallory", artifact_type="test", verdict="pass", created_by="x", item_id=item)


def test_judgment_requires_existing_proof():
    with pytest.raises(WorkItemError):
        proofs.judge("missing", OWNER, verdict="accept", judged_by="user", judge_id="alice")


def test_author_cannot_judge_own_proof(item):
    p = mk(item, created_by="judge-spec")
    with pytest.raises(WorkItemError):
        proofs.judge(p, OWNER, verdict="accept", judged_by="judge_agent", judge_id="judge-spec")
    assert proofs.acceptance_state(p, OWNER) == "candidate"
    proofs.judge(p, OWNER, verdict="accept", judged_by="judge_agent", judge_id="other-judge")
    assert proofs.acceptance_state(p, OWNER) == "accepted"


def test_user_can_judge_and_reject(item):
    p = mk(item)
    proofs.judge(p, OWNER, verdict="reject", judged_by="user", judge_id="alice", evidence="flaky")
    j = proofs.latest_judgment(p, OWNER)
    assert j["verdict"] == "reject" and j["evidence"] == "flaky" and j["judged_by"] == "user"
    assert proofs.acceptance_state(p, OWNER) == "rejected"


def test_no_auto_accept(item):
    p = mk(item, verdict="pass")          # a passing proof is still only a candidate
    assert proofs.acceptance_state(p, OWNER) == "candidate"
    assert proofs.latest_judgment(p, OWNER) is None
    # closing the work item as done is not acceptance either
    store.claim(item, "w1")
    store.close(item, "w1", "done", "completed", result_block={f: "x" for f in
                ("CHANGED", "EVIDENCE", "NOT CHECKED", "UNCERTAINTY", "NEXT")})
    assert proofs.acceptance_state(p, OWNER) == "candidate"


@pytest.mark.parametrize("kw", [dict(verdict="maybe"), dict(judged_by="robot"), dict(judge_id=" ")])
def test_invalid_judgments_rejected(item, kw):
    p = mk(item)
    args = dict(verdict="accept", judged_by="user", judge_id="alice")
    args.update(kw)
    with pytest.raises(WorkItemError):
        proofs.judge(p, OWNER, **args)


def test_proof_judged_once(item):
    p = mk(item)
    proofs.judge(p, OWNER, verdict="accept", judged_by="user", judge_id="alice")
    with pytest.raises(WorkItemError):
        proofs.judge(p, OWNER, verdict="reject", judged_by="user", judge_id="alice")


def test_owner_isolation(item):
    p = mk(item)
    assert proofs.get_proof(p, "mallory") is None
    assert proofs.list_proofs("mallory", item_id=item) == []
    with pytest.raises(WorkItemError):
        proofs.judge(p, "mallory", verdict="accept", judged_by="user", judge_id="mallory")
