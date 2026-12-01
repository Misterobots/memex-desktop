"""J3: a member's peer_policy limits what it may do to other members' work items, enforced in the executor."""
from __future__ import annotations

import logging
import threading
from pathlib import Path

import pytest

import specs.runtime as rt
import swarm_run_event_store
from coordination import peer_policy
from coordination import work_item_bridge as bridge
from modules.registry import ModuleRegistry
from specs import SpecRegistry
from specs.schema import TeamSpec
from work_items import store

REPO = Path(__file__).resolve().parents[2]


class Worker:
    def __init__(self, wid, role):
        self.worker_id, self.role, self.task = wid, role, "Review the API"
        self.work_item_id = None
        self.cancel_flag = threading.Event()


class Session:
    def __init__(self, *workers):
        self.coordination_id, self.owner_id, self.run_mode = "coord-j3", "alice", "code"
        self.workers = {w.worker_id: w for w in workers}


def team_with(policy: str) -> str:
    return ("spec: team/1\nid: code\nversion: 1.0.0\nname: Code\nextends: core:code\nbase_version: 1.0.0\n"
            "members:\n  - {id: lead, agent_ref: core:coordinator}\n  - {id: coder, agent_ref: core:coder}\n"
            f"  - {{id: architect, agent_ref: core:architect, peer_policy: {policy}}}\n"
            "edges: []\n")


@pytest.fixture
def team(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    store.init_table()
    swarm_run_event_store.init_table()
    monkeypatch.setattr(bridge, "RETRY_BASE_DELAY", 0)

    def install(policy: str):
        user = tmp_path / "user"
        (user / "teams").mkdir(parents=True, exist_ok=True)
        (user / "teams" / "code.yaml").write_text(team_with(policy), encoding="utf-8")
        monkeypatch.setattr(rt, "_registry", SpecRegistry(ModuleRegistry([REPO / "modules"], tmp_path / "state"),
                                                          user_dir=user, context=rt._context()))
    return install


def coder_item() -> str:
    return store.create("coord-j3", "alice", title="Add endpoint", body="", destination="coder")


def test_an_advise_level_peer_cant_modify_another_members_item(team, caplog):
    team("advise")
    item = coder_item()
    peer = Worker("w-arch", "architect")
    peer.work_item_id = item  # e.g. a handover pointed it at the coder's item
    s = Session(peer)
    with caplog.at_level(logging.WARNING, logger="agents.coordination.peer_policy"):
        mine = bridge.claim_for_worker(s, "w-arch")
    assert store.get_item(item, "alice")["state"] == "open", "the coder's item is untouched"
    assert mine != item and store.get_item(mine, "alice")["parent_id"] == item
    assert store.get_item(mine, "alice")["destination"] == "architect"
    assert "peer_policy advise" in peer.peer_refusal and "may not change" in caplog.text
    # It may still advise.
    assert peer_policy.advise(s, "w-arch", item, "Use pagination.")["ok"] is True
    assert s.peer_advice[0]["text"] == "Use pagination."


def test_no_intervention_cant_even_advise_and_full_can_claim(team):
    team("no-intervention")
    item = coder_item()
    s = Session(Worker("w-arch", "architect"))
    out = peer_policy.advise(s, "w-arch", item, "x")
    assert out["ok"] is False and "may not advise" in out["reason"]
    team("full")
    peer = Worker("w-arch2", "architect")
    peer.work_item_id = coder_item()
    assert bridge.claim_for_worker(Session(peer), "w-arch2") == peer.work_item_id


def test_own_items_are_always_allowed_and_the_default_is_full(team):
    team("no-intervention")
    own = store.create("coord-j3", "alice", title="Design", body="", destination="architect")
    w = Worker("w-arch", "architect")
    w.work_item_id = own
    assert bridge.claim_for_worker(Session(w), "w-arch") == own
    assert peer_policy.policy_for("coder", "code") == "full"
    assert peer_policy.policy_for("architect", "code") == "no-intervention"
    assert peer_policy.policy_for("architect", "plan") == "full"


def test_peer_policy_is_validated_in_the_spec():
    import yaml
    base = yaml.safe_load((REPO / "modules/core/specs/teams/code.yaml").read_text(encoding="utf-8"))
    base["members"][0]["peer_policy"] = "meddle"
    with pytest.raises(ValueError):
        TeamSpec.model_validate(base)
    assert peer_policy.allowed("advise", "advise", own=False) and not peer_policy.allowed("advise", "modify", own=False)
