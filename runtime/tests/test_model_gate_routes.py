"""The chat model gate accepts an Ollama tag the built-in table doesn't list when a route to its engine came with
the request (Collective with a model from a discovered Ollama or a GPU lane), and still refuses it otherwise."""
from __future__ import annotations

import ast
import sys
import types
from pathlib import Path

import pytest
from fastapi import HTTPException

SOURCE = Path(__file__).resolve().parents[1] / "agents" / "main.py"
GEMMA = "mannix/gemma4-26b-agentic:latest"


def gate(monkeypatch, *, allowed=True):
    node = next(n for n in ast.parse(SOURCE.read_text(encoding="utf-8")).body
                if isinstance(n, ast.FunctionDef) and n.name == "_apply_model_policy")
    perms = types.SimpleNamespace(model_allowed=lambda owner, model: allowed)
    monkeypatch.setitem(sys.modules, "user_permissions", types.SimpleNamespace(user_permissions=perms))
    monkeypatch.setitem(sys.modules, "model_registry", types.SimpleNamespace(ensure_model_available=lambda name, host: None))
    monkeypatch.setitem(sys.modules, "providers.model_client", types.SimpleNamespace(provider_of=lambda model, uid: None))
    monkeypatch.setitem(sys.modules, "providers.registry", types.SimpleNamespace(provider_selection=lambda uid, p: None))
    ns = {"HTTPException": HTTPException, "os": __import__("os"), "_DEFAULT_MODEL_ALIASES": set(),
          "_DEFAULT_CHAT_MODEL": "default", "_permission_owner": lambda req: "owner",
          "ChatRequest": object, "Request": object}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(SOURCE), "exec"), ns)
    return ns["_apply_model_policy"]


def request(model, routes=None):
    return types.SimpleNamespace(model=model, role_routes=routes)


HTTP = types.SimpleNamespace(headers={"X-authentik-uid": "u1"})
ROUTE = {"engine_id": "ollama-docker", "engine_kind": "ollama", "base_url": "http://127.0.0.1:60247",
         "runtime_base_url": "http://127.0.0.1:60247", "model": GEMMA}


def test_routed_ollama_tag_is_accepted(monkeypatch):
    req = request(GEMMA, {"coordinator": ROUTE, "critic": ROUTE})
    gate(monkeypatch)(req, HTTP)
    assert req.model == GEMMA


def test_unrouted_unknown_tag_is_refused_with_a_reason(monkeypatch):
    with pytest.raises(HTTPException) as err:
        gate(monkeypatch)(request(GEMMA), HTTP)
    assert err.value.status_code == 400
    assert "no engine route" in err.value.detail and GEMMA in err.value.detail


def test_a_route_for_another_model_or_engine_kind_does_not_count(monkeypatch):
    other = {**ROUTE, "model": "qwen3:14b"}
    llama = {**ROUTE, "engine_kind": "llama.cpp"}
    for routes in ({"coordinator": other}, {"coordinator": llama}):
        with pytest.raises(HTTPException):
            gate(monkeypatch)(request(GEMMA, routes), HTTP)


def test_admin_model_allowlist_still_applies(monkeypatch):
    with pytest.raises(HTTPException) as err:
        gate(monkeypatch, allowed=False)(request(GEMMA, {"coordinator": ROUTE}), HTTP)
    assert err.value.status_code == 403


def test_a_tag_a_declared_engine_serves_needs_no_route(monkeypatch):
    serving = types.SimpleNamespace(hosts_serving=lambda m: ["http://127.0.0.1:60247"] if m == GEMMA else [])
    monkeypatch.setitem(sys.modules, "inference.node_health", types.SimpleNamespace(get_node_monitor=lambda: serving))
    req = request(GEMMA)
    gate(monkeypatch)(req, HTTP)
    assert req.model == GEMMA
    with pytest.raises(HTTPException):
        gate(monkeypatch)(request("not-pulled:7b"), HTTP)
