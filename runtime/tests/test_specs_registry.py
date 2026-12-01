"""Spec registry: discovery, overlays, refs and every validation rule (plan task A1)."""
from pathlib import Path

import pytest

from modules.registry import ModuleRegistry
from specs import SpecError, SpecRegistry, ValidationContext, merge

CODER = """spec: agent/1
id: coder
version: 1.0.0
name: Coder
kind: worker
role: coder
model: {routing_slot: code}
tools: {allow: [read_file, edit_file]}
"""
LEAD = """spec: agent/1
id: coordinator
version: 1.0.0
name: Lead
kind: coordinator
role: coordinator
"""
TEAM = """spec: team/1
id: code
version: 1.0.0
name: Code
requires_modules: [core>=1]
members:
  - {id: lead, agent_ref: coordinator}
  - {id: coder, agent_ref: coder, count: auto}
edges:
  - {from: lead, to: coder, kind: delegates_to}
loop: {kind: single}
"""
CRITIC = """spec: agent/1
id: critic
version: 1.0.0
name: Critic
kind: critic
role: critic
"""


def _module(root: Path, mid: str, agents: dict, teams: dict = None, version="1.0.0", default=True):
    d = root / mid
    (d / "specs" / "agents").mkdir(parents=True)
    (d / "specs" / "teams").mkdir(parents=True)
    (d / "module.yaml").write_text(
        f"id: {mid}\nversion: {version}\nname: {mid}\nenabled_by_default: {str(default).lower()}\n"
        + ("" if mid == "core" else "requires_core: core>=1\n")
        + "provides:\n  agent_specs: [specs/agents/*.yaml]\n  team_specs: [specs/teams/*.yaml]\n",
        encoding="utf-8")
    for name, body in agents.items():
        (d / "specs" / "agents" / f"{name}.yaml").write_text(body, encoding="utf-8")
    for name, body in (teams or {}).items():
        (d / "specs" / "teams" / f"{name}.yaml").write_text(body, encoding="utf-8")


@pytest.fixture
def env(tmp_path):
    mods = tmp_path / "modules"
    _module(mods, "core", {"coder": CODER, "coordinator": LEAD}, {"code": TEAM})
    _module(mods, "gauntlet", {"critic": CRITIC})
    user, project = tmp_path / "user", tmp_path / "project"
    for p in (user / "agents", user / "teams", project / "agents", project / "teams"):
        p.mkdir(parents=True)

    def make(context=None):
        return SpecRegistry(ModuleRegistry([mods], tmp_path / "state"), user_dir=user,
                            project_dir=project, context=context)
    return make, mods, user, project


def test_discovers_module_specs_with_namespaced_refs(env):
    reg = env[0]()
    assert reg.agent_refs() == ["core:coder", "core:coordinator", "gauntlet:critic"]
    assert reg.team_refs() == ["core:code"]
    assert reg.validate_all() == []


def test_two_modules_may_share_an_id(env):
    make, mods, *_ = env
    (mods / "gauntlet" / "specs" / "agents" / "coder.yaml").write_text(CODER.replace("name: Coder", "name: G"), encoding="utf-8")
    reg = make()
    assert reg.agent("core:coder").name == "Coder" and reg.agent("gauntlet:coder").name == "G"


def test_team_resolves_bare_refs_in_its_own_module(env):
    team = env[0]().team("core:code")
    assert [m.ref for m in team.members] == ["core:coordinator", "core:coder"]
    assert team.members[1].count == "auto"


def test_user_overlay_with_same_id_shadows_base_and_keeps_other_fields(env):
    make, _, user, _ = env
    (user / "agents" / "coder.yaml").write_text(
        "spec: agent/1\nid: coder\nversion: 1.0.0\nname: My Coder\nkind: worker\nrole: coder\n"
        "extends: core:coder\nbase_version: 1.0.0\nmodel: {routing_slot: default}\n", encoding="utf-8")
    a = make().agent("core:coder")
    assert a.name == "My Coder" and a.model.routing_slot == "default"
    assert a.tools.allow == ["read_file", "edit_file"]          # kept from the module spec


def test_project_overlay_beats_user_overlay(env):
    make, _, user, project = env
    for root, name in ((user, "U"), (project, "P")):
        (root / "agents" / "coder.yaml").write_text(
            f"spec: agent/1\nid: coder\nversion: 1.0.0\nname: {name}\nkind: worker\nrole: coder\nextends: core:coder\n",
            encoding="utf-8")
    assert make().agent("core:coder").name == "P"


def test_overlay_with_new_id_is_a_new_spec(env):
    make, _, user, _ = env
    (user / "agents" / "strict.yaml").write_text(
        "spec: agent/1\nid: strict\nversion: 1.0.0\nname: Strict\nkind: critic\nrole: critic\nextends: gauntlet:critic\n",
        encoding="utf-8")
    reg = make()
    assert reg.agent("user:strict").name == "Strict" and reg.agent("gauntlet:critic").name == "Critic"


def test_merge_rule_lists_replace_null_deletes():
    assert merge({"a": {"x": 1, "y": 2}, "l": [1, 2]}, {"a": {"y": None, "z": 3}, "l": [9]}) == {"a": {"x": 1, "z": 3}, "l": [9]}


def test_major_base_bump_flags_overlay(env):
    make, mods, user, _ = env
    (mods / "core" / "specs" / "agents" / "coder.yaml").write_text(CODER.replace("1.0.0", "2.0.0"), encoding="utf-8")
    (user / "agents" / "coder.yaml").write_text(
        "spec: agent/1\nid: coder\nversion: 1.0.0\nname: Mine\nkind: worker\nrole: coder\nextends: core:coder\nbase_version: 1.0.0\n",
        encoding="utf-8")
    team = make().team("core:code")
    assert any("base is now 2.0.0" in f for f in team.flagged)


def test_disabled_module_removes_specs_and_team_names_it(env):
    make, mods, *_ = env
    (mods / "core" / "specs" / "teams" / "g.yaml").write_text(
        "spec: team/1\nid: g\nversion: 1.0.0\nname: G\nrequires_modules: [core>=1, gauntlet>=1]\n"
        "members:\n  - {id: lead, agent_ref: coordinator}\n  - {id: critic, agent_ref: gauntlet:critic}\nloop: {kind: gauntlet}\n",
        encoding="utf-8")
    reg = make()
    reg.modules.disable("gauntlet")
    reg.refresh()
    assert "gauntlet:critic" not in reg.agent_refs()
    with pytest.raises(SpecError) as exc:
        reg.team("core:g")
    assert any("gauntlet" in i and "disabled" in i for i in exc.value.issues)


def test_cross_module_ref_must_be_listed_in_requires_modules(env):
    make, mods, *_ = env
    (mods / "core" / "specs" / "teams" / "g.yaml").write_text(
        "spec: team/1\nid: g\nversion: 1.0.0\nname: G\nrequires_modules: [core>=1]\n"
        "members:\n  - {id: lead, agent_ref: coordinator}\n  - {id: critic, agent_ref: gauntlet:critic}\nloop: {kind: gauntlet}\n",
        encoding="utf-8")
    with pytest.raises(SpecError, match="does not list gauntlet"):
        make().team("core:g")


@pytest.mark.parametrize("patch,needle", [
    ("tools:\n  alow: [x]\n", "alow"),                                   # unknown key
    ("kind: expert\n", "expert: section"),                                # expert without expert:
    ("expert: {domain: d, charter: c}\n", "only allowed on kind: expert"),
    ("model: {routing_slot: code, pinned: {engine: e, model: m}}\n", "not both"),
    ("id: Bad\n", "must match"),
    ("version: '1'\n", "X.Y.Z"),
])
def test_agent_shape_rules(env, patch, needle):
    make, mods, *_ = env
    key = patch.split(":", 1)[0]
    body = "\n".join(l for l in CODER.splitlines() if not l.startswith(key + ":")) + "\n" + patch
    (mods / "core" / "specs" / "agents" / "coder.yaml").write_text(body, encoding="utf-8")
    with pytest.raises(SpecError, match=needle):
        make().agent("core:" + ("Bad" if patch.startswith("id: Bad") else "coder"))


def test_expert_may_not_hold_write_tools(env):
    make, _, user, _ = env
    (user / "agents" / "exp.yaml").write_text(
        "spec: agent/1\nid: exp\nversion: 1.0.0\nname: E\nkind: expert\nrole: expert\n"
        "tools: {allow: [read_file, write_file]}\nexpert: {domain: d, charter: c}\n", encoding="utf-8")
    with pytest.raises(SpecError, match="write_file"):
        make().agent("user:exp")


def test_context_checks(env):
    make, _, user, _ = env
    (user / "agents" / "p.yaml").write_text(
        "spec: agent/1\nid: p\nversion: 1.0.0\nname: P\nkind: worker\nrole: coder\n"
        "model: {pinned: {engine: turing, provider: ollama, model: m}}\ntools: {allow: [teleport]}\n", encoding="utf-8")
    ctx = ValidationContext(routing_slots={"default", "code"}, tool_catalog={"read_file", "edit_file"},
                            provider_ok=lambda p: p in {"ollama"}, ollama_ok=lambda e: e == "local")
    with pytest.raises(SpecError) as exc:
        make(ctx).agent("user:p")
    text = " ".join(exc.value.issues)
    assert "remote Ollama" in text and "teleport" in text
    assert make(ctx).agent("core:coder").model.routing_slot == "code"


def test_unknown_routing_slot_rejected(env):
    with pytest.raises(SpecError, match="routing slot"):
        env[0](ValidationContext(routing_slots={"default"})).agent("core:coder")


@pytest.mark.parametrize("team_patch,needle", [
    ("judge: auto\n", "judge"),
    ("max_parallel: 9\n", "max_parallel"),
    ("loop: {kind: workflow}\n", "needs a workflow"),
])
def test_team_shape_rules(env, team_patch, needle):
    make, mods, *_ = env
    key = team_patch.split(":", 1)[0]
    body = "\n".join(l for l in TEAM.splitlines() if not l.startswith(key + ":")) + "\n" + team_patch
    (mods / "core" / "specs" / "teams" / "code.yaml").write_text(body, encoding="utf-8")
    with pytest.raises(SpecError, match=needle):
        make().team("core:code")


def test_team_needs_exactly_one_coordinator(env):
    make, mods, *_ = env
    (mods / "core" / "specs" / "teams" / "code.yaml").write_text(
        TEAM.replace("  - {id: lead, agent_ref: coordinator}\n", "").replace("  - {from: lead, to: coder, kind: delegates_to}\n", "").replace("edges:\n", "edges: []\n")
        + "", encoding="utf-8")
    body = (mods / "core" / "specs" / "teams" / "code.yaml").read_text().replace("count: auto}", "count: auto}\n  - {id: c2, agent_ref: coder}")
    (mods / "core" / "specs" / "teams" / "code.yaml").write_text(body, encoding="utf-8")
    with pytest.raises(SpecError, match="exactly one coordinator"):
        make().team("core:code")


def test_edge_endpoint_must_be_a_member(env):
    make, mods, *_ = env
    (mods / "core" / "specs" / "teams" / "code.yaml").write_text(TEAM.replace("to: coder", "to: ghost"), encoding="utf-8")
    with pytest.raises(SpecError, match="ghost"):
        make().team("core:code")


def test_overrides_cannot_change_kind(env):
    make, mods, *_ = env
    (mods / "core" / "specs" / "teams" / "code.yaml").write_text(
        TEAM.replace("agent_ref: coder, count: auto}", "agent_ref: coder, count: auto, overrides: {kind: expert}}"), encoding="utf-8")
    with pytest.raises(SpecError, match="cannot change kind"):
        make().team("core:code")


def test_extends_cycle_is_reported(env):
    make, _, user, _ = env
    for a, b in (("x", "y"), ("y", "x")):
        (user / "agents" / f"{a}.yaml").write_text(
            f"spec: agent/1\nid: {a}\nversion: 1.0.0\nname: {a}\nkind: worker\nrole: coder\nextends: user:{b}\n", encoding="utf-8")
    with pytest.raises(SpecError, match="cycle"):
        make().agent("user:x")
