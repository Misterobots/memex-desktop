"""The memory HTTP API: the routes the app and the harness already call, now served from inside the harness.

Same paths and shapes as the MemPalace service they replace (``/health``, ``/v1/memories`` and its search,
stats, edit, delete and audit, ``/v1/extract`` with its queue, ``/v1/team/{id}``), so callers change only the
address. Endpoints are plain ``def``: FastAPI runs them in its thread pool, and every palace call inside them
waits its turn in the palace lane (lane.py), so many agents can call at once.

Status codes: 400 a request that cannot be honoured (no owner, empty text); 404 unknown memory; 503 the palace
backlog is full or the extraction model is unreachable (``Retry-After`` set), the caller may queue and retry.
"""
from __future__ import annotations

import re
from typing import Any, Callable, Optional

from fastapi import APIRouter, FastAPI, HTTPException, Query
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from .distill import Distiller, ExtractionFailed
from .kg import ExtractionUnavailable, KnowledgeGraph
from .lane import LaneClosed, LaneFull
from .memories import MemoryService, NotFound, WriteRejected


class MemoryCreate(BaseModel):
    content: str
    memory_type: str = "semantic"
    domain: str = "general"
    agent_id: Optional[str] = None
    team_id: Optional[str] = None
    owner_id: Optional[str] = None
    metadata: dict = Field(default_factory=dict)


class MemoryUpdate(BaseModel):
    content: Optional[str] = None
    memory_type: Optional[str] = None
    domain: Optional[str] = None
    metadata: Optional[dict] = None
    pinned: Optional[bool] = None


class SearchQuery(BaseModel):
    query: str
    owner_id: Optional[str] = None
    agent_id: Optional[str] = None
    team_id: Optional[str] = None
    memory_type: Optional[str] = None
    domain: Optional[str] = None
    limit: int = 10


class ExtractionRequest(BaseModel):
    conversation: str
    owner_id: Optional[str] = None
    agent_id: Optional[str] = None
    team_id: Optional[str] = None
    source_device: Optional[str] = None


class TeamMemoryCreate(BaseModel):
    key: str
    value: str
    author_agent: Optional[str] = None


def _team_out(row: dict) -> dict:
    return {"id": row["id"], "team_id": row["team_id"], "key": row["key"], "value": row["value"],
            "author_agent": row["author_agent"], "created_at": row["created_at"]}


def _terms(text: str) -> set:
    return set(re.findall(r"[a-z0-9]{3,}", text.lower()))


def build_router(memories: MemoryService, distiller: Optional[Distiller] = None, graph: Optional[KnowledgeGraph] = None,
                 health_extra: Optional[Callable[[], dict]] = None) -> APIRouter:
    r = APIRouter()
    store = memories.store

    def guarded(fn: Callable[[], Any]) -> Any:
        try:
            return fn()
        except ValueError as e:
            raise HTTPException(400, str(e))
        except NotFound:
            raise HTTPException(404, "Memory not found")
        except (LaneFull, LaneClosed, ExtractionFailed, ExtractionUnavailable) as e:
            raise HTTPException(503, str(e), headers={"Retry-After": "5"})
        except WriteRejected as e:
            raise HTTPException(502, f"the memory palace refused the write: {e}")

    def need_distiller() -> Distiller:
        if distiller is None:
            raise HTTPException(503, "no extraction model is configured")
        return distiller

    @r.get("/health")
    def health():
        out = {"status": "ok", "service": "mempalace", "memories": store.count_memories()}
        if health_extra:
            out.update(health_extra())
        return out

    # ── memories ──────────────────────────────────────────────────────────────
    @r.post("/v1/memories")
    def store_memory(req: MemoryCreate, actor_id: str = ""):
        return guarded(lambda: memories.create(
            req.content, owner_id=req.owner_id or "", memory_type=req.memory_type, domain=req.domain, agent_id=req.agent_id,
            team_id=req.team_id, metadata=req.metadata, actor_id=actor_id))

    @r.post("/v1/memories/search")
    def search(req: SearchQuery):
        return guarded(lambda: memories.search(
            req.query, owner_id=req.owner_id, agent_id=req.agent_id, team_id=req.team_id, memory_type=req.memory_type,
            domain=req.domain, limit=req.limit))

    @r.get("/v1/memories/stats")
    def stats():
        return memories.stats()

    @r.get("/v1/memories/{memory_id}")
    def get_memory(memory_id: str):
        return guarded(lambda: memories.get(memory_id))

    @r.patch("/v1/memories/{memory_id}")
    def update(memory_id: str, req: MemoryUpdate, actor_id: str):
        return guarded(lambda: memories.update(
            memory_id, content=req.content, memory_type=req.memory_type, domain=req.domain, metadata=req.metadata,
            pinned=req.pinned, actor_id=actor_id))

    @r.delete("/v1/memories/{memory_id}")
    def delete(memory_id: str, actor_id: str = "anonymous"):
        return guarded(lambda: memories.delete(memory_id, actor_id=actor_id))

    @r.get("/v1/memories/{memory_id}/audit")
    def audit(memory_id: str):
        return [{"id": a["id"], "memory_id": a["memory_id"], "action": a["action"], "actor_id": a["actor_id"], "actor_role": a["actor_role"],
                 "previous_content": a["previous_content"], "new_content": a["new_content"], "changed_fields": a["changed_fields"],
                 "created_at": a["created_at"]} for a in memories.audit(memory_id)]

    # ── extraction ────────────────────────────────────────────────────────────
    @r.post("/v1/extract")
    def extract(req: ExtractionRequest):
        return guarded(lambda: need_distiller().distill(
            req.conversation, owner_id=req.owner_id or "", agent_id=req.agent_id, team_id=req.team_id))

    @r.post("/v1/extract/queue")
    def queue(req: ExtractionRequest):
        return guarded(lambda: need_distiller().queue(
            req.conversation, owner_id=req.owner_id or "", agent_id=req.agent_id, team_id=req.team_id,
            source_device=req.source_device))

    @r.get("/v1/extract/pending/search")
    def pending_search(owner_id: str = Query(...), query: str = Query(...), limit: int = Query(10)):
        return need_distiller().search_pending(owner_id, query, limit)

    @r.post("/v1/extract/process_pending")
    def process_pending(limit: int = Query(200)):
        return need_distiller().process_pending(limit)

    # ── team scratchpad ───────────────────────────────────────────────────────
    @r.post("/v1/team/{team_id}")
    def store_team(team_id: str, req: TeamMemoryCreate):
        return _team_out(store.upsert_team(team_id, req.key, req.value, req.author_agent))

    @r.get("/v1/team/{team_id}")
    def get_team(team_id: str):
        return [_team_out(x) for x in store.team_entries(team_id)]

    @r.post("/v1/team/{team_id}/search")
    def search_team(team_id: str, req: SearchQuery):
        """A team's scratchpad is a handful of short notes, so this is keyword overlap, not a vector search."""
        wanted = _terms(req.query)
        scored = [(len(wanted & _terms(f"{x['key']} {x['value']}")), x) for x in store.team_entries(team_id)]
        scored.sort(key=lambda p: -p[0])
        return [_team_out(x) for n, x in scored if n > 0][: max(1, req.limit)]

    @r.delete("/v1/team/{team_id}")
    def clear_team(team_id: str):
        return {"status": "cleared", "team_id": team_id, "deleted": store.clear_team(team_id)}

    # ── knowledge graph ───────────────────────────────────────────────────────
    def kg() -> KnowledgeGraph:
        if graph is None:
            raise HTTPException(503, "the knowledge graph is not configured")
        return graph

    @r.post("/v1/entities/extract")
    def extract_entities(owner_id: str = Query(...), batch_size: int = Query(5, ge=1, le=20), max_memories: int = Query(200, ge=1, le=1000)):
        if not owner_id.strip():
            raise HTTPException(400, "owner_id is required")
        return {"owner_id": owner_id, **guarded(lambda: kg().extract(owner_id.strip(), batch_size=batch_size, max_memories=max_memories))}

    @r.get("/v1/entities")
    def list_entities(owner_id: Optional[str] = Query(None), entity_type: Optional[str] = Query(None), limit: int = Query(200, ge=1, le=2000)):
        return kg().entities(owner_id, entity_type, limit)

    @r.get("/v1/palace/graph")
    def palace_graph(owner_id: Optional[str] = Query(None), mode: str = Query("auto"), fmt: str = Query("json", alias="format")):
        """Entity graph with its analysis. The old similarity-cloud mode (memories linked by vector distance) is not ported."""
        if mode == "similarity":
            raise HTTPException(501, "the similarity graph is not available; use mode=entity")
        out = kg().graph(owner_id)
        if fmt == "html":
            from . import graph_view
            return HTMLResponse(graph_view.render_entity_html(out["graph"], out["analysis"]), headers={"Cache-Control": "no-store"})
        return out

    return r


def create_app(memories: MemoryService, distiller: Optional[Distiller] = None, graph: Optional[KnowledgeGraph] = None, **kw) -> FastAPI:
    app = FastAPI(title="Memex memory")
    app.include_router(build_router(memories, distiller, graph, **kw))
    return app
