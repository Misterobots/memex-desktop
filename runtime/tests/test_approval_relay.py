"""Approvals come only from the user; blocked workers relay the exact decision (plan task B4)."""
import asyncio

import pytest

from dev_harness import approval_service


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    approval_service.init_table()
    approval_service.request(owner_id="alice", session_id="s", task_id=None, call_id="c1",
                             tool_name="run_command", arguments={"command": "ls"},
                             permission_mode="ask", expires_at=10**10)
    return approval_service


@pytest.mark.parametrize("actor", ["system:timeout", "worker-3", "swarm:coder", "agent:x", "tool:web_fetch",
                                   "expert:security", "pioneer:Knuth", "coordinator"])
def test_non_user_actor_cannot_approve(store, actor):
    with pytest.raises(PermissionError):
        store.decide(call_id="c1", owner_id="alice", approved=True, decided_by=actor)
    assert store.get("c1", "alice")["decision"] == "pending"


def test_timeout_may_still_deny(store):
    out = store.decide(call_id="c1", owner_id="alice", approved=False, decided_by="system:timeout")
    assert out["decision"] == "denied"


def test_the_user_can_approve(store):
    assert store.decide(call_id="c1", owner_id="alice", approved=True, decided_by="alice")["decision"] == "approved"


def test_blocked_worker_decision_reaches_user_verbatim(monkeypatch):
    from types import SimpleNamespace
    import dev_harness.loop as loop_mod
    import providers.coordination_client as cc
    from coordination import devharness_worker as dw

    text = ("Stopped at the install gate.\n\nCHANGED: none\nEVIDENCE: call_9 install_tool pending\n"
            "NOT CHECKED: build\nUNCERTAINTY: none\nNEXT: BLOCKED: needs approval to install ffmpeg 7.1 via winget")

    class FakeHarness:
        def __init__(self, max_iterations, **_kw):
            pass

        async def run(self, history, tool_defs, executor, router):
            yield SimpleNamespace(type="content", content=text, data=None)

    events = []
    monkeypatch.setattr(loop_mod, "DevHarness", FakeHarness)
    monkeypatch.setattr(cc, "devharness_provider", lambda *a, **k: object())

    class Q:
        def put_nowait(self, d):
            events.append(d)

    asyncio.run(dw._run_async("s", Q(), "coder", "sys", "m", [], "do it"))
    needs = [e for e in events if e.get("type") == "needs_user"]
    assert len(needs) == 1
    assert needs[0]["decision"] == "needs approval to install ffmpeg 7.1 via winget"


def test_worker_and_main_prompts_carry_the_relay_rules():
    from coordination.devharness_worker import _ROLE_SYSTEM, compose_worker_system
    from prompts.hivecode import HIVECODE_SYSTEM_PROMPT
    worker = compose_worker_system("coder", _ROLE_SYSTEM["coder"], None)
    assert "NEXT: BLOCKED: needs <the exact decision>" in worker
    assert "A yes covers only the prompt it answered" in worker
    assert "never answer one on their behalf" in HIVECODE_SYSTEM_PROMPT
