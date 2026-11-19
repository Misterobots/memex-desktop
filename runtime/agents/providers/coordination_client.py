"""Provider-aware clients used by the Collective coordinator.

The coordinator's text helpers use an Ollama-shaped ``Client.chat`` API, while
workers use the DevHarness Provider protocol. Keep provider selection at this
boundary so a provider-owned model id is never submitted to a local Ollama host.
"""

from __future__ import annotations

from urllib.parse import quote, unquote, urlsplit


ROUTE_SCHEME = "memex-provider"


def route_for(provider: str, user_id: str | None) -> str:
    return f"{ROUTE_SCHEME}://{quote(provider, safe='')}/{quote(str(user_id or ''), safe='')}"


def _route(host: str | None) -> tuple[str, str] | None:
    if not host:
        return None
    parsed = urlsplit(host)
    if parsed.scheme != ROUTE_SCHEME:
        return None
    return unquote(parsed.netloc), unquote(parsed.path.lstrip("/"))


def route_from_url(url: str) -> tuple[str, str, str] | None:
    """Parse a provider route with an appended API path (used by stream_generate)."""
    parsed = urlsplit(url)
    if parsed.scheme != ROUTE_SCHEME:
        return None
    parts = parsed.path.lstrip("/").split("/", 1)
    user_id = unquote(parts[0]) if parts else ""
    endpoint = "/" + parts[1] if len(parts) > 1 else "/"
    return unquote(parsed.netloc), user_id, endpoint


def _unsupported(provider: str) -> RuntimeError:
    from providers.model_client import ProviderNotServed
    return ProviderNotServed(
        f"The selected provider '{provider}' does not have a Collective coordinator adapter yet. "
        "Choose a provider with a supported coordinator adapter; Memex will not send this model to Ollama."
    )


def provider_for(provider: str, user_id: str, model: str):
    """The chat-completions client for a provider-owned model.

    OpenRouter, or any provider connected over the OpenAI-compatible chat
    completions API (e.g. a custom endpoint such as Qwen Cloud). Anything else
    is refused rather than sent to Ollama.
    """
    if provider == "openrouter":
        from providers.openrouter_provider import OpenRouterProvider
        return OpenRouterProvider(user_id=user_id, model=model)
    from providers.model_client import _provider_endpoint
    try:
        adapter, base = _provider_endpoint(provider, user_id)
    except Exception:
        raise _unsupported(provider)
    if adapter == "chat_completions" and base:
        from providers.openrouter_provider import OpenAICompatibleProvider
        return OpenAICompatibleProvider(user_id=user_id, model=model, provider=provider, base_url=base)
    raise _unsupported(provider)


def supports_provider(provider: str, user_id: str | None) -> bool:
    """Whether a Collective role can run on this provider's models."""
    if provider in ("ollama", "openrouter"):
        return True
    try:
        from providers.model_client import _provider_endpoint
        adapter, base = _provider_endpoint(provider, str(user_id or ""))
    except Exception:
        return False
    return adapter == "chat_completions" and bool(base)


class OpenRouterCoordinatorClient:
    """Small Ollama-chat compatibility surface for coordinator text calls."""

    def __init__(self, user_id: str, timeout: float = 120.0, provider: str = "openrouter"):
        self.user_id = user_id
        self.timeout = timeout
        self.provider = provider

    def chat(self, *, model: str, messages: list[dict], stream: bool = False,
             format=None, options: dict | None = None, **_kwargs):
        provider = provider_for(self.provider, self.user_id, model)
        opts = options or {}
        max_tokens = int(opts.get("num_predict") or 4096)
        temperature = float(opts.get("temperature", 0.2))
        response_format = None
        if isinstance(format, dict):
            response_format = {
                "type": "json_schema",
                "json_schema": {"name": "memex_coordinator_response", "strict": True, "schema": format},
            }
        if stream:
            def chunks():
                for chunk in provider.stream_chat_completion(
                    messages, max_tokens=max_tokens, temperature=temperature,
                    response_format=response_format, timeout=self.timeout,
                ):
                    if chunk.get("error"):
                        raise RuntimeError(f"{provider._label} coordinator request failed: {chunk['error']}")
                    text = chunk.get("content")
                    if text:
                        yield {"message": {"content": text}}
            return chunks()
        body = provider.chat_completion(
            messages, max_tokens=max_tokens, temperature=temperature,
            response_format=response_format, timeout=self.timeout,
        )
        message = ((body.get("choices") or [{}])[0].get("message") or {})
        content = message.get("content") or message.get("reasoning") or ""
        if isinstance(content, list):
            content = "".join(str(item.get("text") or "") for item in content if isinstance(item, dict))
        return {"message": {"content": content}}


def coordinator_chat_client(model: str, host: str | None, timeout: float = 120.0):
    route = _route(host)
    if route is None:
        from ollama import Client
        from ollama_policy import require
        return Client(host=require(host or "", f"Coordinator model {model}") or None, timeout=timeout)
    provider, user_id = route
    if not user_id:
        raise RuntimeError(f"{provider} coordinator routing requires an authenticated user.")
    if not supports_provider(provider, user_id):
        raise _unsupported(provider)
    return OpenRouterCoordinatorClient(user_id, timeout=timeout, provider=provider)


def devharness_provider(model: str, host: str | None, *, context_profile: str | None = None,
                        task_mode: str = "project"):
    route = _route(host)
    if route is None:
        from providers.ollama_provider import OllamaProvider
        from ollama_policy import require
        require(host or "", f"Model {model}")
        return OllamaProvider(
            model=model, host=host, context_profile=context_profile, task_mode=task_mode,
        )
    provider, user_id = route
    if not user_id:
        raise RuntimeError(f"{provider} worker routing requires an authenticated user.")
    return provider_for(provider, user_id, model)
