"""Spec bundles, `.memexteam` (plan A5): a team, its agents, their skills and its culture in one zip.

Layout::

    manifest.json            {"format": "memexteam/1", "team": "<ref>", "created_at": ..., "requires_modules": [...],
                              "files": {"<path>": "<sha256>", ...}, "skills": {"<name>": "<sha256 of the folder>"}}
    team.yaml                the team as a standalone spec (members point at the bundle's agents or at module agents)
    agents/<id>.yaml         every user or project agent the team uses (module agents are referenced, not copied)
    culture.md               the team's culture, for reading
    skills/<name>/...        every skill those agents attach (from .agents/skills or .claude/skills)

Import is two steps, and nothing is written by the first:
- ``preview``: every file must be listed in the manifest with a matching hash, no file may be missing or extra, and no
  path may leave the bundle. It returns what would be written and the skills that need approval, with their hashes.
- ``install``: writes the specs as user overlays and unpacks the skills, only when every bundled skill's hash is in
  ``approved_skills``. The desktop gets that approval through skill-approval-store (a grant for the folder the skill
  is unpacked into) before it calls install. A tampered or unapproved bundle writes nothing.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import time
import zipfile
from pathlib import Path, PurePosixPath

import yaml

FORMAT = "memexteam/1"
MAX_BUNDLE_BYTES = 20 * 1024 * 1024
MAX_FILES = 2000


class BundleError(ValueError):
    def __init__(self, issues: list[str]):
        super().__init__("; ".join(issues))
        self.issues = issues


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def skill_hash(files: dict[str, bytes]) -> str:
    """One hash for a skill folder: its files' paths and hashes, sorted."""
    return _sha("\n".join(f"{p}:{_sha(d)}" for p, d in sorted(files.items())).encode())


def skill_dirs(project_root: str | None = None) -> list[Path]:
    roots = [Path(project_root)] if project_root else []
    roots.append(Path.home())
    return [r / rel for r in roots for rel in (".agents/skills", ".claude/skills")]


def find_skill(name: str, dirs: list[Path]) -> Path | None:
    for d in dirs:
        p = d / name
        if (p / "SKILL.md").is_file():
            return p
    return None


def _yaml(data: dict) -> bytes:
    return yaml.safe_dump(data, sort_keys=False, allow_unicode=True).encode("utf-8")


def export(reg, team_ref: str, *, skill_search: list[Path] | None = None) -> bytes:
    """The bundle for a team, as zip bytes. Raises BundleError when the team doesn't load or a skill is missing."""
    try:
        team = reg.team(team_ref)
    except Exception as exc:
        raise BundleError(list(getattr(exc, "issues", [str(exc)])))
    files: dict[str, bytes] = {}
    skills: dict[str, str] = {}
    issues: list[str] = []
    copied: dict[str, str] = {}   # agent ref -> bundled id
    members = []
    for m, raw in zip(team.members, team.team.members):
        ns = m.ref.split(":", 1)[0]
        ref = m.ref
        if ns in ("user", "project"):
            spec = m.agent.model_dump(mode="json", exclude_none=True, by_alias=True)
            spec.pop("extends", None)
            spec.pop("base_version", None)
            files[f"agents/{spec['id']}.yaml"] = _yaml(spec)
            copied[m.ref] = spec["id"]
            ref = f"bundle:{spec['id']}"
            for name in m.agent.skills:
                if name in skills:
                    continue
                folder = find_skill(name, skill_search if skill_search is not None else skill_dirs(os.environ.get("MEMEX_PROJECT_ROOT")))
                if folder is None:
                    issues.append(f"agent {spec['id']} attaches skill {name!r}, which isn't installed")
                    continue
                sk = {str(PurePosixPath(*f.relative_to(folder).parts)): f.read_bytes() for f in sorted(folder.rglob("*")) if f.is_file()}
                for p, d in sk.items():
                    files[f"skills/{name}/{p}"] = d
                skills[name] = skill_hash(sk)
        entry = raw.model_dump(mode="json", exclude_none=True)
        entry["agent_ref"] = ref
        members.append(entry)
    if issues:
        raise BundleError(issues)
    t = team.team.model_dump(mode="json", exclude_none=True, by_alias=True)
    t.pop("extends", None)
    t.pop("base_version", None)
    t["members"] = members
    # Requirements are by module; the bundle's own agents become user agents on import, which need no module.
    t["requires_modules"] = [r for r in t.get("requires_modules", [])]
    files["team.yaml"] = _yaml(t)
    files["culture.md"] = (t.get("culture") or "").encode("utf-8")
    manifest = {"format": FORMAT, "team": team_ref, "team_id": t["id"], "created_at": int(time.time()),
                "requires_modules": t["requires_modules"], "agents": sorted(copied.values()),
                "files": {p: _sha(d) for p, d in sorted(files.items())}, "skills": skills}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
        for p, d in sorted(files.items()):
            z.writestr(p, d)
    return buf.getvalue()


def _safe(path: str) -> bool:
    p = PurePosixPath(path)
    return not (p.is_absolute() or ".." in p.parts or "\\" in path or ":" in path or path.startswith("/"))


def read(data: bytes) -> tuple[dict, dict[str, bytes]]:
    """(manifest, files). Checks size, paths and every hash; raises BundleError naming each problem."""
    if len(data) > MAX_BUNDLE_BYTES:
        raise BundleError([f"bundle is larger than {MAX_BUNDLE_BYTES // (1024 * 1024)} MB"])
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise BundleError(["not a .memexteam bundle (not a zip file)"])
    names = [n for n in z.namelist() if not n.endswith("/")]
    if len(names) > MAX_FILES:
        raise BundleError([f"bundle has more than {MAX_FILES} files"])
    bad = [n for n in names if not _safe(n)]
    if bad:
        raise BundleError([f"unsafe path in bundle: {n}" for n in bad])
    if "manifest.json" not in names:
        raise BundleError(["bundle has no manifest.json"])
    try:
        manifest = json.loads(z.read("manifest.json"))
    except ValueError:
        raise BundleError(["manifest.json is not valid JSON"])
    if manifest.get("format") != FORMAT:
        raise BundleError([f"manifest format must be {FORMAT!r}"])
    listed = manifest.get("files") or {}
    files = {n: z.read(n) for n in names if n != "manifest.json"}
    issues = [f"{p}: hash does not match the manifest" for p, d in files.items() if p in listed and _sha(d) != listed[p]]
    issues += [f"{p}: in the bundle but not in the manifest" for p in files if p not in listed]
    issues += [f"{p}: listed in the manifest but missing" for p in listed if p not in files]
    for name, h in (manifest.get("skills") or {}).items():
        sk = {p[len(f"skills/{name}/"):]: d for p, d in files.items() if p.startswith(f"skills/{name}/")}
        if not sk:
            issues.append(f"skill {name}: no files")
        elif skill_hash(sk) != h:
            issues.append(f"skill {name}: hash does not match the manifest")
    if issues:
        raise BundleError(issues)
    return manifest, files


def preview(reg, data: bytes) -> dict:
    """What install would do, after checking the bundle. Writes nothing."""
    from .routes import check
    manifest, files = read(data)
    team = yaml.safe_load(files["team.yaml"])
    agents = {p[len("agents/"):-len(".yaml")]: yaml.safe_load(d) for p, d in files.items()
              if p.startswith("agents/") and p.endswith(".yaml")}
    staged = _staged(team, agents)
    issues = []
    for aid, spec in staged["agents"].items():
        issues += check(reg, "agents", spec)
    if not issues:
        issues += _check_team_with_agents(reg, staged)
    have = set(reg.agent_refs()) | set(reg.team_refs())
    replaces = sorted([f"user:{a}" for a in agents if f"user:{a}" in have]
                      + ([f"user:{team['id']}"] if f"user:{team['id']}" in have else []))
    return {"team": manifest["team"], "team_id": team["id"], "agents": sorted(agents), "issues": issues,
            "replaces": replaces,
            "requires_modules": manifest.get("requires_modules", []),
            "skills": [{"name": n, "sha256": h} for n, h in sorted((manifest.get("skills") or {}).items())]}


def _staged(team: dict, agents: dict[str, dict]) -> dict:
    team = dict(team)
    team["members"] = [{**m, "agent_ref": f"user:{m['agent_ref'].split(':', 1)[1]}"} if m["agent_ref"].startswith("bundle:")
                       else m for m in team.get("members", [])]
    return {"team": team, "agents": agents}


def _check_team_with_agents(reg, staged: dict) -> list[str]:
    """Load the team beside its bundled agents in a scratch copy of user storage."""
    import shutil
    import tempfile
    from .registry import SpecRegistry
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if reg.user_dir and reg.user_dir.is_dir():
            shutil.copytree(reg.user_dir, root, dirs_exist_ok=True)
        (root / "agents").mkdir(parents=True, exist_ok=True)
        (root / "teams").mkdir(parents=True, exist_ok=True)
        for aid, spec in staged["agents"].items():
            (root / "agents" / f"{aid}.yaml").write_bytes(_yaml(spec))
        (root / "teams" / f"{staged['team']['id']}.yaml").write_bytes(_yaml(staged["team"]))
        trial = SpecRegistry(reg.modules, user_dir=root, project_dir=reg.project_dir, context=reg.context)
        try:
            trial.team(f"user:{staged['team']['id']}")
        except Exception as exc:
            return list(getattr(exc, "issues", [str(exc)]))
    return []


def install(reg, data: bytes, approved_skills: list[str], skills_root: Path) -> dict:
    """Write the bundle's specs and skills. Every bundled skill must be approved (by hash) first."""
    from .routes import _write
    plan = preview(reg, data)
    if plan["issues"]:
        raise BundleError(plan["issues"])
    pending = [s for s in plan["skills"] if s["sha256"] not in set(approved_skills or [])]
    if pending:
        raise BundleError([f"skill {s['name']} needs your approval before it can be installed" for s in pending])
    manifest, files = read(data)
    team = yaml.safe_load(files["team.yaml"])
    agents = {p[len("agents/"):-len(".yaml")]: yaml.safe_load(d) for p, d in files.items()
              if p.startswith("agents/") and p.endswith(".yaml")}
    staged = _staged(team, agents)
    written_skills = []
    for s in plan["skills"]:
        dest = skills_root / s["name"]
        for p, d in files.items():
            if p.startswith(f"skills/{s['name']}/"):
                target = dest / p[len(f"skills/{s['name']}/"):]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(d)
        written_skills.append(str(dest))
    for spec in staged["agents"].values():
        _write(reg, "agents", spec)
    _write(reg, "teams", staged["team"])
    return {"team": f"user:{staged['team']['id']}", "agents": [f"user:{a}" for a in sorted(agents)], "skills": written_skills}
