"""The knowledge graph: extraction, import of an earlier graph, and the graph view. Store-only; no palace needed."""
import json
import os
import sys

import pytest

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_memory.kg import ExtractionUnavailable, KnowledgeGraph, parse_entity_json  # noqa: E402
from memex_memory.store import Store  # noqa: E402


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path / "s.sqlite")
    yield s
    s.close()


def memory(store, text, created="2026-09-01T00:00:00+00:00", owner="me"):
    return store.insert_memory(content=text, owner_id=owner, wing="w", room="r", created_at=created)["id"]


ANSWER = json.dumps({
    "entities": [{"label": "Docker", "type": "tool"}, {"label": "agent_runtime", "type": "project"}, {"label": "Mystery", "type": "WEIRD"}],
    "relations": [{"source": "agent_runtime", "relation": "uses", "target": "docker"}, {"source": "agent_runtime", "relation": "invents", "target": "Mystery"},
                  {"source": "ghost", "relation": "uses", "target": "Docker"}, {"source": "Docker", "relation": "uses", "target": "Docker"}],
})


def test_parses_clean_fenced_and_surrounded_objects_and_rejects_the_rest():
    assert parse_entity_json('{"entities": [], "relations": []}') == {"entities": [], "relations": []}
    assert parse_entity_json('```json\n{"entities": [{"label": "a"}]}\n```')["entities"][0]["label"] == "a"
    assert parse_entity_json('Here: {"entities": [], "relations": [],}\nDone.') == {"entities": [], "relations": []}
    assert parse_entity_json("nothing here") is None and parse_entity_json("[1, 2]") is None and parse_entity_json('{"cut": ') is None


def test_extraction_creates_entities_and_relations_and_marks_memories_done(store):
    ids = [memory(store, f"note {i}") for i in range(3)]
    kg = KnowledgeGraph(store, lambda prompt: ANSWER)
    stats = kg.extract("me", batch_size=5)
    assert stats == {"memories_processed": 3, "entities_created": 3, "entities_updated": 0, "relations_created": 2, "batches_failed": 0}
    types = {e["label"]: e["entity_type"] for e in kg.entities("me")}
    assert types == {"Docker": "tool", "agent_runtime": "project", "Mystery": "concept"}          # an unknown type becomes concept
    rels = {(r["relation_type"]): r for r in store.relations("me")}
    assert set(rels) == {"uses", "related-to"}                                                    # an unknown relation becomes related-to
    assert sorted(rels["uses"]["evidence"]) == sorted(ids)                                        # evidence: the whole batch
    assert store.unextracted("me", 10) == []
    assert kg.extract("me")["memories_processed"] == 0                                            # idempotent


def test_a_second_batch_reuses_entities_by_case_insensitive_label(store):
    [memory(store, f"n{i}") for i in range(2)]
    kg = KnowledgeGraph(store, lambda p: ANSWER)
    kg.extract("me", batch_size=1)
    docker = [e for e in kg.entities("me") if e["label"] == "Docker"]
    assert len(docker) == 1 and docker[0]["memory_count"] == 2
    assert len(store.relations("me")) == 2


def test_an_unreachable_model_leaves_the_memories_unprocessed_and_is_an_error(store):
    memory(store, "one"), memory(store, "two")

    def down(prompt):
        raise ConnectionError("off")

    with pytest.raises(ExtractionUnavailable):
        KnowledgeGraph(store, down).extract("me", batch_size=1)
    assert len(store.unextracted("me", 10)) == 2                      # nothing was marked done


def test_an_answer_that_is_not_json_is_retried_later_not_marked_done(store):
    memory(store, "one")
    calls = iter(["I cannot do that", ANSWER])
    kg = KnowledgeGraph(store, lambda p: next(calls))
    with pytest.raises(ExtractionUnavailable):
        kg.extract("me")
    assert len(store.unextracted("me", 10)) == 1
    assert kg.extract("me")["memories_processed"] == 1


def test_a_partly_failed_run_keeps_what_worked(store):
    [memory(store, f"n{i}") for i in range(2)]
    seq = iter([ConnectionError("blip"), ANSWER])

    def flaky(prompt):
        v = next(seq)
        if isinstance(v, Exception):
            raise v
        return v

    stats = KnowledgeGraph(store, flaky).extract("me", batch_size=1)
    assert stats["batches_failed"] == 1 and stats["memories_processed"] == 1 and len(store.unextracted("me", 10)) == 1


def test_no_model_configured_is_a_clear_error(store):
    with pytest.raises(ExtractionUnavailable, match="no extraction model"):
        KnowledgeGraph(store).extract("me")


def test_importing_an_earlier_graph_keeps_ids_and_marks_older_memories_covered(store):
    old = memory(store, "old note", created="2026-06-01T00:00:00+00:00")
    new = memory(store, "new note", created="2026-09-01T00:00:00+00:00")
    other = memory(store, "someone else's", created="2026-06-01T00:00:00+00:00", owner="other")
    ents = [{"id": "e1", "label": "Docker", "entity_type": "tool", "memory_count": 12, "created_at": "2026-06-07T12:00:00+00:00"},
            {"id": "e2", "label": "Compose", "entity_type": "NOPE", "memory_count": 3, "created_at": "2026-06-07T12:00:00+00:00"},
            {"id": "e3", "label": "docker", "entity_type": "tool", "memory_count": 1}, {"id": "e4", "label": "  "}]
    rels = [{"source": "e2", "target": "e1", "relation_type": "depends-on", "weight": 1.0}, {"source": "e1", "target": "zzz", "relation_type": "uses"},
            {"source": "e1", "target": "e1", "relation_type": "uses"}, {"source": "e1", "target": "e2", "relation_type": "bogus"}]
    kg = KnowledgeGraph(store)
    out = kg.import_graph("me", ents, rels, already_extracted_through="2026-07-08T12:00:00+00:00")
    assert out == {"entities_imported": 2, "entities_skipped": 2, "relations_imported": 2, "memories_marked_covered": 1}
    assert {e["id"]: e["entity_type"] for e in kg.entities("me")} == {"e1": "tool", "e2": "concept"}
    assert {(r["source_id"], r["relation_type"]) for r in store.relations("me")} == {("e2", "depends-on"), ("e1", "related-to")}
    assert [r["id"] for r in store.unextracted("me", 10)] == [new]                                # only the newer one needs a model
    assert [r["id"] for r in store.unextracted("other", 10)] == [other] and old                   # another owner is untouched


def test_the_graph_view_has_nodes_edges_communities_and_a_clear_empty_case(store):
    kg = KnowledgeGraph(store)
    empty = kg.graph("me")
    assert empty["graph"]["nodes"] == [] and "No entities" in empty["message"] and empty["analysis"]["stats"]["node_count"] == 0
    a, b, c = (store.insert_entity("me", n, "tool")["id"] for n in ("A", "B", "C"))
    store.upsert_relation("me", a, b, "uses")
    store.upsert_relation("me", b, c, "depends-on")
    g = kg.graph("me")
    assert g["mode"] == "entity" and len(g["graph"]["nodes"]) == 3 and len(g["graph"]["edges"]) == 2
    assert g["analysis"]["stats"]["node_count"] == 3 and g["analysis"]["god_nodes"][0]["label"] == "B"
    assert all("community" in n for n in g["graph"]["nodes"])


def test_memories_folded_in_from_another_owner_are_not_assumed_covered_by_the_imported_graph(store):
    own = memory(store, "originally mine", created="2026-06-01T00:00:00+00:00")
    folded = store.insert_memory(content="from a test session", owner_id="me", wing="w", room="r", created_at="2026-06-01T00:00:00+00:00",
                                 metadata={"migrated_from_owner": "hash-1"})["id"]
    out = KnowledgeGraph(store).import_graph("me", [], [], already_extracted_through="2026-07-08T00:00:00+00:00")
    assert out["memories_marked_covered"] == 1
    assert [r["id"] for r in store.unextracted("me", 10)] == [folded] and own


def test_a_reply_cut_off_by_the_output_limit_keeps_the_complete_entities():
    cut = '{"entities": [{"label": "Docker", "type": "tool"}, {"label": "agent_runtime", "type": "project"}, {"label": "Compo'
    got = parse_entity_json(cut)
    assert [e["label"] for e in got["entities"]] == ["Docker", "agent_runtime"]
    cut2 = '{"entities": [{"label": "A", "type": "tool"}], "relations": [{"source": "A", "relation": "uses", "target": "A"}, {"source": "A", "rel'
    assert parse_entity_json(cut2)["relations"][0]["relation"] == "uses"
    assert parse_entity_json('{"entities": [{"lab') is None


def test_a_very_long_memory_is_cut_in_the_prompt(store):
    memory(store, "x" * 9000)
    seen = []
    KnowledgeGraph(store, lambda p: seen.append(p) or '{"entities": [], "relations": []}').extract("me")
    assert len(seen[0]) < 3500 and "x" * 1500 in seen[0] and "x" * 1501 not in seen[0]
