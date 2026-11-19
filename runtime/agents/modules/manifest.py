"""`module.yaml` schema (A0.5, docs/specs/MODULES.md).

A module is a folder holding a `module.yaml`. The manifest says what the module
contributes; the folder itself is read-only to Memex. Validation reports every
problem at once with a path, rejects unknown keys and repairs nothing.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

MANIFEST_NAME = "module.yaml"
MODULE_ID = re.compile(r"^[a-z][a-z0-9_-]{0,47}$")
VERSION = re.compile(r"^\d+\.\d+\.\d+$")
# `core>=1`, `gauntlet>=1.2`, or a bare id (any version).
REQUIREMENT = re.compile(r"^([a-z][a-z0-9_-]{0,47})(?:>=(\d+(?:\.\d+){0,2}))?$")
PROVIDES_KEYS = ("agent_specs", "team_specs", "skills", "experts")
TOP_KEYS = {"id", "version", "name", "description", "requires_core",
            "requires_modules", "enabled_by_default", "provides"}


class ManifestError(ValueError):
    """A manifest that cannot be used. `issues` holds (path, message) pairs."""

    def __init__(self, source: str, issues: list[tuple[str, str]]):
        self.source = source
        self.issues = issues
        detail = "; ".join(f"{p}: {m}" for p, m in issues)
        super().__init__(f"invalid module manifest {source}: {detail}")


@dataclass(frozen=True)
class Requirement:
    module_id: str
    min_version: tuple[int, int, int] | None = None
    text: str = ""  # as written in the manifest, for messages

    def satisfied_by(self, version: str) -> bool:
        return self.min_version is None or parse_version(version) >= self.min_version

    def __str__(self) -> str:
        if self.text:
            return self.text
        if self.min_version is None:
            return self.module_id
        return f"{self.module_id}>={'.'.join(map(str, self.min_version))}"


@dataclass(frozen=True)
class ModuleManifest:
    id: str
    version: str
    name: str
    root: Path
    description: str = ""
    requires_core: Requirement | None = None
    requires_modules: tuple[Requirement, ...] = ()
    enabled_by_default: bool = True
    provides: dict[str, tuple[str, ...]] = field(default_factory=dict)

    def provided_paths(self, kind: str) -> list[Path]:
        """Files matching this module's `provides.<kind>` globs, sorted."""
        out: set[Path] = set()
        for pattern in self.provides.get(kind, ()):
            out.update(p for p in self.root.glob(pattern) if p.is_file())
        return sorted(out)


def parse_version(text: str) -> tuple[int, int, int]:
    parts = [int(p) for p in text.split(".")]
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])


def parse_requirement(text: Any) -> Requirement | None:
    if not isinstance(text, str):
        return None
    m = REQUIREMENT.match(text.strip())
    if not m:
        return None
    return Requirement(m.group(1), parse_version(m.group(2)) if m.group(2) else None, text.strip())


def _safe_pattern(pattern: str) -> bool:
    p = pattern.replace("\\", "/")
    return not (p.startswith("/") or re.match(r"^[A-Za-z]:", p) or ".." in p.split("/"))


def parse_manifest(data: Any, root: Path, source: str | None = None) -> ModuleManifest:
    """Validate a decoded manifest. Raises ManifestError listing every problem."""
    src = source or str(root / MANIFEST_NAME)
    issues: list[tuple[str, str]] = []
    bad = lambda path, msg: issues.append((path, msg))  # noqa: E731
    if not isinstance(data, dict):
        raise ManifestError(src, [("$", "a manifest is a YAML mapping")])

    for key in sorted(set(data) - TOP_KEYS):
        bad(key, "unknown key")
    mid = data.get("id")
    if not isinstance(mid, str) or not MODULE_ID.match(mid):
        bad("id", "must be lowercase letters, digits, '-' or '_', starting with a letter")
    elif mid != root.name:
        bad("id", f"must match the folder name {root.name!r}")
    version = data.get("version")
    if not isinstance(version, str) or not VERSION.match(version):
        bad("version", "must be MAJOR.MINOR.PATCH, e.g. 1.0.0")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        bad("name", "must be a non-empty string")
    desc = data.get("description", "")
    if not isinstance(desc, str):
        bad("description", "must be a string")

    requires_core = None
    if "requires_core" in data:
        rc = data["requires_core"]
        requires_core = parse_requirement(f"core{rc}" if isinstance(rc, str) and rc.startswith(">=") else rc)
        if requires_core is None or requires_core.module_id != "core":
            bad("requires_core", "must look like '>=1' or 'core>=1'")

    reqs: list[Requirement] = []
    rm = data.get("requires_modules", [])
    if not isinstance(rm, list):
        bad("requires_modules", "must be a list like ['core>=1']")
    else:
        for i, item in enumerate(rm):
            r = parse_requirement(item)
            if r is None:
                bad(f"requires_modules[{i}]", f"{item!r} is not '<module_id>' or '<module_id>>=<version>'")
            elif isinstance(mid, str) and r.module_id == mid:
                bad(f"requires_modules[{i}]", "a module cannot require itself")
            else:
                reqs.append(r)

    ebd = data.get("enabled_by_default", True)
    if not isinstance(ebd, bool):
        bad("enabled_by_default", "must be true or false")

    provides: dict[str, tuple[str, ...]] = {}
    pv = data.get("provides", {})
    if pv is None:
        pv = {}
    if not isinstance(pv, dict):
        bad("provides", "must be a mapping")
    else:
        for key in sorted(set(pv) - set(PROVIDES_KEYS)):
            bad(f"provides.{key}", f"unknown key (allowed: {', '.join(PROVIDES_KEYS)})")
        for key in PROVIDES_KEYS:
            val = pv.get(key, [])
            if val is None:
                val = []
            if not isinstance(val, list) or not all(isinstance(v, str) and v for v in val):
                bad(f"provides.{key}", "must be a list of paths relative to the module root")
                continue
            for i, pattern in enumerate(val):
                if not _safe_pattern(pattern):
                    bad(f"provides.{key}[{i}]", "must stay inside the module folder")
            provides[key] = tuple(val)

    if issues:
        raise ManifestError(src, issues)
    return ModuleManifest(
        id=mid, version=version, name=name.strip(), root=root, description=desc,
        requires_core=requires_core, requires_modules=tuple(reqs),
        enabled_by_default=ebd, provides=provides,
    )


def load_manifest(module_dir: Path) -> ModuleManifest:
    path = module_dir / MANIFEST_NAME
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise ManifestError(str(path), [("$", f"not valid YAML: {exc}")]) from exc
    return parse_manifest(data, module_dir, str(path))
