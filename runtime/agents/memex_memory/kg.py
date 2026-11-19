"""The knowledge graph: entities and typed relations distilled from memories.

Ported from the MemPalace service (entity_extractor.py), with the same prompt, the same entity and relation
vocabulary and the same de-duplication (an entity is one label per owner, case-insensitive), but:

  * the model call is a function you hand in (``llm(prompt) -> text``), as in distill.py;
  * a model that cannot be reached is an error and the batch stays unprocessed. The old code treated "could not
    reach the model" as "nothing found" and marked the memories done, so they were never extracted again;
  * a relation's evidence is every memory in the batch it was found in (the old code named only the first one).

``import_graph`` brings in a graph extracted earlier (the live service already holds 622 entities and 500
relations) so it is not paid for twice; ``extract`` then only has to cover the memories that graph never saw.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Callable, Iterable, Optional

from .store import Store

logger = logging.getLogger("memex.memory.kg")

LLM = Callable[[str], str]
MAX_MEMORY_CHARS = 1500       # a long memory is cut in the prompt: the model's context and time are finite
VALID_ENTITY_TYPES = frozenset({"technology", "project", "person", "concept", "decision", "tool"})
VALID_RELATION_TYPES = frozenset({"uses", "depends-on", "created-by", "decided-to", "contradicts",
                                  "is-part-of", "leads-to", "implements", "replaces", "related-to"})

ENTITY_EXTRACTION_PROMPT = """\
You are analyzing stored AI agent memories to build a knowledge graph.

Given these memories:
{memories}

Extract:
1. Named entities mentioned across all memories (technologies, projects, people, \
concepts, decisions, tools).
2. Typed relationships between those entities.

Return ONLY a JSON object with this exact structure:
{{
  "entities": [
    {{"label": "exact name or concept", "type": "technology|project|person|concept|decision|tool"}}
  ],
  "relations": [
    {{"source": "label", "relation": "uses|depends-on|created-by|decided-to|contradicts|\
is-part-of|leads-to|implements|replaces|related-to", "target": "label"}}
  ]
}}

Rules:
- Use specific names, not generic descriptions ("Firebase" not "a database")
- Only extract entities explicitly mentioned in the memories
- Only extract relationships clearly stated or strongly implied
- source and target MUST exactly match labels listed in the entities array
- Return [] for either array if nothing meaningful to extract
- No text outside the JSON object

JSON:"""


class ExtractionUnavailable(RuntimeError):
    """The model could not be reached for any batch."""


def parse_entity_json(raw: str) -> Optional[dict]:
    """Best-effort {entities, relations} out of messy model output."""
    raw = (raw or "").strip()
    if "```" in raw:
        for part in raw.split("```")[1::2]:
            part = part.strip()
            if part.startswith("json"):
                part = part[4:].strip()
            if part.startswith("{"):
                try:
                    return json.loads(part)
                except json.JSONDecodeError:
                    pass
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        pass
    start = raw.find("{")
    if start == -1:
        return None
    depth, end = 0, start
    for i, ch in enumerate(raw[start:], start):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if depth != 0:
        return _rescue_truncated(raw[start:])
    try:
        obj = json.loads(re.sub(r",\s*([}\]])", r"\1", raw[start:end]))
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def _rescue_truncated(fragment: str) -> Optional[dict]:
    """A reply cut off by the model's output limit: keep the complete entities (and relations) before the cut."""
    last = fragment.rfind("}")
    while last > 0:
        head = re.sub(r",\s*$", "", fragment[:last + 1])
        for closer in ("]}", '], "relations": []}', "]}]}"):
            try:
                obj = json.loads(head + closer)
            except json.JSONDecodeError:
                continue
            if isinstance(obj, dict) and isinstance(obj.get("entities", []), list):
                return obj
        last = fragment.rfind("}", 0, last)
    return None


class KnowledgeGraph:
    def __init__(self, store: Store, llm: Optional[LLM] = None) -> None:
        self.store, self.llm = store, llm

    # ── importing a graph extracted elsewhere ─────────────────────────────────
    def import_graph(self, owner_id: str, entities: Iterable[dict], relations: Iterable[dict],
                     *, already_extracted_through: Optional[str] = None) -> dict:
        """Bring in entities ({id, label, entity_type, memory_count, created_at}) and relations
        ({source, target, relation_type, weight}) with their original ids. ``already_extracted_through`` is a
        timestamp: this owner's memories created up to then are marked as covered, so ``extract`` skips them."""
        n_ent = n_rel = skipped = 0
        ids = set()
        for e in entities:
            label = (e.get("label") or "").strip()
            if not label or self.store.find_entity(owner_id, label):
                skipped += 1
                continue
            etype = (e.get("entity_type") or "concept").lower()
            self.store.insert_entity(owner_id, label, etype if etype in VALID_ENTITY_TYPES else "concept",
                                     memory_count=int(e.get("memory_count") or 0), id=e.get("id"), created_at=e.get("created_at"))
            ids.add(e.get("id"))
            n_ent += 1
        known = {e["id"] for e in self.store.entities(owner_id, limit=100000)}
        for r in relations:
            src, tgt = r.get("source") or r.get("source_id"), r.get("target") or r.get("target_id")
            rtype = (r.get("relation_type") or "related-to").lower()
            if src in known and tgt in known and src != tgt:
                n_rel += self.store.upsert_relation(owner_id, src, tgt, rtype if rtype in VALID_RELATION_TYPES else "related-to",
                                                    confidence=float(r.get("weight") or r.get("confidence") or 1.0))
        covered = self.store.mark_extracted_before(owner_id, already_extracted_through) if already_extracted_through else 0
        return {"entities_imported": n_ent, "entities_skipped": skipped, "relations_imported": n_rel, "memories_marked_covered": covered}

    # ── extraction ────────────────────────────────────────────────────────────
    def extract(self, owner_id: str, *, batch_size: int = 5, max_memories: int = 200) -> dict:
        """Extract entities and relations from this owner's memories the graph has not covered yet.
        Idempotent. A batch whose model call fails stays unprocessed; if every batch fails, raises."""
        if self.llm is None:
            raise ExtractionUnavailable("no extraction model is configured")
        stats = {"memories_processed": 0, "entities_created": 0, "entities_updated": 0, "relations_created": 0, "batches_failed": 0}
        rows = self.store.unextracted(owner_id, max_memories)
        batches = [rows[i:i + batch_size] for i in range(0, len(rows), batch_size)]
        for batch in batches:
            text = "\n".join(f"[{i}] ({r['memory_type']}/{r['domain'] or 'general'}) {r['content'][:MAX_MEMORY_CHARS]}" for i, r in enumerate(batch, 1))
            try:
                parsed = parse_entity_json(self.llm(ENTITY_EXTRACTION_PROMPT.format(memories=text)))
            except Exception as e:                    # noqa: BLE001 - unreachable model: leave the batch for later
                stats["batches_failed"] += 1
                logger.warning("entity extraction batch failed: %s", e)
                continue
            if parsed is None:                        # answered, but not usable JSON: also leave it for a retry
                stats["batches_failed"] += 1
                continue
            labels: dict = {}
            for ent in parsed.get("entities") or []:
                label = str((ent or {}).get("label") or "").strip()
                if not label:
                    continue
                etype = str(ent.get("type") or "concept").strip().lower()
                existing = self.store.find_entity(owner_id, label)
                if existing:
                    self.store.bump_entity(existing["id"])
                    labels[label.lower()] = existing["id"]
                    stats["entities_updated"] += 1
                else:
                    made = self.store.insert_entity(owner_id, label, etype if etype in VALID_ENTITY_TYPES else "concept")
                    labels[label.lower()] = made["id"]
                    stats["entities_created"] += 1
            evidence = [r["id"] for r in batch]
            for rel in parsed.get("relations") or []:
                src = labels.get(str((rel or {}).get("source") or "").strip().lower())
                tgt = labels.get(str((rel or {}).get("target") or "").strip().lower())
                rtype = str(rel.get("relation") or "related-to").strip().lower()
                if not src or not tgt or src == tgt:
                    continue
                created = self.store.upsert_relation(owner_id, src, tgt, rtype if rtype in VALID_RELATION_TYPES else "related-to",
                                                     evidence=evidence)         # evidence is the batch the relation was found in
                stats["relations_created"] += created
            self.store.mark_extracted([r["id"] for r in batch])
            stats["memories_processed"] += len(batch)
        if batches and stats["batches_failed"] == len(batches):
            raise ExtractionUnavailable("the extraction model did not answer any batch")
        return stats

    # ── reading ───────────────────────────────────────────────────────────────
    def entities(self, owner_id: Optional[str] = None, entity_type: Optional[str] = None, limit: int = 200) -> list:
        return [{"id": e["id"], "label": e["label"], "entity_type": e["entity_type"], "memory_count": e["memory_count"],
                 "owner_id": e["owner_id"], "created_at": e["created_at"]} for e in self.store.entities(owner_id, entity_type, limit)]

    def graph(self, owner_id: Optional[str] = None) -> dict:
        """The node-link graph plus its analysis (god nodes, bridges, communities), as the old viewer expects."""
        from . import graph_view as gv
        ents = self.store.entities(owner_id)
        if not ents:
            return {"mode": "entity", "message": "No entities found. Run POST /v1/entities/extract first.",
                    "graph": {"directed": False, "multigraph": False, "graph": [], "nodes": [], "edges": []},
                    "analysis": {"god_nodes": [], "bridges": [], "communities": [], "stats": {"node_count": 0, "edge_count": 0, "community_count": 0}}}
        nodes = [{"id": e["id"], "label": e["label"], "entity_type": e["entity_type"], "memory_count": e["memory_count"], "owner_id": e["owner_id"]} for e in ents]
        rels = [{"source_id": r["source_id"], "target_id": r["target_id"], "relation_type": r["relation_type"], "confidence": r["confidence"]}
                for r in self.store.relations(owner_id)]
        G = gv.build_entity_graph(nodes, rels)
        gv.detect_communities(G)
        return {"mode": "entity", "graph": gv.to_node_link_json(G), "analysis": gv.analyze(G)}
