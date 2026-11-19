"""A0.5 module.yaml validation: invalid manifests are rejected with a path per problem."""
from __future__ import annotations

from pathlib import Path

import pytest

from modules import ManifestError, ModuleRegistry, parse_manifest

ROOT = Path("/x/demo")
GOOD = {"id": "demo", "version": "1.2.0", "name": "Demo",
        "requires_core": ">=1", "requires_modules": ["gauntlet>=1"],
        "provides": {"agent_specs": ["specs/agents/*.yaml"]}}


def _issues(data) -> dict[str, str]:
    with pytest.raises(ManifestError) as exc:
        parse_manifest(data, ROOT)
    return dict(exc.value.issues)


def test_valid_manifest_parses():
    m = parse_manifest(GOOD, ROOT)
    assert m.id == "demo" and m.requires_core and str(m.requires_core) == "core>=1"
    assert [str(r) for r in m.requires_modules] == ["gauntlet>=1"]
    assert m.provides["agent_specs"] == ("specs/agents/*.yaml",) and m.provides["skills"] == ()
    assert m.enabled_by_default is True


@pytest.mark.parametrize("patch,path", [
    ({"surprise": 1}, "surprise"),
    ({"id": "Demo"}, "id"),
    ({"id": "other"}, "id"),
    ({"version": "1"}, "version"),
    ({"name": " "}, "name"),
    ({"requires_core": "<2"}, "requires_core"),
    ({"requires_modules": "core"}, "requires_modules"),
    ({"requires_modules": ["core>>1"]}, "requires_modules[0]"),
    ({"requires_modules": ["demo"]}, "requires_modules[0]"),
    ({"enabled_by_default": "yes"}, "enabled_by_default"),
    ({"provides": {"widgets": []}}, "provides.widgets"),
    ({"provides": {"skills": "a"}}, "provides.skills"),
    ({"provides": {"skills": ["../escape/*"]}}, "provides.skills[0]"),
    ({"provides": {"skills": ["C:/abs/*"]}}, "provides.skills[0]"),
])
def test_invalid_field_rejected_with_path(patch, path):
    assert path in _issues({**GOOD, **patch})


def test_all_problems_reported_at_once():
    issues = _issues({"id": "BAD", "version": "x", "extra": True})
    assert {"id", "version", "name", "extra"} <= set(issues)


def test_non_mapping_rejected():
    assert "$" in _issues(["not", "a", "mapping"])


def test_registry_skips_invalid_manifest(tmp_path):
    mods = tmp_path / "modules"
    (mods / "core").mkdir(parents=True)
    (mods / "core" / "module.yaml").write_text("id: core\nversion: 1.0.0\nname: Core\n", encoding="utf-8")
    (mods / "broken").mkdir()
    (mods / "broken" / "module.yaml").write_text("id: broken\nversion: one\nname: B\nbogus: 1\n", encoding="utf-8")
    (mods / "notyaml").mkdir()
    (mods / "notyaml" / "module.yaml").write_text("id: [unclosed\n", encoding="utf-8")
    reg = ModuleRegistry([mods], tmp_path / "state")
    assert list(reg.modules) == ["core"]
    assert len(reg.errors) == 2
    broken = next(e for e in reg.errors if "broken" in e.source)
    assert {"version", "bogus"} <= dict(broken.issues).keys()
