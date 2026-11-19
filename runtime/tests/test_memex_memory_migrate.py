"""Planning a migration is pure and read-only; these run everywhere."""
import os
import sys

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_memory import migrate  # noqa: E402


def mem(i, content, **kw):
    base = {"id": f"id-{i}", "content": content, "memory_type": "semantic", "domain": "coding", "agent_id": "None",
            "team_id": "None", "owner_id": "me", "metadata": "{}", "created_at": "2026-09-23T21:04:31+00:00", "access_count": "3"}
    base.update(kw)
    return base


def test_files_by_project_then_domain_and_type_and_keeps_what_upstream_cannot_hold():
    p = migrate.plan([mem(1, "a", metadata="{'project': 'Memex Core', 'topic': 'x'}"), mem(2, "b", domain="devops", memory_type="procedural")])
    a, b = p.items
    assert (a.wing, a.room) == ("memex-core", "semantic") and (b.wing, b.room) == ("devops", "procedural")
    assert a.sidecar["metadata"] == {"project": "Memex Core", "topic": "x"} and a.sidecar["access_count"] == 3
    assert a.sidecar["owner_id"] == "me" and a.sidecar["team_id"] is None and a.added_by == "migration"


def test_duplicates_collapse_only_within_one_owner():
    p = migrate.plan([mem(1, "same"), mem(2, "same"), mem(3, "same", owner_id="someone-else"), mem(4, "SAME ")])
    assert [i.original_id for i in p.items] == ["id-1", "id-3", "id-4"]       # id-2 is id-1 again; case differences are different text
    assert p.duplicates == [("id-2", "id-1")]
    assert p.summary()["duplicates_skipped"] == 1


def test_empty_text_is_skipped_and_long_text_is_counted():
    p = migrate.plan([mem(1, "   "), mem(2, "x" * (migrate.EMBEDDED_CHARS + 1)), mem(3, "ok")])
    assert p.empty == ["id-1"] and p.longer_than_embedded == 1 and len(p.items) == 2


def test_unreadable_metadata_becomes_empty_not_an_error():
    assert migrate.plan([mem(1, "a", metadata="not a dict")]).items[0].sidecar["metadata"] == {}


def test_other_owners_fold_into_the_target_and_remember_where_they_came_from():
    p = migrate.plan([mem(1, "a", owner_id="hash-1"), mem(2, "b", owner_id="me"), mem(3, "c", owner_id="None")], consolidate_owners_into="me")
    assert {i.sidecar["owner_id"] for i in p.items} == {"me"} and p.owners_consolidated == 2
    by = {i.original_id: i for i in p.items}
    assert by["id-1"].sidecar["metadata"]["migrated_from_owner"] == "hash-1"
    assert "migrated_from_owner" not in by["id-2"].sidecar["metadata"] and "migrated_from_owner" not in by["id-3"].sidecar["metadata"]
    assert p.summary()["owners_consolidated"] == 2


def test_after_consolidation_the_targets_own_copy_is_the_one_kept():
    """The same text under a test-session id and under the real owner is one memory, and it is the real owner's."""
    p = migrate.plan([mem(1, "same text", owner_id="hash-1"), mem(2, "same text", owner_id="me")], consolidate_owners_into="me")
    assert [i.original_id for i in p.items] == ["id-2"] and p.duplicates == [("id-1", "id-2")]
    assert p.owners_consolidated == 0                                     # the kept copy was already the target's


def test_without_consolidation_owners_are_left_alone():
    p = migrate.plan([mem(1, "a", owner_id="hash-1")])
    assert p.items[0].sidecar["owner_id"] == "hash-1" and p.owners_consolidated == 0
