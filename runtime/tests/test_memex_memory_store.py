"""The sidecar store: plain SQLite, no upstream needed, so this runs everywhere."""
import os
import sys

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_memory.store import DuplicateMemory, Store  # noqa: E402


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path / "sidecar.sqlite")
    yield s
    s.close()


def add(store, text="a fact", **kw):
    args = dict(content=text, owner_id="me", wing="general", room="semantic")
    args.update(kw)
    return store.insert_memory(**args)


def test_a_record_round_trips_with_its_metadata(store):
    rec = add(store, metadata={"project": "Memex", "n": 3}, agent_id="a1", team_id="t1", memory_type="procedural", domain="devops", pinned=True)
    got = store.get_memory(rec["id"])
    assert got["metadata"] == {"project": "Memex", "n": 3} and got["pinned"] is True and got["access_count"] == 0
    assert got["agent_id"] == "a1" and got["team_id"] == "t1" and got["created_at"]


def test_the_same_owner_wing_room_and_text_is_refused_with_the_existing_record(store):
    first = add(store, "same text")
    with pytest.raises(DuplicateMemory) as e:
        add(store, "same text")
    assert e.value.existing["id"] == first["id"]
    add(store, "same text", owner_id="other")                 # another owner may hold the same text
    add(store, "same text", room="episodic")                  # and so may another room


def test_original_ids_and_dates_can_be_kept_for_a_migration(store):
    rec = add(store, id="orig-123", created_at="2026-01-02T03:04:05+00:00", access_count=7)
    assert rec["id"] == "orig-123" and rec["created_at"].startswith("2026-01-02") and rec["access_count"] == 7


def test_update_only_touches_allowed_fields(store):
    rec = add(store)
    assert store.update_memory(rec["id"], domain="coding", metadata={"k": 1})["domain"] == "coding"
    with pytest.raises(ValueError):
        store.update_memory(rec["id"], owner_id="someone-else")


def test_access_counts_and_stats(store):
    a, b = add(store, "one", domain="coding"), add(store, "two", domain="coding", memory_type="procedural")
    store.bump_access([a["id"]])
    store.bump_access([a["id"], b["id"]])
    assert store.get_memory(a["id"])["access_count"] == 2 and store.get_memory(b["id"])["access_count"] == 1
    assert store.stats()["total"] == 2


def test_audit_trail_is_newest_first(store):
    rec = add(store)
    store.add_audit(rec["id"], "created", "me", new_content="x")
    store.add_audit(rec["id"], "edited", "me", previous_content="x", new_content="y", changed_fields={"content": {"old": "x", "new": "y"}})
    log = store.audit_for(rec["id"])
    assert [a["action"] for a in log] == ["edited", "created"] and log[0]["changed_fields"]["content"]["new"] == "y"


def test_team_scratchpad_upserts_by_key_and_clears(store):
    store.upsert_team("t1", "plan", "v1", "agent-a")
    store.upsert_team("t1", "plan", "v2", "agent-b")
    store.upsert_team("t1", "owner", "me", None)
    store.upsert_team("t2", "plan", "other team", None)
    rows = {r["key"]: r for r in store.team_entries("t1")}
    assert rows["plan"]["value"] == "v2" and rows["plan"]["author_agent"] == "agent-b" and len(rows) == 2
    assert store.clear_team("t1") == 2 and store.team_entries("t1") == [] and len(store.team_entries("t2")) == 1


def test_the_extraction_queue_keeps_order_and_marks_done(store):
    a = store.queue_extraction("first talk about printers", "me", "a1", None, "laptop")
    b = store.queue_extraction("second talk about tea", "me", None, None, None)
    assert [p["id"] for p in store.pending()] == [a["id"], b["id"]]
    assert [r["conversation"] for r in store.pending_search("me", ["printers"], 5)] == ["first talk about printers"]
    assert store.pending_search("someone-else", [], 5) == []
    store.mark_processed(a["id"])
    assert [p["id"] for p in store.pending()] == [b["id"]]


def test_data_survives_reopening_the_file(tmp_path):
    path = tmp_path / "keep.sqlite"
    s = Store(path)
    rec = add(s, "kept")
    s.close()
    assert Store(path).get_memory(rec["id"])["content"] == "kept"
