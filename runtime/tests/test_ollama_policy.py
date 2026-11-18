import pytest
import ollama_policy as policy


def test_this_machine_is_allowed(monkeypatch):
    monkeypatch.setenv("MEMEX_LOCAL_HOSTS", "192.168.2.101")
    monkeypatch.delenv("MEMEX_ALLOWED_OLLAMA_HOSTS", raising=False)
    for url in ("http://127.0.0.1:11434", "http://localhost:55408", "http://[::1]:11434", "http://192.168.2.101:11434"):
        assert policy.require(url) == url


def test_another_machine_is_refused_unless_explicitly_allowed(monkeypatch):
    monkeypatch.setenv("MEMEX_LOCAL_HOSTS", "192.168.2.101")
    monkeypatch.delenv("MEMEX_ALLOWED_OLLAMA_HOSTS", raising=False)
    with pytest.raises(policy.RemoteOllamaRefused, match="192.168.2.103"):
        policy.require("http://192.168.2.103:11434", "collective.coordinator")
    assert policy.local_or_fallback("http://192.168.2.103:11434", "OLLAMA_HOST") == policy.LOCAL_FALLBACK
    monkeypatch.setenv("MEMEX_ALLOWED_OLLAMA_HOSTS", "http://192.168.2.103:11434")
    assert policy.require("http://192.168.2.103:11434/") == "http://192.168.2.103:11434/"


def test_role_route_to_a_remote_ollama_is_refused(monkeypatch):
    from role_model_resolver import _normalise_desktop_role_routes
    monkeypatch.setenv("MEMEX_LOCAL_HOSTS", "192.168.2.101")
    monkeypatch.delenv("MEMEX_ALLOWED_OLLAMA_HOSTS", raising=False)
    route = {"engine_id": "ollama", "engine_kind": "ollama", "base_url": "http://192.168.2.103:11434", "model": "gemma4:26b"}
    with pytest.raises(policy.RemoteOllamaRefused):
        _normalise_desktop_role_routes({"coordinator": route})
    local = dict(route, base_url="http://192.168.2.101:11434")
    assert _normalise_desktop_role_routes({"coordinator": local})
