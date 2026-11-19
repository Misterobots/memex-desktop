import sys
import types
from pathlib import Path
import pytest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agents"))
from coordination import recovery
from coordination.checkpoint_store import CheckpointStore, CheckpointError


@pytest.fixture
def saved(monkeypatch, tmp_path):
    monkeypatch.setattr(recovery, "data_dir", lambda: tmp_path)
    state = {"session_id": "chat", "status": "interrupted", "contract": {
        "user_input": "original goal", "workspace_ready": True, "host_path": str(tmp_path),
        "gauntlet_bar": "original criteria", "options": {"dev_mode": True}},
        "workers": [{"worker_id": "done", "state": "completed"}, {"worker_id": "uncertain", "state": "running"}]}
    store = CheckpointStore(tmp_path / "coordinator_checkpoints")
    store.save("owner", "run", state)
    return store, state


def test_recovery_validates_owner_conversation_and_workspace(saved):
    store, state = saved
    for owner, chat in [("other", "chat"), ("owner", "other")]:
        with pytest.raises(CheckpointError): recovery.inspect_recovery(owner, "run", chat)
    state["contract"]["host_path"] += "/missing"
    store.save("owner", "run", state)
    with pytest.raises(CheckpointError, match="workspace is unavailable"):
        recovery.inspect_recovery("owner", "run", "chat")


def test_resume_requires_exact_replay_selection_and_preserves_contract(saved, monkeypatch):
    calls = []
    def coordinate(**kwargs):
        calls.append(kwargs)
        yield {"type": "response", "content": "verified"}
    monkeypatch.setitem(sys.modules, "coordination.orchestrator", types.SimpleNamespace(coordinate_task=coordinate))
    for selection in ([], ["done"], ["uncertain", "done"]):
        with pytest.raises(CheckpointError): list(recovery.resume_events("owner", "run", "chat", selection))
    assert not calls
    first = recovery.resume_events("owner", "run", "chat", ["uncertain"])
    next(first)
    with pytest.raises(CheckpointError, match="already being resumed"):
        list(recovery.resume_events("owner", "run", "chat", ["uncertain"]))
    assert list(first)[-1]["content"] == "verified"
    assert calls[0]["coordination_id"] == "run"
    assert calls[0]["user_input"] == "original goal"
    assert calls[0]["gauntlet_bar"] == "original criteria"
    assert calls[0]["dev_mode"] is True
    assert not recovery._resuming


def test_resume_http_stream_uses_desktop_delta_envelope(saved, monkeypatch):
    import ast
    import json
    from fastapi import FastAPI, Request, HTTPException
    from fastapi.testclient import TestClient
    from pydantic import BaseModel
    class ChatRequest(BaseModel):
        coordinator_resume: dict
        user_id: str | None = None
        session_id: str = "chat"
    source = Path(__file__).resolve().parents[1] / "agents" / "main.py"
    node = next(n for n in ast.parse(source.read_text(encoding="utf-8")).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "chat_completions")
    node.decorator_list = []
    namespace = {"ChatRequest": ChatRequest, "Request": Request, "HTTPException": HTTPException,
                 "_enforce_chat_features": lambda *args: None, "_apply_model_policy": lambda *args: None,
                 "_resolve_owner_id": lambda user, request: request.headers.get("x-owner")}
    monkeypatch.setitem(sys.modules, "church", types.SimpleNamespace(chat_swarm=None))
    monkeypatch.setattr(recovery, "resume_events", lambda *args: iter([
        {"type": "status", "content": "Restored"}, {"type": "error", "content": "Verifier unavailable"}]))
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(source), "exec"), namespace)
    app = FastAPI()
    app.post("/v1/chat/completions")(namespace["chat_completions"])
    client = TestClient(app)
    payload = {"session_id": "chat", "coordinator_resume": {"coordination_id": "run", "replay_worker_ids": ["uncertain"]}}
    response = client.post("/v1/chat/completions", json=payload, headers={"x-owner": "owner"})
    assert response.status_code == 200
    chunks = [line[6:] for line in response.text.splitlines() if line.startswith("data: ")]
    assert chunks[-1] == "[DONE]"
    assert [json.loads(line)["choices"][0]["delta"]["type"] for line in chunks[:-1]] == ["status", "error"]
    denied = client.post("/v1/chat/completions", json=payload, headers={"x-owner": "other"})
    assert denied.status_code == 409
