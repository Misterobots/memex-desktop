"""All coordinator boundaries must retain the owner and selected API model."""
import sys
from types import SimpleNamespace
import pytest
from providers.coordination_client import route_for, coordinator_chat_client, devharness_provider
from providers.streaming import stream_generate


def test_openrouter_routes_cover_chat_streaming_and_tool_worker(monkeypatch):
    seen = []
    class Provider:
        def __init__(self, user_id, model):
            self.model = model
            seen.append((user_id, model))
        def chat_completion(self, messages, **kwargs):
            return {"choices": [{"message": {"content": "385"}}]}
        def stream_chat_completion(self, messages, **kwargs):
            yield {"content": "385"}
    monkeypatch.setitem(sys.modules, "providers.openrouter_provider", SimpleNamespace(OpenRouterProvider=Provider))
    monkeypatch.setitem(sys.modules, "ollama", SimpleNamespace(Client=lambda **kw: pytest.fail("API model reached Ollama")))
    host = route_for("openrouter", "owner/a b")
    client = coordinator_chat_client("qwen/qwen3-coder-next", host)
    assert client.chat(model="qwen/qwen3-coder-next", messages=[])["message"]["content"] == "385"
    worker = devharness_provider("qwen/qwen3-coder-next", host)
    assert isinstance(worker, Provider)
    local_transport = SimpleNamespace(post=lambda *a, **k: pytest.fail("API stream reached local HTTP transport"))
    result = stream_generate(host + "/api/generate", {"model": "qwen/qwen3-coder-next", "prompt": "test"}, session=local_transport)
    assert result.status_code == 200
    assert result.json()["response"] == "385"
    assert seen == [("owner/a b", "qwen/qwen3-coder-next")] * 3


def test_openai_compatible_provider_serves_a_collective_role(monkeypatch):
    """A custom chat-completions provider (e.g. Qwen Cloud) can run a Collective role."""
    seen = []
    class Compatible:
        def __init__(self, user_id, model, provider, base_url):
            seen.append((user_id, model, provider, base_url))
            self.model = model
        def chat_completion(self, messages, **kwargs):
            return {"choices": [{"message": {"content": "ok"}}]}
    monkeypatch.setitem(sys.modules, "providers.openrouter_provider", SimpleNamespace(OpenAICompatibleProvider=Compatible, _label="x"))
    import providers.model_client as model_client
    monkeypatch.setattr(model_client, "_provider_endpoint", lambda provider, uid: ("chat_completions", "https://qwen.example/v1"))
    monkeypatch.setitem(sys.modules, "ollama", SimpleNamespace(Client=lambda **kw: pytest.fail("API model reached Ollama")))
    host = route_for("custom", "owner")
    client = coordinator_chat_client("qwen4-max", host)
    assert client.chat(model="qwen4-max", messages=[])["message"]["content"] == "ok"
    assert isinstance(devharness_provider("qwen4-max", host), Compatible)
    assert seen[0] == ("owner", "qwen4-max", "custom", "https://qwen.example/v1")


def test_provider_without_chat_completions_is_refused(monkeypatch):
    import providers.model_client as model_client
    from providers.coordination_client import supports_provider
    monkeypatch.setattr(model_client, "_provider_endpoint", lambda provider, uid: ("responses", "https://x.example/v1"))
    assert supports_provider("custom", "owner") is False
    assert supports_provider("openrouter", "owner") is True
    with pytest.raises(Exception, match="does not have a Collective coordinator adapter"):
        coordinator_chat_client("m", route_for("custom", "owner"))
