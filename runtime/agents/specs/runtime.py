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


def _context():
    from .registry import ValidationContext
    try:
        from dev_harness.tool_defs import DEV_TOOL_DEFINITIONS
        catalog = {t["function"]["name"] for t in DEV_TOOL_DEFINITIONS} | {"kb_search", "TodoWrite"}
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


def worker_config(role: str) -> WorkerConfig:
    """The spec-driven config for a worker role, or the built-in fallback."""
    reg = get_registry()
    ref = f"core:{role}"
    if reg is not None and ref in reg.agent_refs():
        try:
            a = reg.agent(ref)
            tools = frozenset(a.tools.allow) - frozenset(a.tools.deny) if a.tools.allow is not None else None
            return WorkerConfig(ref, a.guidance.notes, a.guidance.contract, tools)
        except Exception as exc:
            logger.warning("[specs] %s is invalid, using built-in constants: %s", ref, exc)
    return WorkerConfig("builtin", "", None, None)
