"""AgentSpec and TeamSpec models (task A1). Format: docs/specs/AGENT_TEAM_SPEC.md §3–§5.

Unknown keys are rejected at every level (``extra="forbid"``), except ``builder.extra``.
These models check shape only; checks that need the outside world (routing slots, the
tool catalog, providers, Ollama policy, other specs) live in ``registry.validate``.
"""
from __future__ import annotations

import re
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_ID = re.compile(r"^[a-z][a-z0-9_-]*$")
_REF = re.compile(r"^(?:[a-z][a-z0-9_-]*:)?[a-z][a-z0-9_-]*$")
_SEMVER = re.compile(r"^\d+\.\d+\.\d+$")

# Read-only tools an expert may hold (AGENT_TEAM_SPEC §3; plan G1, S7).
EXPERT_TOOLS = frozenset({"read_file", "list_directory", "glob", "grep", "kb_search", "web_search", "web_fetch"})

Kind = Literal["worker", "coordinator", "critic", "verifier", "expert"]
Policy = Literal["ask", "read_only", "auto_edits"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PersonaEntry(_Strict):
    name: str
    full_name: Optional[str] = None
    motto: str = ""

    @model_validator(mode="after")
    def _default_full_name(self):
        if not self.full_name:
            self.full_name = self.name
        return self


class Persona(_Strict):
    pool: list[PersonaEntry] = Field(default_factory=list)
    assign: Literal["claim", "first", "none"] = "claim"


class Contract(_Strict):
    owns: str = ""
    done_means: str = ""
    returns: str = ""
    never: list[str] = Field(default_factory=list)


class Guidance(_Strict):
    contract: Optional[Contract] = None
    notes: str = ""


class PinnedModel(_Strict):
    engine: str
    provider: Optional[str] = None
    model: str


class ModelChoice(_Strict):
    routing_slot: Optional[str] = None
    pinned: Optional[PinnedModel] = None
    fallback: Literal["routing", "fail"] = "routing"

    @model_validator(mode="after")
    def _one_source(self):
        if self.routing_slot and self.pinned:
            raise ValueError("model: set routing_slot or pinned, not both")
        return self


class Tools(_Strict):
    allow: Optional[list[str]] = None   # None = role default
    deny: list[str] = Field(default_factory=list)


class Memory(_Strict):
    namespace: Optional[str] = None


class Context(_Strict):
    graphify_scope: str = "project"
    # Plan E2: refocus questions after compaction, past refocus_at_tokens, on the verifier's first
    # correction and on a flat reward. None for the threshold means the harness default.
    refocus: bool = True
    refocus_at_tokens: Optional[int] = Field(default=None, ge=1000)


class KnowledgeSource(_Strict):
    kind: Literal["kb", "path", "url", "web"]
    ref: str


class Expert(_Strict):
    domain: str
    charter: str
    knowledge_sources: list[KnowledgeSource] = Field(default_factory=list)
    max_consults_per_run: int = Field(10, ge=1, le=100)
    cite_sources: Literal[True] = True


class Builder(_Strict):
    gear: dict[str, Any] = Field(default_factory=dict)
    catalog: dict[str, Any] = Field(default_factory=dict)
    acquired: dict[str, Any] = Field(default_factory=dict)
    seat: Optional[str] = None
    extra: dict[str, Any] = Field(default_factory=dict)


def _check_id(v: str) -> str:
    if not _ID.match(v):
        raise ValueError(f"id {v!r} must match [a-z][a-z0-9_-]*")
    return v


def _check_semver(v: str) -> str:
    if not _SEMVER.match(str(v)):
        raise ValueError(f"version {v!r} must be X.Y.Z")
    return str(v)


class AgentSpec(_Strict):
    spec: Literal["agent/1"]
    id: str
    version: str
    name: str
    kind: Kind
    role: str
    extends: Optional[str] = None
    base_version: Optional[str] = None
    intent: str = ""
    persona: Persona = Field(default_factory=Persona)
    guidance: Guidance = Field(default_factory=Guidance)
    skills: list[str] = Field(default_factory=list)
    model: ModelChoice = Field(default_factory=ModelChoice)
    permission_policy: Literal["inherit", "ask", "read_only", "auto_edits"] = "inherit"
    tools: Tools = Field(default_factory=Tools)
    memory: Memory = Field(default_factory=Memory)
    context: Context = Field(default_factory=Context)
    expert: Optional[Expert] = None
    builder: Builder = Field(default_factory=Builder)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    _id = field_validator("id")(classmethod(lambda cls, v: _check_id(v)))
    _ver = field_validator("version")(classmethod(lambda cls, v: _check_semver(v)))

    @model_validator(mode="after")
    def _expert_rules(self):
        if self.kind == "expert":
            if self.expert is None:
                raise ValueError("kind: expert requires an expert: section")
            bad = sorted(set(self.tools.allow or []) - EXPERT_TOOLS)
            if bad:
                raise ValueError(f"an expert may only hold read tools; not allowed: {bad}")
        elif self.expert is not None:
            raise ValueError("expert: is only allowed on kind: expert")
        return self


class HarnessCaps(_Strict):
    """Per-member caps for an external harness (H0 section 9; defaults from the approved decision 4)."""
    model: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9._:/-]{1,80}$")
    max_turns: int = Field(30, ge=1, le=200)
    budget_usd: float = Field(2.0, gt=0, le=100)
    wall_clock_min: int = Field(30, ge=1, le=240)


class Member(_Strict):
    id: str
    agent_ref: str
    overrides: dict[str, Any] = Field(default_factory=dict)
    count: int | Literal["auto"] = 1
    # Plan J3 (coordination/peer_policy.py): how far this member may reach into other members' items.
    peer_policy: Literal["no-intervention", "advise", "full"] = "full"
    # Plan H1 (runtime/agents/harness): who runs this member. External harnesses run in a hardened container.
    runtime: Literal["memex", "claude-code", "codex"] = "memex"
    harness: Optional[HarnessCaps] = None

    _id = field_validator("id")(classmethod(lambda cls, v: _check_id(v)))

    @field_validator("agent_ref")
    @classmethod
    def _ref(cls, v):
        if not _REF.match(v):
            raise ValueError(f"agent_ref {v!r} must be <module>:<id> or <id>")
        return v

    @field_validator("overrides")
    @classmethod
    def _no_kind(cls, v):
        if "kind" in v:
            raise ValueError("overrides cannot change kind")
        return v


class Edge(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    from_: str = Field(alias="from")
    to: str
    kind: Literal["delegates_to", "reviewed_by", "consults", "observes", "escalates_to"]


class Loop(_Strict):
    kind: Literal["single", "collective", "gauntlet", "workflow"]
    params: dict[str, Any] = Field(default_factory=dict)



from coordination.workflow import Workflow  # noqa: E402  (plan J1)


class TeamSpec(_Strict):
    spec: Literal["team/1"]
    id: str
    version: str
    name: str
    extends: Optional[str] = None
    base_version: Optional[str] = None
    requires_modules: list[str] = Field(default_factory=list)
    deliverable: Literal["artifact", "answer"] = "artifact"
    members: list[Member]
    edges: list[Edge] = Field(default_factory=list)
    loop: Loop
    max_parallel: int = Field(3, ge=1, le=8)
    culture: str = ""
    permission_policy: Policy = "ask"
    review_boundary: Literal["step", "wave"] = "step"
    judge: Literal["user", "judge_agent"] = "user"   # never auto (plan S3)
    workflow: Optional[Workflow] = None              # plan J1 (coordination/workflow.py)

    _id = field_validator("id")(classmethod(lambda cls, v: _check_id(v)))
    _ver = field_validator("version")(classmethod(lambda cls, v: _check_semver(v)))

    @model_validator(mode="after")
    def _workflow_rules(self):
        if self.loop.kind == "workflow" and self.workflow is None:
            raise ValueError("loop.kind: workflow needs a workflow: section")
        if self.workflow is not None:
            from coordination.workflow import validate as validate_workflow
            issues = validate_workflow(self.workflow, {m.id for m in self.members})
            if issues:
                raise ValueError("; ".join(issues))
        return self

    @model_validator(mode="after")
    def _structure(self):
        ids = [m.id for m in self.members]
        dup = sorted({i for i in ids if ids.count(i) > 1})
        if dup:
            raise ValueError(f"duplicate member ids: {dup}")
        for e in self.edges:
            for end in (e.from_, e.to):
                if end not in ids:
                    raise ValueError(f"edge endpoint {end!r} is not a member")
        return self
