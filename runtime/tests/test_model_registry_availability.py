"""Availability refresh for Ollama models used by the request gate."""
from types import SimpleNamespace

import requests

import model_registry
def test_on_demand_refresh_uses_configured_ollama_host(monkeypatch):
    original = {name: spec.available for name, spec in model_registry.MODELS.items()}
    gemma = model_registry.get_model("gemma4:26b")
    assert gemma is not None
    gemma.available = False
    calls = []

    def get(url, timeout):
        calls.append((url, timeout))
        return SimpleNamespace(
            status_code=200,
            json=lambda: {"models": [{"name": "gemma4:26b"}, {"name": "qwen3:14b"}]},
        )

    monkeypatch.setattr(requests, "get", get)
    try:
        refreshed = model_registry.ensure_model_available("gemma4:26b", "http://ollama-host:11434")
        assert refreshed is gemma
        assert refreshed.available is True
        assert calls == [("http://ollama-host:11434/api/tags", 5)]
    finally:
        for name, available in original.items():
            model_registry.MODELS[name].available = available


def test_refresh_failure_does_not_invent_availability(monkeypatch):
    gemma = model_registry.get_model("gemma4:26b")
    assert gemma is not None
    original = gemma.available
    gemma.available = False
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: (_ for _ in ()).throw(requests.ConnectionError()))
    try:
        assert model_registry.check_available("http://offline-host:11434") is False
        assert gemma.available is False
    finally:
        gemma.available = original


def test_unavailable_model_is_not_refreshed_when_already_available(monkeypatch):
    original = model_registry.get_model("qwen3:14b").available
    model_registry.get_model("qwen3:14b").available = True
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("unexpected inventory request")))
    try:
        assert model_registry.ensure_model_available("qwen3:14b", "http://ollama-host:11434").available is True
    finally:
        model_registry.get_model("qwen3:14b").available = original
