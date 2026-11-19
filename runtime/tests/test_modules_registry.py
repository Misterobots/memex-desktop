"""A0.5 module registry: discovery, enable/disable, missing requirements, in-repo modules."""
from __future__ import annotations

import json
import textwrap
from pathlib import Path

import pytest

from modules import ModuleRegistry
from modules.manifest import Requirement
from modules.registry import default_module_roots


def _module(root: Path, mid: str, body: str = "", version: str = "1.0.0") -> Path:
    d = root / mid
    d.mkdir(parents=True)
    (d / "module.yaml").write_text(
        f"id: {mid}\nversion: {version}\nname: {mid.title()}\n" + textwrap.dedent(body), encoding="utf-8")
    return d


@pytest.fixture
def roots(tmp_path):
    mods = tmp_path / "modules"
    core = _module(mods, "core", "provides:\n  agent_specs: [specs/agents/*.yaml]\n")
    (core / "specs" / "agents").mkdir(parents=True)
    (core / "specs" / "agents" / "coder.yaml").write_text("id: coder\n", encoding="utf-8")
    g = _module(mods, "gauntlet", "requires_core: '>=1'\nrequires_modules: [core>=1]\n"
                "provides:\n  agent_specs: [specs/agents/*.yaml]\n")
    (g / "specs" / "agents").mkdir(parents=True)
    (g / "specs" / "agents" / "critic.yaml").write_text("id: critic\n", encoding="utf-8")
    _module(mods, "optional", "enabled_by_default: false\n")
    return mods, tmp_path / "data" / "modules"


def test_discovers_every_module(roots):
    mods, state = roots
    reg = ModuleRegistry([mods], state)
    assert sorted(reg.modules) == ["core", "gauntlet", "optional"]
    assert reg.errors == []


def test_enabled_by_default_and_provides(roots):
    reg = ModuleRegistry(*[[roots[0]], roots[1]])
    assert reg.is_enabled("gauntlet") and not reg.is_enabled("optional")
    provided = reg.provides("agent_specs")
    assert [p.name for p in provided["core"]] == ["coder.yaml"]
    assert [p.name for p in provided["gauntlet"]] == ["critic.yaml"]
    assert "optional" not in provided


def test_disable_and_enable_persist_under_data_dir(roots):
    mods, state = roots
    reg = ModuleRegistry([mods], state)
    reg.disable("gauntlet")
    reg.enable("optional")
    again = ModuleRegistry([mods], state)
    assert not again.is_enabled("gauntlet") and again.is_enabled("optional")
    assert "gauntlet" not in again.provides("agent_specs")
    saved = json.loads((state / "state.json").read_text(encoding="utf-8"))
    assert saved["enabled"] == {"gauntlet": False, "optional": True}
    # Module folders stay untouched: only the manifest and specs are in them.
    assert sorted(p.name for p in (mods / "gauntlet").iterdir()) == ["module.yaml", "specs"]


def test_core_cannot_be_disabled(roots):
    reg = ModuleRegistry([roots[0]], roots[1])
    with pytest.raises(ValueError):
        reg.disable("core")
    with pytest.raises(KeyError):
        reg.enable("nope")


def test_missing_required_module_is_named(roots):
    mods, state = roots
    _module(mods, "deepseek", "requires_modules: [core>=1, gauntlet>=2, harness-kit]\n")
    reg = ModuleRegistry([mods], state)
    st = reg.status("deepseek")
    assert not st.usable
    msgs = [str(m) for m in st.missing]
    assert "deepseek requires module gauntlet>=2 (version 1.0.0 is too old)" in msgs
    assert "deepseek requires module harness-kit (not installed)" in msgs
    assert "deepseek" not in reg.provides("agent_specs")


def test_disabled_dependency_is_named(roots):
    mods, state = roots
    reg = ModuleRegistry([mods], state)
    reg.disable("gauntlet")
    missing = reg.check([Requirement("gauntlet")], owner="team:gauntlet")
    assert [str(m) for m in missing] == ["team:gauntlet requires module gauntlet (disabled)"]


def test_corrupt_state_falls_back_to_defaults(roots):
    mods, state = roots
    state.mkdir(parents=True)
    (state / "state.json").write_text("{not json", encoding="utf-8")
    assert ModuleRegistry([mods], state).is_enabled("gauntlet")


def test_duplicate_module_id_across_roots_rejected(roots, tmp_path):
    mods, state = roots
    other = tmp_path / "installed"
    _module(other, "gauntlet")
    reg = ModuleRegistry([mods, other], state)
    assert reg.modules["gauntlet"].root == mods / "gauntlet"
    assert any("already provided" in str(e) for e in reg.errors)


def test_in_repo_modules_load(tmp_path):
    reg = ModuleRegistry([default_module_roots()[0]], tmp_path)
    assert {"core", "collective", "gauntlet"} <= set(reg.modules)
    assert reg.errors == []
    assert all(reg.status(m).usable for m in ("core", "collective", "gauntlet"))


def test_missing_data_dir_env_is_explicit(monkeypatch, roots):
    monkeypatch.delenv("MEMEX_DATA_DIR", raising=False)
    with pytest.raises(RuntimeError, match="MEMEX_DATA_DIR"):
        ModuleRegistry([roots[0]])
