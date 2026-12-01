"""A4: Agent Builder saves user overlays through the runtime, and a deployed agent is the one that runs."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

import specs.runtime as rt
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from specs.routes import router

REPO = Path(__file__).resolve().parents[2]
H = {"X-authentik-uid": "alice"}
AGENT = {"spec": "agent/1", "id": "careful", "version": "1.0.0", "name": "Careful coder", "kind": "worker",
         "role": "coder", "extends": "core:coder", "base_version": "1.0.0",
         "guidance": {"contract": {"never": ["push to main"]}, "notes": "Read twice, write once."},
         "skills": ["tdd"], "builder": {"gear": {"weapon": "x"}, "seat": "coder"}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    user = tmp_path / "user"
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
    monkeypatch.setattr(rt, "_registry", reg)
    app = FastAPI()
    app.include_router(router)
    return TestClient(app), user


def test_save_validates_writes_yaml_and_lists_it(client):
    c, user = client
    assert c.put("/api/v1/specs/agents/careful", json={"data": AGENT}, headers=H).status_code == 200
    saved = yaml.safe_load((user / "agents" / "careful.yaml").read_text(encoding="utf-8"))
    assert saved["guidance"]["notes"] == "Read twice, write once." and saved["builder"]["gear"] == {"weapon": "x"}
    listed = {a["ref"]: a for a in c.get("/api/v1/specs", headers=H).json()["agents"]}
    assert listed["user:careful"]["editable"] and listed["user:careful"]["issues"] == []
    assert not listed["core:coder"]["editable"]
    got = c.get("/api/v1/specs/agents/user:careful", headers=H).json()
    assert got["resolved"]["guidance"]["contract"]["never"] == ["push to main"]


def test_invalid_spec_is_refused_with_named_issues_and_nothing_written(client):
    c, user = client
    bad = {**AGENT, "tools": {"allow": ["teleport"]}}
    r = c.put("/api/v1/specs/agents/careful", json={"data": bad}, headers=H)
    assert r.status_code == 400 and any("teleport" in i for i in r.json()["detail"]["issues"])
    assert not (user / "agents" / "careful.yaml").exists()
    assert c.post("/api/v1/specs/validate", json={"kind": "agents", "data": {**AGENT, "id": "../x"}},
                  headers=H).json()["issues"][0].startswith("id:")
    assert c.put("/api/v1/specs/agents/other", json={"data": AGENT}, headers=H).status_code == 400
    assert c.get("/api/v1/specs", headers={}).status_code == 401


def test_delete_returns_the_spec_for_undo(client):
    c, user = client
    c.put("/api/v1/specs/agents/careful", json={"data": AGENT}, headers=H)
    r = c.delete("/api/v1/specs/agents/careful", headers=H)
    assert r.json()["deleted"]["name"] == "Careful coder"
    assert c.delete("/api/v1/specs/agents/careful", headers=H).status_code == 404
    assert c.put("/api/v1/specs/agents/careful", json={"data": r.json()["deleted"]}, headers=H).status_code == 200


def test_deploy_binds_the_agent_and_the_run_uses_it(client):
    c, user = client
    c.put("/api/v1/specs/agents/careful", json={"data": {**AGENT, "extends": None, "base_version": None}}, headers=H)
    team = c.get("/api/v1/specs/teams/core:code", headers=H).json()["team"]
    slot = next(m["id"] for m in team["members"] if m["role"] == "coder")
    r = c.post("/api/v1/specs/deploy", json={"team_ref": "core:code", "member_id": slot, "agent_ref": "user:careful"},
               headers=H)
    assert r.status_code == 200, r.text
    after = c.get("/api/v1/specs/teams/core:code", headers=H).json()["team"]
    assert next(m for m in after["members"] if m["id"] == slot)["agent_ref"] == "user:careful"
    assert all(m["agent_ref"].startswith("core:") for m in after["members"] if m["id"] != slot)
    cfg = rt.worker_config("coder", "code")
    assert cfg.source == "user:careful" and cfg.notes == "Read twice, write once."
    assert rt.worker_config("coder", "plan").source == "core:coder", "other modes keep the base agent"
    assert rt.worker_config("coder").source == "core:coder"


def test_deploy_into_an_unknown_slot_is_refused(client):
    c, _ = client
    r = c.post("/api/v1/specs/deploy", json={"team_ref": "core:code", "member_id": "nobody", "agent_ref": "core:coder"},
               headers=H)
    assert r.status_code == 400


def test_validate_accepts_yaml_text_and_infers_the_kind(client):
    c, _ = client
    ok = c.post("/api/v1/specs/validate", json={"text": "spec: agent/1\nid: careful\nversion: 1.0.0\nname: C\nkind: worker\nrole: coder\n"}, headers=H).json()
    assert ok == {"kind": "agents", "issues": []}
    bad = c.post("/api/v1/specs/validate", json={"text": "spec: agent/1\nid: x\nversion: 1.0.0\nname: X\nkind: worker\nrole: coder\ntools: {allow: [teleport]}\n"}, headers=H).json()
    assert any("teleport" in i for i in bad["issues"])
    assert c.post("/api/v1/specs/validate", json={"text": "a: [1"}, headers=H).json()["issues"][0].startswith("not valid YAML")
    assert "expected" in c.post("/api/v1/specs/validate", json={"text": "id: x"}, headers=H).json()["issues"][0]


def test_only_the_code_team_starts_as_a_direct_task(client):
    assert rt.direct_task_team_problem("core:code") is None
    assert rt.direct_task_team_problem("user:code") is None
    assert "can't be started as a direct task" in rt.direct_task_team_problem("core:plan")
    assert rt.direct_task_team_problem("nope:x").startswith("unknown team")
