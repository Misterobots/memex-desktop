"""Spec registry: discover, overlay, resolve and validate agent and team specs (task A1).

Specs ship inside modules (``ModuleRegistry.provides``) and are referred to as
``<module_id>:<id>``. User and project overlays live outside module folders and are
namespaced ``user:`` and ``project:``. An overlay with ``extends:`` merges onto its base;
when it keeps the base's id it *shadows* the base (an edit made in Agent Builder),
otherwise it is a new spec. Merge rule (AGENT_TEAM_SPEC §2): mappings merge key by key,
lists and scalars replace, ``null`` deletes a key.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

import yaml
from pydantic import ValidationError

from modules.manifest import parse_requirement, parse_version
from modules.registry import ModuleRegistry

from .schema import AgentSpec, TeamSpec


class SpecError(ValueError):
    """One or more problems with a spec, each with the spec ref and a field path."""

    def __init__(self, issues: list[str]):
        self.issues = issues
        super().__init__("; ".join(issues))


@dataclass
class ValidationContext:
    """What validation needs from the outside world. ``None`` skips that check."""
    routing_slots: Optional[set[str]] = None        # slot names from routing-config
    tool_catalog: Optional[set[str]] = None         # runtime tool names
    provider_ok: Optional[Callable[[str], bool]] = None   # providers.coordination_client.supports_provider
    ollama_ok: Optional[Callable[[str], bool]] = None     # engine -> ollama_policy.permitted


@dataclass
class ResolvedMember:
    id: str
    ref: str
    agent: AgentSpec
    count: int | str


@dataclass
class ResolvedTeam:
    ref: str
    team: TeamSpec
    members: list[ResolvedMember]
    flagged: list[str] = field(default_factory=list)   # overlays that need attention


def merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for key, value in over.items():
        if value is None:
            out.pop(key, None)
        elif isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = merge(out[key], value)
        else:
            out[key] = value
    return out


def _major(version: str | None) -> int | None:
    try:
        return parse_version(version)[0] if version else None
    except Exception:
        return None


@dataclass
class _Raw:
    ref: str            # namespaced ref, e.g. core:coder, user:strict-critic
    namespace: str      # module id, "user" or "project"
    data: dict
    source: str


class SpecRegistry:
    def __init__(self, modules: ModuleRegistry, *, user_dir: Path | None = None,
                 project_dir: Path | None = None, context: ValidationContext | None = None):
        self.modules = modules
        self.user_dir = Path(user_dir) if user_dir else None
        self.project_dir = Path(project_dir) if project_dir else None
        self.context = context or ValidationContext()
        self.refresh()

    # ── loading ───────────────────────────────────────────────────────────
    def refresh(self) -> None:
        self._agents: dict[str, _Raw] = {}
        self._teams: dict[str, _Raw] = {}
        self.load_errors: list[str] = []
        for kind, store in (("agent_specs", self._agents), ("team_specs", self._teams)):
            for module_id, files in self.modules.provides(kind).items():
                for path in files:
                    self._add(store, module_id, path)
        for ns, root in (("user", self.user_dir), ("project", self.project_dir)):
            if root is None:
                continue
            for sub, store in (("agents", self._agents), ("teams", self._teams)):
                for path in sorted((root / sub).glob("*.yaml")) if (root / sub).is_dir() else []:
                    self._add(store, ns, path)

    def _add(self, store: dict, namespace: str, path: Path) -> None:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except Exception as exc:
            self.load_errors.append(f"{path}: not valid YAML ({exc})")
            return
        if not isinstance(data, dict) or "id" not in data:
            self.load_errors.append(f"{path}: a spec must be a mapping with an id")
            return
        ref = f"{namespace}:{data['id']}"
        if ref in store:
            self.load_errors.append(f"{path}: duplicate spec {ref} (also in {store[ref].source})")
            return
        store[ref] = _Raw(ref, namespace, data, str(path))

    # ── refs ──────────────────────────────────────────────────────────────
    @staticmethod
    def qualify(ref: str, namespace: str) -> str:
        """A bare ref means the same module/namespace as the spec that uses it."""
        return ref if ":" in ref else f"{namespace}:{ref}"

    def _shadow(self, store: dict, ref: str) -> _Raw | None:
        """The most specific overlay that edits ``ref`` in place (same id, extends ref)."""
        bare = ref.split(":", 1)[1]
        for ns in ("project", "user"):
            raw = store.get(f"{ns}:{bare}")
            if raw and raw.data.get("extends") and self.qualify(raw.data["extends"], raw.namespace) == ref:
                return raw
        return None

    def _merged(self, store: dict, ref: str, seen: tuple = (), flagged: list | None = None) -> tuple[dict, str]:
        if ref in seen:
            raise SpecError([f"{ref}: extends cycle {' -> '.join(seen + (ref,))}"])
        raw = store.get(ref)
        if raw is None:
            raise SpecError([f"{ref}: no such spec (missing, or its module is disabled or not installed)"])
        data, namespace = dict(raw.data), raw.namespace
        if data.get("extends"):
            base_ref = self.qualify(data["extends"], namespace)
            base, base_ns = self._merged(store, base_ref, seen + (ref,), flagged)
            # A bare ref means the module of the spec that wrote it: inherited members keep pointing there.
            if isinstance(base.get("members"), list):
                base = {**base, "members": [{**m, "agent_ref": self.qualify(m["agent_ref"], base_ns)}
                                            if isinstance(m, dict) and isinstance(m.get("agent_ref"), str) else m
                                            for m in base["members"]]}
            if flagged is not None and _major(data.get("base_version")) is not None \
                    and _major(base.get("version")) != _major(data.get("base_version")):
                flagged.append(f"{ref}: made for {base_ref} {data.get('base_version')}, base is now {base.get('version')}")
            data = merge(base, {k: v for k, v in data.items() if k not in ("extends", "base_version")})
            data["extends"], data["base_version"] = raw.data["extends"], raw.data.get("base_version")
        return data, namespace

    # ── public API ────────────────────────────────────────────────────────
    def agent_refs(self) -> list[str]:
        return sorted(self._agents)

    def team_refs(self) -> list[str]:
        return sorted(self._teams)

    def agent(self, ref: str, overrides: dict | None = None, flagged: list | None = None) -> AgentSpec:
        shadow = self._shadow(self._agents, ref) if ref.split(":", 1)[0] not in ("user", "project") else None
        data, _ = self._merged(self._agents, shadow.ref if shadow else ref, flagged=flagged)
        if overrides:
            data = merge(data, overrides)
        try:
            spec = AgentSpec.model_validate(data)
        except ValidationError as exc:
            raise SpecError([f"{ref}: {_fmt(e)}" for e in exc.errors()]) from None
        issues = self._check_agent(ref, spec)
        if issues:
            raise SpecError(issues)
        return spec

    def team(self, ref: str) -> ResolvedTeam:
        flagged: list[str] = []
        shadow = self._shadow(self._teams, ref) if ref.split(":", 1)[0] not in ("user", "project") else None
        data, namespace = self._merged(self._teams, shadow.ref if shadow else ref, flagged=flagged)
        try:
            team = TeamSpec.model_validate(data)
        except ValidationError as exc:
            raise SpecError([f"{ref}: {_fmt(e)}" for e in exc.errors()]) from None
        issues: list[str] = []
        reqs = [parse_requirement(r) for r in team.requires_modules]
        bad_req = [r for r, p in zip(team.requires_modules, reqs) if p is None]
        issues += [f"{ref}: requires_modules entry {r!r} is malformed" for r in bad_req]
        reqs = [r for r in reqs if r is not None]
        issues += [f"{ref}: {m}" for m in self.modules.check(reqs, ref)]
        listed = {r.module_id for r in reqs} | {namespace}
        members: list[ResolvedMember] = []
        for m in team.members:
            mref = self.qualify(m.agent_ref, namespace)
            owner = mref.split(":", 1)[0]
            if owner not in listed and owner not in ("user", "project"):
                issues.append(f"{ref}: member {m.id} uses {mref} but requires_modules does not list {owner}")
            try:
                members.append(ResolvedMember(m.id, mref, self.agent(mref, m.overrides, flagged), m.count))
            except SpecError as exc:
                issues += [f"{ref}: member {m.id}: {i}" for i in exc.issues]
        coordinators = [m for m in members if m.agent.kind == "coordinator"]
        single_solo = team.loop.kind == "single" and len(team.members) == 1
        if len(coordinators) != 1 and not single_solo:
            issues.append(f"{ref}: a team needs exactly one coordinator member, found {len(coordinators)}")
        if issues:
            raise SpecError(issues)
        return ResolvedTeam(ref, team, members, flagged)

    def validate_all(self) -> list[str]:
        """Every problem across all discoverable specs (for Agent Builder and tests)."""
        problems = list(self.load_errors)
        for ref in self.agent_refs():
            try:
                self.agent(ref)
            except SpecError as exc:
                problems += exc.issues
        for ref in self.team_refs():
            try:
                self.team(ref)
            except SpecError as exc:
                problems += exc.issues
        return problems

    # ── context checks ────────────────────────────────────────────────────
    def _check_agent(self, ref: str, spec: AgentSpec) -> list[str]:
        ctx, issues = self.context, []
        slot = spec.model.routing_slot
        if slot and ctx.routing_slots is not None and slot not in ctx.routing_slots:
            issues.append(f"{ref}: model.routing_slot {slot!r} is not a routing slot")
        pinned = spec.model.pinned
        if pinned and pinned.provider and ctx.provider_ok is not None and not ctx.provider_ok(pinned.provider):
            issues.append(f"{ref}: provider {pinned.provider!r} is not supported for agents")
        if pinned and (pinned.provider or "ollama") == "ollama" and ctx.ollama_ok is not None and not ctx.ollama_ok(pinned.engine):
            issues.append(f"{ref}: engine {pinned.engine!r} is a remote Ollama without allowRemote")
        if ctx.tool_catalog is not None:
            unknown = sorted(set(spec.tools.allow or []) - ctx.tool_catalog)
            if unknown:
                issues.append(f"{ref}: tools.allow names unknown tools {unknown}")
        return issues


def _fmt(err: dict) -> str:
    loc = ".".join(str(p) for p in err.get("loc", ()))
    return f"{loc}: {err.get('msg')}" if loc else str(err.get("msg"))
