"""The runtime takes worker config from specs, with a safe fallback (plan task A3)."""
from pathlib import Path

import pytest

import specs.runtime as rt
from coordination.devharness_worker import _ROLE_ALLOWED_TOOLS, _ROLE_SYSTEM, compose_worker_system
from modules.registry import ModuleRegistry
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def use_registry(tmp_path, monkeypatch):
    user = tmp_path / "user"
    (user / "agents").mkdir(parents=True)

    def install():
        reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user,
                           context=rt._context())
        monkeypatch.setattr(rt, "_registry", reg)
        return reg
    return install, user


@pytest.mark.parametrize("role", sorted(_ROLE_SYSTEM))
def test_builtin_specs_give_identical_worker_prompt_and_tools(use_registry, role):
    use_registry[0]()
    cfg = rt.worker_config(role)
    assert cfg.source == f"core:{role}"
    assert cfg.notes == _ROLE_SYSTEM[role] and cfg.tools == _ROLE_ALLOWED_TOOLS[role]
    assert compose_worker_system(role, cfg.notes, None, cfg.contract) == compose_worker_system(role, _ROLE_SYSTEM[role], None)


def test_user_overlay_changes_the_worker(use_registry):
    install, user = use_registry
    (user / "agents" / "coder.yaml").write_text(
        "spec: agent/1\nid: coder\nversion: 1.0.0\nname: Careful coder\nkind: worker\nrole: coder\n"
        "extends: core:coder\nbase_version: 1.0.0\n"
        "guidance:\n  contract:\n    never: [push to main]\n"
        "tools:\n  allow: [read_file, edit_file, run_command]\n", encoding="utf-8")
    install()
    cfg = rt.worker_config("coder")
    assert cfg.tools == frozenset({"read_file", "edit_file", "run_command"})
    prompt = compose_worker_system("coder", cfg.notes, None, cfg.contract)
    assert "push to main" in prompt and cfg.notes == _ROLE_SYSTEM["coder"]   # notes kept from the module spec


def test_invalid_overlay_falls_back_to_builtin(use_registry, caplog):
    install, user = use_registry
    (user / "agents" / "coder.yaml").write_text(
        "spec: agent/1\nid: coder\nversion: 1.0.0\nname: X\nkind: worker\nrole: coder\nextends: core:coder\n"
        "tools: {allow: [teleport]}\n", encoding="utf-8")
    install()
    cfg = rt.worker_config("coder")
    assert cfg.source == "builtin" and cfg.tools is None
    assert "invalid" in caplog.text


def test_no_registry_falls_back(monkeypatch):
    monkeypatch.setattr(rt, "get_registry", lambda refresh=False: None)
    assert rt.worker_config("coder").source == "builtin"


def test_unknown_role_uses_builtin(use_registry):
    use_registry[0]()
    assert rt.worker_config("wizard").source == "builtin"


@pytest.mark.parametrize("mode,team", [("code", "core:code"), ("plan", "core:plan"), ("collective", "collective:collective"),
                                       ("gauntlet", "gauntlet:gauntlet"), ("chat", None), ("research", None)])
def test_team_for_mode(mode, team):
    assert rt.team_for_mode(mode) == team


def test_every_mode_team_exists(use_registry):
    reg = use_registry[0]()
    for team in rt.MODE_TEAMS.values():
        assert team in reg.team_refs()
