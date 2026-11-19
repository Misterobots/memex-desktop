"""Work-item store tests (docs/specs/WORK_ITEMS.md section 10, store-level cases)."""
from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))

import swarm_run_event_store  # noqa: E402
from work_items import models, store  # noqa: E402
from work_items.models import WorkItemError  # noqa: E402

OWNER, RUN = "alice", "run-1"
RB = {"CHANGED": "a.py: fix", "EVIDENCE": "pytest ok", "NOT CHECKED": "none", "UNCERTAINTY": "none", "NEXT": "none"}


@pytest.fixture(autouse=True)
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()
    yield


def new(title="t", **kw):
    return store.create(RUN, OWNER, title=title, body="do it", destination="coder", **kw)


def state(i):
    return store.get_item(i, OWNER)["state"]


def claimed(worker="w1"):
    i = new()
    assert store.claim(i, worker)
    return i


# -- transition table ------------------------------------------------------------------------------------------

def _drive(item, frm):
    """Put a fresh item into ``frm``; returns the claiming worker id."""
    if frm in ("claimed", "blocked"):
        assert store.claim(item, "w1")
    if frm == "blocked":
        store.block(item, "w1", user_decision="which db?")


@pytest.mark.parametrize("frm,to", sorted(models.TRANSITIONS))
def test_every_legal_transition_succeeds(frm, to):
    i = new()
    _drive(i, frm)
    actor = sorted(models.TRANSITIONS[(frm, to)])[0]
    actor = "w1" if actor == "worker" else actor
    if to == "open" and frm == "claimed":
        store.release(i, "w1") if actor == "w1" else store.release(i, "w1", lost=True)
    elif to == "open":
        store.unblock(i, actor)
    elif to == "claimed":
        assert store.claim(i, actor)
    elif to == "blocked":
        store.block(i, actor, user_decision="d")
    elif to == "handed_off":
        store.handoff(i, actor, title="n", body="b", destination="qa")
    elif to == "done":
        store.close(i, actor, "done", "completed", result_block=RB)
    else:
        reason = {"denied": "denied:no", "canceled": "canceled:no", "superseded": "superseded_by:x",
                  "escalated": "escalated:user"}[to]
        store.close(i, actor, to, reason)
    assert state(i) == to
    last = store.transitions(i, OWNER)[-1]
    assert (last["from_state"], last["to_state"]) == (frm, to)


@pytest.mark.parametrize("frm", ["open", "claimed", "blocked"])
def test_every_illegal_transition_raises(frm):
    for to in models.STATES:
        if (frm, to) in models.TRANSITIONS or to == frm:
            continue
        for actor in ("w1", "coordinator", "user", "runtime"):
            with pytest.raises(WorkItemError):
                store._check(frm, to, actor)


def test_wrong_actor_kind_rejected():
    i = new()
    with pytest.raises(WorkItemError):
        store.claim(i, "coordinator")           # only workers claim
    store.claim(i, "w1")
    with pytest.raises(WorkItemError):
        store.close(i, "w1", "denied", "denied:x")   # workers can't deny


@pytest.mark.parametrize("terminal", ["done", "denied", "canceled", "superseded", "escalated", "handed_off"])
def test_terminal_items_never_change(terminal):
    i = new()
    if terminal in ("done", "escalated", "handed_off"):
        store.claim(i, "w1")
    if terminal == "done":
        store.close(i, "w1", "done", "completed", result_block=RB)
    elif terminal == "handed_off":
        store.handoff(i, "w1", title="n", body="b", destination="qa")
    elif terminal == "escalated":
        store.close(i, "w1", "escalated", "escalated:user")
    else:
        store.close(i, "coordinator", terminal, {"denied": "denied:x", "canceled": "canceled:x",
                                                 "superseded": "superseded_by:y"}[terminal])
    for fn in (lambda: store.release(i, "w1", lost=True), lambda: store.unblock(i, "user"),
               lambda: store.close(i, "coordinator", "canceled", "canceled:again")):
        with pytest.raises(WorkItemError):
            fn()
    assert state(i) == terminal


# -- closure reasons / result block / experts --------------------------------------------------------------------

@pytest.mark.parametrize("state_,reason", [("denied", ""), ("denied", "  "), ("denied", "denied:"), ("canceled", "nope"),
                                           ("superseded", "superseded_by:"), ("escalated", "whatever"),
                                           ("done", "finished")])
def test_missing_or_malformed_closure_reason_rejected(state_, reason):
    i = claimed()
    with pytest.raises(WorkItemError):
        store.close(i, "w1" if state_ in ("done", "escalated") else "coordinator", state_, reason, result_block=RB if state_ == "done" else None)
    assert state(i) == "claimed"


def test_done_requires_structured_result_block():
    i = claimed()
    for bad in (None, {}, "text", {**RB, "NEXT": ""}, {k: v for k, v in RB.items() if k != "EVIDENCE"}):
        with pytest.raises(WorkItemError):
            store.close(i, "w1", "done", "completed", result_block=bad)
    store.close(i, "w1", "done", "completed", result_block=RB)
    item = store.get_item(i, OWNER)
    assert item["result_block"] == RB and item["closure_reason"] == "completed"


def test_only_claimer_completes():
    i = claimed("w1")
    with pytest.raises(WorkItemError):
        store.close(i, "w2", "done", "completed", result_block=RB)


@pytest.mark.parametrize("actor", ["expert", "expert:security", "Expert-1"])
def test_expert_actor_rejected_everywhere(actor):
    i = new()
    with pytest.raises(WorkItemError):
        store.create(RUN, OWNER, title="x", body="b", destination="d", actor=actor)
    with pytest.raises(WorkItemError):
        store.claim(i, actor)
    with pytest.raises(WorkItemError):
        store.close(i, actor, "canceled", "canceled:x")
    assert state(i) == "open"


# -- claim / handoff ---------------------------------------------------------------------------------------------

def test_concurrent_claim_has_one_winner():
    i = new()
    results, barrier = [], threading.Barrier(8)

    def go(n):
        barrier.wait()
        results.append(store.claim(i, f"w{n}"))

    ts = [threading.Thread(target=go, args=(n,)) for n in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert results.count(True) == 1 and results.count(False) == 7
    item = store.get_item(i, OWNER)
    assert item["state"] == "claimed" and item["claimed_by"].startswith("w")
    assert len([t for t in store.transitions(i, OWNER) if t["to_state"] == "claimed"]) == 1


def test_claim_unknown_item_raises():
    with pytest.raises(WorkItemError):
        store.claim("nope", "w1")


def test_handoff_creates_successor_atomically():
    i = claimed()
    new_id = store.handoff(i, "w1", title="review", body="please review", destination="reviewer", note="recap")
    src, dst = store.get_item(i, OWNER), store.get_item(new_id, OWNER)
    assert src["state"] == "handed_off" and src["closure_reason"] == f"handed_off_to:{new_id}"
    assert dst["state"] == "open" and dst["origin"] == "handoff" and dst["parent_id"] == i
    assert dst["destination"] == "reviewer"
    assert store.transitions(i, OWNER)[-1]["note"] == "recap"


def test_handoff_failure_leaves_source_claimed(monkeypatch):
    i = claimed()

    def boom(*a, **k):
        raise RuntimeError("disk")
    with monkeypatch.context() as m:
        m.setattr(store, "_transition", boom)
        with pytest.raises(WorkItemError):
            store.handoff(i, "w1", title="n", body="b", destination="qa")
    assert state(i) == "claimed"
    assert [x["title"] for x in store.list_items(RUN, OWNER)] == ["t"]   # no orphan successor


# -- block / unblock ---------------------------------------------------------------------------------------------

def test_block_requires_exactly_one_target():
    i = claimed()
    with pytest.raises(WorkItemError):
        store.block(i, "w1")
    with pytest.raises(WorkItemError):
        store.block(i, "w1", on_item="x", user_decision="y")


def test_block_on_item_unblocks_when_blocker_closes():
    blocker, i = new("blocker"), claimed()
    store.block(i, "w1", on_item=blocker)
    assert state(i) == "blocked"
    store.close(blocker, "coordinator", "canceled", "canceled:not needed")
    assert state(i) == "open" and store.get_item(i, OWNER)["claimed_by"] is None
    assert store.transitions(i, OWNER)[-1]["reason"] == "unblocked"


def test_user_block_waits_for_user_and_timer_wakes():
    i = claimed()
    store.block(i, "w1", user_decision="which db?", wake_after=int(time.time()) + 100)
    assert store.get_item(i, OWNER)["blocked_on"] == "user:which db?"
    assert store.sweep_unblock() == 0 and state(i) == "blocked"
    assert store.sweep_unblock(now=int(time.time()) + 200) == 1 and state(i) == "open"


def test_user_block_answered_by_user():
    i = claimed()
    store.block(i, "w1", user_decision="which db?")
    store.unblock(i, "user", "answered")
    assert state(i) == "open"


# -- isolation, events, transitions, todo ------------------------------------------------------------------------

def test_owner_isolation():
    i = new()
    assert store.get_item(i, "mallory") is None
    assert store.list_items(RUN, "mallory") == []
    assert store.transitions(i, "mallory") == []
    assert [x["item_id"] for x in store.list_items(RUN, OWNER)] == [i]


def test_transitions_log_is_ordered_and_complete():
    i = claimed()
    store.release(i, "w1")
    store.claim(i, "w2")
    store.close(i, "w2", "done", "completed", result_block=RB)
    seq = [(t["seq"], t["from_state"], t["to_state"], t["actor"]) for t in store.transitions(i, OWNER)]
    assert seq == [(0, None, "open", "coordinator"), (1, "open", "claimed", "w1"), (2, "claimed", "open", "w1"),
                   (3, "open", "claimed", "w2"), (4, "claimed", "done", "w2")]


def test_events_appended_for_each_transition():
    i = claimed()
    store.close(i, "w1", "done", "completed", result_block=RB)
    evs = swarm_run_event_store.list_events(RUN, OWNER)
    wi = [e for e in evs if e["type"] == "work_item" and e["payload"]["item_id"] == i]
    assert [e["payload"]["to"] for e in wi] == ["open", "claimed", "done"]
    assert [e["seq"] for e in evs] == list(range(len(evs)))


def test_promote_todo_sets_origin():
    i = store.promote_todo(RUN, OWNER, {"content": "write docs"}, "writer")
    item = store.get_item(i, OWNER)
    assert item["origin"] == "promoted_todo" and item["title"] == "write docs"
    with pytest.raises(WorkItemError):
        store.promote_todo(RUN, OWNER, {}, "writer")


def test_writes_raise_not_swallow(monkeypatch):
    monkeypatch.setattr(store.psycopg2, "connect", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down")))
    with pytest.raises(WorkItemError):
        new()


# -- recovery ----------------------------------------------------------------------------------------------------

def test_recovery_reopens_claimed_with_owner_lost():
    a, b, c = claimed("w1"), new("open one"), new("blocked one")
    store.claim(c, "w2")
    store.block(c, "w2", user_decision="d")
    assert store.recover_on_startup() == {"released": 1, "unblocked": 0}
    item = store.get_item(a, OWNER)
    assert item["state"] == "open" and item["claimed_by"] is None
    last = store.transitions(a, OWNER)[-1]
    assert (last["actor"], last["reason"]) == ("runtime", "owner_lost")
    assert state(b) == "open" and state(c) == "blocked"
    assert store.recover_on_startup() == {"released": 0, "unblocked": 0}   # idempotent
    assert store.open_item_count(RUN, OWNER) == 3


def test_recovery_unblocks_expired_timers_and_closed_blockers():
    blocker, i = new(), claimed()
    store.block(i, "w1", on_item=blocker)
    j = new()
    store.claim(j, "w3")
    store.block(j, "w3", user_decision="x", wake_after=int(time.time()) - 5)
    out = store.recover_on_startup()
    assert out["unblocked"] == 1 and state(j) == "open" and state(i) == "blocked"
