"""How the running harness uses specs (task A3).

Workers take their prompt, contract and tools from the resolved spec for their role
(``core:<role>``, including any user or project overlay that edits it). If specs are
unavailable or invalid, the runtime falls back to the built-in constants and logs why,
so a bad overlay can never stop a run; it only loses the edit.

``team_for_mode`` maps a composer mode to its TeamSpec ref.
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

logger = logging.getLogger("specs.runtime")

# resolve_mode() names → TeamSpec refs. Modes without members have no team.
MODE_TEAMS = {
    "code": "core:code",
    "plan": "core:plan",
    "collective": "collective:collective",
    "gauntlet": "gauntlet:gauntlet",
}

_registry = None


def team_for_mode(mode: str) -> Optional[str]:
    return MODE_TEAMS.get((mode or "").lower())


def direct_task_team_problem(team: str) -> Optional[str]:
    """None when ``team`` can run as a direct task (the Code team or the user's edit of it); else why not."""
    want = (team or "").strip()
    code = MODE_TEAMS["code"]
    accepted = {code, code.split(":", 1)[1], f"user:{code.split(':', 1)[1]}", f"project:{code.split(':', 1)[1]}"}
    if want in accepted:
        return None
    reg = get_registry()
    known = set(reg.team_refs()) if reg is not None else set()
    if want not in known:
        return f"unknown team {want!r}" + (f"; teams: {', '.join(sorted(known))}" if known else "")
    try:
        t = reg.team(want).team
        if t.loop.kind == "workflow" and t.workflow is not None:
            return None   # plan J1: the orchestrator runs workflow teams directly
    except Exception as exc:
        return f"team {want!r} is invalid: {exc}"
    return (f"team {want!r} can't be started as a direct task yet: direct tasks run the Code team ({code}). "
            "A team whose loop is `workflow` can also run directly. Start other teams from the app.")


def _context():
    from .registry import ValidationContext
    try:
        from dev_harness.tool_defs import DEV_TOOL_DEFINITIONS
        catalog = {t["function"]["name"] for t in DEV_TOOL_DEFINITIONS} | {"kb_search", "TodoWrite", "promote_todo"}
    except Exception:
        catalog = None
    try:
        from providers.coordination_client import supports_provider
        provider_ok = lambda p: supports_provider(p, None)  # noqa: E731
    except Exception:
        provider_ok = None
    # ollama_policy checks URLs; specs name engines. The desktop's routing layer resolves
    # engines to URLs and enforces the local-only policy there.
    return ValidationContext(tool_catalog=catalog, provider_ok=provider_ok)


def get_registry(refresh: bool = False):
    """The process-wide spec registry, or None when specs cannot be loaded."""
    global _registry
    if _registry is not None and not refresh:
        return _registry
    try:
        from modules.registry import ModuleRegistry
        from .registry import SpecRegistry
        data_dir = Path(os.environ.get("MEMEX_DATA_DIR") or Path.home() / ".memex" / "harness")
        project = os.environ.get("MEMEX_PROJECT_SPECS")  # <project>/.memex/specs, when a project is open
        _registry = SpecRegistry(ModuleRegistry(), user_dir=data_dir / "specs",
                                 project_dir=Path(project) if project else None, context=_context())
    except Exception as exc:
        logger.warning("[specs] registry unavailable, using built-in constants: %s", exc)
        _registry = None
    return _registry


@dataclass(frozen=True)
class WorkerConfig:
    source: str               # spec ref, or "builtin" on fallback
    notes: str                # tool/how-to guidance (today's _ROLE_SYSTEM text)
    contract: object | None   # specs.schema.Contract or None (use B1 default)
    tools: frozenset | None   # allowed tool names, or None (use role default)
    refocus: bool = True                  # plan E2, from AgentSpec context.refocus
    refocus_at_tokens: int | None = None  # plan E2, from AgentSpec context.refocus_at_tokens
    kind: str = "worker"                  # plan G1: "expert" gets the enforced read-only allowlist
    runtime: str = "memex"                # plan H1: "claude-code" / "codex" run on an external harness
    harness: object | None = None         # plan H1: specs.schema.HarnessCaps for an external runtime


def deployed_agent(reg, role: str, mode: str | None):
    """(ref, AgentSpec) of a user or project agent deployed into this mode's team for ``role`` (plan A4/C2)."""
    team_ref = team_for_mode(mode or "")
    if not team_ref or team_ref not in reg.team_refs():
        return None
    try:
        team = reg.team(team_ref)
    except Exception as exc:
        logger.warning("[specs] team %s is invalid, deployments ignored: %s", team_ref, exc)
        return None
    raw = {m.id: m for m in team.team.members}
    for m in team.members:
        member = raw.get(m.id)
        external = getattr(member, "runtime", "memex") != "memex"
        if m.agent.role == role and (m.ref.split(":", 1)[0] in ("user", "project") or external):
            return m.ref, m.agent, member
    return None


def worker_config(role: str, mode: str | None = None) -> WorkerConfig:
    """The spec-driven config for a worker role, or the built-in fallback.

    An agent deployed into the run's team (``mode``) for this role wins over ``core:<role>``.
    """
    reg = get_registry()
    ref = f"core:{role}"
    deployed = deployed_agent(reg, role, mode) if reg is not None else None
    if deployed is not None:
        ref, a, member = deployed
        tools = frozenset(a.tools.allow) - frozenset(a.tools.deny) if a.tools.allow is not None else None
        return WorkerConfig(ref, a.guidance.notes, a.guidance.contract, tools,
                            a.context.refocus, a.context.refocus_at_tokens, a.kind,
                            getattr(member, "runtime", "memex"), getattr(member, "harness", None))
    if reg is not None and ref in reg.agent_refs():
        try:
            a = reg.agent(ref)
            tools = frozenset(a.tools.allow) - frozenset(a.tools.deny) if a.tools.allow is not None else None
            return WorkerConfig(ref, a.guidance.notes, a.guidance.contract, tools,
                                a.context.refocus, a.context.refocus_at_tokens, a.kind)
        except Exception as exc:
            logger.warning("[specs] %s is invalid, using built-in constants: %s", ref, exc)
    return WorkerConfig("builtin", "", None, None)


# ── Layered guidance (task B11) ───────────────────────────────────────────────
# Order, each layer appending: contract -> spec notes -> (shared worker rules) are built by
# compose_worker_system; the extra layers below follow them: team culture -> project
# AGENTS.md/CLAUDE.md -> member lessons -> graphify code context. Every layer is optional,
# bounded, and skipped with a log line if its source fails.
_lessons_off_until = 0.0
_lessons_failures = 0
LESSONS_PAUSE_FIRST_S, LESSONS_PAUSE_MAX_S, LESSONS_SLOW_S = 30.0, 300.0, 1.0
LESSONS_UNAVAILABLE_NOTE = (
    "## Lessons unavailable\n"
    "Lessons from earlier work in this role could not be loaded for this task (memory service "
    "unreachable). Before acting, check the current state yourself: read the relevant files and "
    "recent changes, and don't assume earlier attempts or corrections. Mention in NOT CHECKED "
    "that role lessons were unavailable."
)


def _lessons_pause_s(failures: int) -> float:
    """30 s after the first failure, doubling each time, capped at 5 minutes."""
    return min(LESSONS_PAUSE_FIRST_S * (2 ** max(failures - 1, 0)), LESSONS_PAUSE_MAX_S)


def _recall_lessons(role: str, task: str) -> tuple[dict, bool]:
    """(lessons, available). ``available`` is False when MemPalace failed, was slow, or is paused.

    A fast reply, even an empty one, counts as success and resets the backoff. A failure
    (exception, or an empty reply slower than LESSONS_SLOW_S, which is how an unreachable
    service looks through palace's own error handling) pauses lookups with a doubling backoff.
    """
    global _lessons_off_until, _lessons_failures
    import time
    if time.monotonic() < _lessons_off_until:
        return {}, False
    started = time.monotonic()
    try:
        from coordination.palace import _member_recall
        lessons = _member_recall(f"core:{role}", query=task[:500], budget_tokens=LAYER_BUDGETS["lessons"])
        failed = not lessons and time.monotonic() - started > LESSONS_SLOW_S
        if not failed:
            # Plan D4: retired lessons are never recalled; pinned ones always are, first.
            from coordination import lessons as lesson_store
            try:
                rows = lesson_store.list_all(role)
            except Exception as exc:
                logger.info("[specs] pinned lessons unavailable: %s", exc)
                rows = []
            lessons = lesson_store.curate(lessons or {}, rows)
    except Exception as exc:
        logger.info("[specs] member lessons failed: %s", exc)
        lessons, failed = {}, True
    if failed:
        _lessons_failures += 1
        pause = _lessons_pause_s(_lessons_failures)
        _lessons_off_until = time.monotonic() + pause
        logger.info("[specs] member lessons paused for %.0fs after %d failure(s)", pause, _lessons_failures)
        return {}, False
    _lessons_failures = 0
    return lessons or {}, True


LAYER_BUDGETS = {"culture": 300, "project": 800, "lessons": 600, "code_context": 800}
_PATHISH = __import__("re").compile(r"[\w./\\:-]+\.(?:py|ts|tsx|js|md|json|yaml|yml|rs|go|java|cs)\b")


def _cap(text: str, tokens: int) -> str:
    limit = tokens * 4
    return text if len(text) <= limit else text[:limit].rstrip() + "\n[…truncated]"


def team_culture(mode: str | None) -> str:
    """The culture of the run's team (TeamSpec ``culture``, including a user overlay's), or ""."""
    ref = team_for_mode(mode or "")
    reg = get_registry() if ref else None
    if reg is None or ref not in reg.team_refs():
        return ""
    try:
        return reg.team(ref).team.culture or ""
    except Exception as exc:
        logger.info("[specs] team culture unavailable: %s", exc)
        return ""


def guidance_layers(role: str, task: str, *, culture: str = "", project_root: str | None = None,
                    mode: str | None = None) -> list[tuple[str, str]]:
    """[(layer name, text)] to append after the worker's base prompt. Empty layers are dropped."""
    layers: list[tuple[str, str]] = []
    if not culture.strip() and mode:
        culture = team_culture(mode)
    if culture.strip():
        layers.append(("culture", "## Team culture\n" + _cap(culture.strip(), LAYER_BUDGETS["culture"])))
    root = project_root or os.environ.get("MEMEX_PROJECT_ROOT")
    if root:
        for name in ("AGENTS.md", "CLAUDE.md"):
            p = Path(root) / name
            try:
                if p.is_file():
                    layers.append(("project", f"## Project guidance ({name})\n"
                                   + _cap(p.read_text(encoding="utf-8", errors="replace"), LAYER_BUDGETS["project"])))
                    break
            except Exception as exc:
                logger.info("[specs] project guidance skipped: %s", exc)
        guide = Path(root) / ".memex" / "guidance.md"  # plan D4: lessons promoted to the project
        try:
            if guide.is_file() and guide.read_text(encoding="utf-8", errors="replace").strip():
                layers.append(("project", "## Project guidance (.memex/guidance.md)\n"
                               + _cap(guide.read_text(encoding="utf-8", errors="replace"), LAYER_BUDGETS["project"])))
        except Exception as exc:
            logger.info("[specs] .memex/guidance.md skipped: %s", exc)
    lessons, available = _recall_lessons(role, task)
    if lessons:
        from coordination.lessons import format_for_prompt
        body = "\n".join(f"- {format_for_prompt(v)}" for v in lessons.values())
        layers.append(("lessons", "## Lessons from earlier work in this role\n" + body))
    elif not available:
        # Never skip silently: a worker that doesn't know its lessons are missing can redo
        # work or drift from a past correction. Tell it, so it checks before acting.
        layers.append(("lessons_unavailable", LESSONS_UNAVAILABLE_NOTE))
    if root:
        try:
            from context.graphify_context import graphify_context
            targets = sorted(set(_PATHISH.findall(task)))[:10]
            text = graphify_context(root, targets, budget_tokens=LAYER_BUDGETS["code_context"]) if targets else ""
            if text.strip():
                layers.append(("code_context", "## Code context (graphify)\n" + text))
        except Exception as exc:
            logger.info("[specs] code context skipped: %s", exc)
    return layers


def append_layers(system_prompt: str, layers: list[tuple[str, str]]) -> tuple[str, list[dict]]:
    """The prompt with layers appended, and [{layer, tokens}] for the RunInspector event."""
    report = [{"layer": n, "tokens": len(t) // 4} for n, t in layers]
    return "\n\n".join([system_prompt] + [t for _, t in layers]), report
