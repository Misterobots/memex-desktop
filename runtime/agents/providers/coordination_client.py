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


class OpenRouterCoordinatorClient:
    """Small Ollama-chat compatibility surface for coordinator text calls."""

    def __init__(self, user_id: str, timeout: float = 120.0):
        self.user_id = user_id
        self.timeout = timeout

    def chat(self, *, model: str, messages: list[dict], stream: bool = False,
             format=None, options: dict | None = None, **_kwargs):
        from providers.openrouter_provider import OpenRouterProvider
        provider = OpenRouterProvider(user_id=self.user_id, model=model)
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
                        raise RuntimeError(f"OpenRouter coordinator request failed: {chunk['error']}")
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
        return Client(host=host, timeout=timeout)
    provider, user_id = route
    if provider == "openrouter":
        if not user_id:
            raise RuntimeError("OpenRouter coordinator routing requires an authenticated user.")
        return OpenRouterCoordinatorClient(user_id, timeout=timeout)
    raise _unsupported(provider)


def devharness_provider(model: str, host: str | None, *, context_profile: str | None = None,
                        task_mode: str = "project"):
    route = _route(host)
    if route is None:
        from providers.ollama_provider import OllamaProvider
        return OllamaProvider(
            model=model, host=host, context_profile=context_profile, task_mode=task_mode,
        )
    provider, user_id = route
    if provider == "openrouter":
        if not user_id:
            raise RuntimeError("OpenRouter worker routing requires an authenticated user.")
        from providers.openrouter_provider import OpenRouterProvider
        return OpenRouterProvider(user_id=user_id, model=model)
    raise _unsupported(provider)
