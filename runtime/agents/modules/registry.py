"""Module registry (A0.5, docs/specs/MODULES.md).

Discovers `<root>/*/module.yaml`, keeps each user's enabled/disabled choice in
`MEMEX_DATA_DIR/modules/state.json` (module folders are read-only), checks
`requires_core` / `requires_modules`, and answers "what does each enabled module
provide". Invalid manifests are rejected and reported, never half-loaded.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

from .manifest import MANIFEST_NAME, ManifestError, ModuleManifest, Requirement, load_manifest

logger = logging.getLogger("modules.registry")

CORE_ID = "core"
STATE_FILE = "state.json"
STATE_FORMAT = "memex-modules-state/1"


def default_module_roots() -> list[Path]:
    """In-repo `modules/` plus any extra roots in MEMEX_MODULE_PATH (os.pathsep-separated)."""
    roots = [Path(__file__).resolve().parents[3] / "modules"]
    extra = os.environ.get("MEMEX_MODULE_PATH", "")
    roots.extend(Path(p) for p in extra.split(os.pathsep) if p.strip())
    return roots


def default_state_dir() -> Path:
    base = os.environ.get("MEMEX_DATA_DIR")
    if not base:
        raise RuntimeError("MEMEX_DATA_DIR is not set; module state has nowhere to live")
    return Path(base) / "modules"


@dataclass(frozen=True)
class MissingRequirement:
    """Why a module cannot run: a required module is absent, disabled or too old."""
    module_id: str          # the module that has the requirement
    requirement: Requirement
    reason: str             # "not installed" | "disabled" | "version X is too old"

    def __str__(self) -> str:
        return f"{self.module_id} requires module {self.requirement} ({self.reason})"


@dataclass
class ModuleStatus:
    manifest: ModuleManifest
    enabled: bool
    missing: list[MissingRequirement] = field(default_factory=list)

    @property
    def usable(self) -> bool:
        return self.enabled and not self.missing


class ModuleRegistry:
    def __init__(self, roots: Iterable[Path] | None = None, state_dir: Path | None = None):
        self.roots = [Path(r) for r in (roots if roots is not None else default_module_roots())]
        self.state_dir = Path(state_dir) if state_dir is not None else default_state_dir()
        self.modules: dict[str, ModuleManifest] = {}
        self.errors: list[ManifestError] = []
        self.refresh()

    # ── discovery ──────────────────────────────────────────────────────────
    def refresh(self) -> None:
        self.modules, self.errors = {}, []
        for root in self.roots:
            if not root.is_dir():
                continue
            for d in sorted(p for p in root.iterdir() if (p / MANIFEST_NAME).is_file()):
                try:
                    m = load_manifest(d)
                except ManifestError as exc:
                    logger.warning("%s", exc)
                    self.errors.append(exc)
                    continue
                if m.id in self.modules:
                    self.errors.append(ManifestError(
                        str(d / MANIFEST_NAME),
                        [("id", f"module {m.id!r} is already provided by {self.modules[m.id].root}")]))
                    continue
                self.modules[m.id] = m

    # ── enabled state (MEMEX_DATA_DIR only) ───────────────────────────────
    def _state_path(self) -> Path:
        return self.state_dir / STATE_FILE

    def _read_state(self) -> dict[str, bool]:
        try:
            raw = json.loads(self._state_path().read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as exc:
            logger.warning("module state unreadable, using defaults: %s", exc)
            return {}
        enabled = raw.get("enabled", {}) if isinstance(raw, dict) else {}
        return {k: v for k, v in enabled.items() if isinstance(k, str) and isinstance(v, bool)}

    def _write_state(self, state: dict[str, bool]) -> None:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        payload = json.dumps({"format": STATE_FORMAT, "enabled": dict(sorted(state.items()))}, indent=2)
        fd, tmp = tempfile.mkstemp(dir=self.state_dir, prefix=".state-", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.replace(tmp, self._state_path())

    def is_enabled(self, module_id: str) -> bool:
        m = self.modules.get(module_id)
        if m is None:
            return False
        if module_id == CORE_ID:
            return True
        return self._read_state().get(module_id, m.enabled_by_default)

    def set_enabled(self, module_id: str, enabled: bool) -> None:
        if module_id not in self.modules:
            raise KeyError(f"module {module_id!r} is not installed")
        if module_id == CORE_ID and not enabled:
            raise ValueError("the core module cannot be disabled")
        state = self._read_state()
        state[module_id] = enabled
        self._write_state(state)

    def enable(self, module_id: str) -> None:
        self.set_enabled(module_id, True)

    def disable(self, module_id: str) -> None:
        self.set_enabled(module_id, False)

    # ── requirements ──────────────────────────────────────────────────────
    def check(self, requirements: Iterable[Requirement], owner: str) -> list[MissingRequirement]:
        """Name every requirement that is not met by an installed, enabled module.

        Also used by the spec registry (A1) for a TeamSpec's `requires_modules`.
        """
        missing = []
        for req in requirements:
            m = self.modules.get(req.module_id)
            if m is None:
                missing.append(MissingRequirement(owner, req, "not installed"))
            elif not self.is_enabled(req.module_id):
                missing.append(MissingRequirement(owner, req, "disabled"))
            elif not req.satisfied_by(m.version):
                missing.append(MissingRequirement(owner, req, f"version {m.version} is too old"))
        return missing

    def status(self, module_id: str) -> ModuleStatus:
        m = self.modules[module_id]
        reqs = list(m.requires_modules)
        if m.requires_core is not None and module_id != CORE_ID:
            reqs.insert(0, m.requires_core)
        return ModuleStatus(m, self.is_enabled(module_id), self.check(reqs, module_id))

    def statuses(self) -> list[ModuleStatus]:
        return [self.status(mid) for mid in sorted(self.modules)]

    # ── what enabled modules provide ──────────────────────────────────────
    def provides(self, kind: str) -> dict[str, list[Path]]:
        """{module_id: [files]} for usable modules. A module with an unmet requirement
        contributes nothing; its status names the missing module."""
        return {s.manifest.id: s.manifest.provided_paths(kind) for s in self.statuses() if s.usable}
