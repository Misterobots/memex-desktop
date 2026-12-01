"""Built-in specs shipped in modules/ validate and reproduce today's behaviour (plan task A2)."""
import subprocess
import sys
from pathlib import Path

import pytest

from coordination.devharness_worker import _ROLE_ALLOWED_TOOLS, _ROLE_SYSTEM
from coordination.pioneers import WORKER_PIONEERS
from dev_harness.loop import _MAX_PARALLEL_TASKS
from modules.registry import ModuleRegistry
from prompts.role_contracts import CONTRACTS
from specs import SpecRegistry

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def reg(tmp_path_factory):
    modules = ModuleRegistry([REPO / "modules"], tmp_path_factory.mktemp("state"))
    for mid in ("core", "collective", "gauntlet"):
        modules.enable(mid)
    return SpecRegistry(modules)


def test_generated_specs_match_runtime_constants():
    r = subprocess.run([sys.executable, "-I", str(REPO / "runtime/tools/gen_builtin_specs.py"), "--check"],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_every_builtin_spec_validates(reg):
    assert reg.validate_all() == []
    assert set(reg.team_refs()) == {"core:code", "core:plan", "collective:collective", "gauntlet:gauntlet"}


@pytest.mark.parametrize("role", sorted(_ROLE_SYSTEM))
def test_worker_spec_reproduces_prompt_tools_personas_contract(reg, role):
    a = reg.agent(f"core:{role}")
    assert a.guidance.notes == _ROLE_SYSTEM[role]
    assert set(a.tools.allow) == set(_ROLE_ALLOWED_TOOLS[role])
    assert [p.name for p in a.persona.pool] == [p["name"] for p in WORKER_PIONEERS[role]]
    assert a.persona.assign == "claim"
    c = CONTRACTS[role]
    assert (a.guidance.contract.owns, a.guidance.contract.done_means, a.guidance.contract.returns,
            a.guidance.contract.never) == (c.owns, c.done_means, c.returns, list(c.never))


@pytest.mark.parametrize("team", ["core:code", "core:plan", "collective:collective", "gauntlet:gauntlet"])
def test_teams_keep_parallel_cap_and_user_judge(reg, team):
    t = reg.team(team)
    assert t.team.max_parallel == _MAX_PARALLEL_TASKS and t.team.judge == "user"
    assert sum(m.agent.kind == "coordinator" for m in t.members) == 1


def test_gauntlet_has_one_repair_round_and_a_critic(reg):
    t = reg.team("gauntlet:gauntlet")
    assert t.team.loop.params["max_repair_rounds"] == 1
    assert {m.agent.kind for m in t.members} >= {"coordinator", "critic"}


def test_collective_lead_uses_coordinator_slot(reg):
    lead = next(m for m in reg.team("collective:collective").members if m.id == "lead")
    assert lead.agent.model.routing_slot == "collective.coordinator"


def test_disabling_gauntlet_hides_its_team(tmp_path):
    modules = ModuleRegistry([REPO / "modules"], tmp_path)
    modules.disable("gauntlet")
    assert "gauntlet:gauntlet" not in SpecRegistry(modules).team_refs()


def test_packaged_app_ships_modules_where_the_registry_looks():
    import json
    resources = json.loads((REPO / "package.json").read_text(encoding="utf-8"))["build"]["extraResources"]
    entries = {(r["from"], r["to"]) for r in resources}
    # registry.default_module_roots() is parents[3] of harness/agents/modules/registry.py,
    # i.e. <resources>/modules in the packaged app and <repo>/modules in a checkout.
    assert ("runtime/agents", "harness/agents") in entries
    assert ("modules", "modules") in entries
