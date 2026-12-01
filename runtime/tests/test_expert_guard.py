"""G1: an expert's tools are a hard read-only allowlist, enforced at the gate and at the executor."""
from __future__ import annotations

import asyncio
import logging
import threading
from pathlib import Path

import pytest

import specs.runtime as rt
import swarm_run_event_store
from coordination import work_item_bridge as bridge
from dev_harness import approval_service
from dev_harness.permissions import ExpertGate, expert_tool_defs, guard_expert_executor
from dev_harness.tool_defs import DEV_TOOL_DEFINITIONS
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from work_items import store
from work_items.models import WorkItemError

REPO = Path(__file__).resolve().parents[2]
DENIED = ["write_file", "edit_file", "run_command", "git", "promote_todo", "Task", "TodoWrite"]


def test_gate_refuses_every_mutating_tool_and_logs_it(caplog):
    gate = ExpertGate("user:tax")
    with caplog.at_level(logging.WARNING, logger="dev_harness.permissions.expert"):
        for name in DENIED:
            allowed, reason = gate.check(name)
            assert not allowed and "not available to an expert" in reason
    assert caplog.text.count("user:tax attempted") == len(DENIED)
    for name in ("read_file", "grep", "glob", "list_directory", "kb_search", "web_search", "web_fetch"):
        assert gate.check(name) == (True, "")
    assert not gate.auto_approve("read_file")
    assert ExpertGate("user:tax", mode="bypass").mode == "default", "an expert never bypasses"


def test_executor_refuses_even_when_the_gate_is_skipped(caplog):
    calls = []

    async def inner(call_id, name, args):
        calls.append(name)
        return "ran"

    guarded = guard_expert_executor(inner, "user:tax")
    with caplog.at_level(logging.WARNING, logger="dev_harness.permissions.expert"):
        out = asyncio.run(guarded("c1", "write_file", {"path": "x", "content": "y"}))
        bash = asyncio.run(guarded("c2", "run_command", {"command": "rm -rf /"}))
    assert out.startswith("Error:") and bash.startswith("Error:") and calls == []
    assert "attempted write_file" in caplog.text and "attempted run_command" in caplog.text
    assert asyncio.run(guarded("c3", "read_file", {"path": "x"})) == "ran" and calls == ["read_file"]


def test_an_expert_is_only_offered_read_tools():
    names = {t["function"]["name"] for t in expert_tool_defs(DEV_TOOL_DEFINITIONS)}
    assert names and not names & set(DENIED)


EXPERT = ("spec: agent/1\nid: tax\nversion: 1.0.0\nname: Tax expert\nkind: expert\nrole: coder\n"
          "expert:\n  domain: tax\n  charter: Answer tax questions with sources.\n"
          "tools:\n  allow: [read_file, grep, web_search]\n")
TEAM = ("spec: team/1\nid: code\nversion: 1.0.0\nname: Code\nextends: core:code\nbase_version: 1.0.0\n")


class Worker:
    def __init__(self, wid, role="coder"):
        self.worker_id, self.role, self.task = wid, role, "Check the VAT rules"
        self.work_item_id = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, worker, mode):
        self.coordination_id, self.owner_id, self.run_mode = "coord-g1", "alice", mode
        self.workers = {worker.worker_id: worker}

    def is_cancelled(self):
        return False


@pytest.fixture
def deployed_expert(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()
    user = tmp_path / "user"
    (user / "agents").mkdir(parents=True)
    (user / "agents" / "tax.yaml").write_text(EXPERT, encoding="utf-8")
    reg = SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"), user_dir=user, context=rt._context())
    monkeypatch.setattr(rt, "_registry", reg)
    from specs.routes import deploy_overlay, _write
    coder_slot = next(m.id for m in reg.team("core:code").members if m.agent.role == "coder")
    _write(reg, "teams", deploy_overlay(reg, "core:code", coder_slot, "user:tax"))
    return reg


def test_a_deployed_expert_runs_as_an_expert(deployed_expert):
    cfg = rt.worker_config("coder", "code")
    assert cfg.source == "user:tax" and cfg.kind == "expert"
    assert rt.worker_config("coder", "plan").kind == "worker"


def test_an_expert_cannot_claim_a_work_item(deployed_expert):
    s = Session(Worker("w1"), "code")
    assert bridge.claim_for_worker(s, "w1") is None
    assert store.list_items("coord-g1", "alice") == []
    item = store.create("coord-g1", "alice", title="t", body="", destination="coder")
    with pytest.raises(WorkItemError):
        store.claim(item, "expert:tax")
    assert bridge.claim_for_worker(Session(Worker("w2"), "plan"), "w2") is not None, "non-experts still claim"


def test_an_expert_cannot_submit_an_approval():
    with pytest.raises(PermissionError):
        approval_service.decide(call_id="c1", owner_id="alice", approved=True, decided_by="expert:tax")
