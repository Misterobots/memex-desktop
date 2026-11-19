"""C3: Gauntlet handoffs, checkpoints and promote_todo folded into work items (WORK_ITEMS.md sections 6, 10)."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from coordination.checkpoint_store import recovery_view  # noqa: E402
from coordination.devharness_worker import _exec_promote_todo, _promoter  # noqa: E402
from work_items import gauntlet, store  # noqa: E402

OWNER = "alice"


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()
    gauntlet.init_table()
    yield


def packet(pid="h1", status="ready", **kw):
    return {"id": pid, "status": status, "goal": "Build the login page", "qualityBar": "Passes the a11y audit",
            "role": "coordinator", "phase": "build", "runId": kw.pop("runId", "coord-g1"), "completed": [],
            "pending": ["critic pass"], "deficits": [], "nextAction": "Answer: which auth provider?", **kw}


def item_for(pid, owner=OWNER):
    return store.get_item(gauntlet.linked_item(owner, pid), owner)


# -- migration -------------------------------------------------------------------------------------------------

def test_old_jsonl_handoffs_migrate_with_mapped_states_and_terminal_ones_skipped():
    packets = [packet("r", "ready"), packet("a", "accepted"), packet("n", "needs_input"), packet("b", "blocked"),
               packet("c", "completed"), packet("x", "cancelled")]
    out = gauntlet.import_handoffs(OWNER, packets)
    assert sorted(out["migrated"]) == ["a", "b", "n", "r"] and sorted(out["skipped"]) == ["c", "x"]
    assert {pid: item_for(pid)["state"] for pid in "rabn"} == {"r": "open", "a": "claimed", "b": "blocked", "n": "blocked"}
    assert all(item_for(pid)["origin"] == "gauntlet_migration" for pid in "rabn")
    n = item_for("n")
    assert n["coordination_id"] == "coord-g1" and "Passes the a11y audit" in n["body"]
    assert n["blocked_on"] == "user:Answer: which auth provider?"


def test_migration_is_idempotent_on_the_second_start():
    gauntlet.import_handoffs(OWNER, [packet("r"), packet("n", "needs_input")])
    before = store.list_items("coord-g1", OWNER)
    out = gauntlet.import_handoffs(OWNER, [packet("r"), packet("n", "needs_input")])
    assert out["migrated"] == {} and sorted(out["already"]) == ["n", "r"]
    assert store.list_items("coord-g1", OWNER) == before


def test_a_bad_packet_fails_alone_and_the_rest_migrate():
    out = gauntlet.import_handoffs(OWNER, [packet("ok"), {"id": "bad", "status": "weird", "goal": "x"}])
    assert list(out["migrated"]) == ["ok"] and "bad" in out["failed"]


def test_migration_is_owner_scoped():
    gauntlet.import_handoffs(OWNER, [packet("r")])
    assert gauntlet.linked_item("bob", "r") is None
    assert store.list_items("coord-g1", "bob") == []


# -- resume from a migrated handoff ----------------------------------------------------------------------------

def test_resume_from_a_migrated_handoff_reclaims_and_completes_the_same_item():
    gauntlet.import_handoffs(OWNER, [packet("n", "needs_input")])
    item_id = gauntlet.linked_item(OWNER, "n")
    assert gauntlet.sync_handoff(OWNER, packet("n", "accepted")) == item_id  # the desktop's resume()
    assert item_for("n")["state"] == "claimed"
    done = packet("n", "completed", completed=["login page", "critic pass"], pending=[])
    assert gauntlet.sync_handoff(OWNER, done) == item_id
    it = item_for("n")
    assert it["state"] == "done" and it["result_block"]["CHANGED"] == "login page; critic pass"
    reasons = [t["reason"] for t in store.transitions(item_id, OWNER)]
    assert reasons[:2] == ["created (gauntlet_migration)", "claimed"] and reasons[-1] == "completed"


def test_cancelled_then_continued_handoff_gets_a_child_item():
    gauntlet.sync_handoff(OWNER, packet("h", "accepted"))
    first = gauntlet.linked_item(OWNER, "h")
    gauntlet.sync_handoff(OWNER, packet("h", "cancelled"))
    assert store.get_item(first, OWNER)["state"] == "canceled"
    second = gauntlet.sync_handoff(OWNER, packet("h", "accepted"))
    assert second != first and store.get_item(second, OWNER)["parent_id"] == first
    assert item_for("h")["state"] == "claimed"


def test_accepted_back_to_ready_releases():
    gauntlet.sync_handoff(OWNER, packet("h", "accepted"))
    gauntlet.sync_handoff(OWNER, packet("h", "ready"))
    assert item_for("h")["state"] == "open"


def test_routes_require_an_owner_and_round_trip(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from work_items.routes import router
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    assert client.post("/api/v1/work-items/gauntlet/import", json={"packets": []}).status_code == 401
    h = {"X-authentik-uid": OWNER}
    assert client.post("/api/v1/work-items/gauntlet/import", json={"packets": [packet("r")]}, headers=h).json()["migrated"]
    assert client.post("/api/v1/work-items/gauntlet/sync", json={"packet": packet("r", "accepted")}, headers=h).status_code == 200
    got = client.get("/api/v1/work-items/gauntlet/r", headers=h).json()
    assert got["item"]["state"] == "claimed" and len(got["transitions"]) == 2
    assert client.get("/api/v1/work-items/gauntlet/r", headers={"X-authentik-uid": "bob"}).status_code == 404


# -- checkpoints -----------------------------------------------------------------------------------------------

def test_recovery_view_lists_open_item_ids_and_tolerates_old_checkpoints():
    assert recovery_view({"workers": [], "open_item_ids": ["i1"]})["open_item_ids"] == ["i1"]
    assert recovery_view({"workers": []})["open_item_ids"] == []


def test_session_checkpoint_records_only_non_terminal_items(monkeypatch, tmp_path):
    from coordination.session import CoordinatorSession
    monkeypatch.setattr("coordination.session.SCRATCHPAD_ROOT", tmp_path)
    session = CoordinatorSession("chat", owner_id=OWNER, coordination_id="coord-ck")
    a, b = session.register_worker("coder", "one", "build"), session.register_worker("coder", "two", "build")
    for wid in (a, b):
        session.workers[wid].work_item_id = store.create("coord-ck", OWNER, title=wid, body="", destination="coder")
    store.claim(session.workers[b].work_item_id, b)
    store.close(session.workers[b].work_item_id, b, "done", "completed",
                result_block={k: "x" for k in ("CHANGED", "EVIDENCE", "NOT CHECKED", "UNCERTAINTY", "NEXT")})
    assert session._open_item_ids() == [session.workers[a].work_item_id]


# -- promote_todo ----------------------------------------------------------------------------------------------

class _S:
    coordination_id, owner_id = "coord-p", OWNER


def test_promote_todo_creates_a_promoted_item_for_the_destination():
    todos = [{"content": "write tests", "status": "pending"}, {"content": "update the docs", "status": "pending"}]
    out = _exec_promote_todo({"index": 1, "destination": "Tester"}, todos, _promoter(_S()), "coder")
    assert "Promoted todo 1" in out
    [item] = store.list_items("coord-p", OWNER)
    assert (item["title"], item["destination"], item["origin"]) == ("update the docs", "tester", "promoted_todo")


def test_promote_todo_defaults_to_the_workers_role_and_rejects_bad_input():
    promote = _promoter(_S())
    assert "Promoted" in _exec_promote_todo({"index": 0}, [{"content": "a"}], promote, "coder")
    assert store.list_items("coord-p", OWNER)[0]["destination"] == "coder"
    assert _exec_promote_todo({"index": 5}, [{"content": "a"}], promote, "coder").startswith("ERROR: no todo")
    assert _exec_promote_todo({"index": "x"}, [], promote, "coder").startswith("ERROR")
    assert "coordinated run" in _exec_promote_todo({"index": 0}, [{"content": "a"}], None, "coder")
