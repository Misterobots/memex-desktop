"""
OpenRouter provider — OpenAI-compatible inference.
Calls https://openrouter.ai/api/v1/chat/completions using the user's stored key.

Deliberately the same shape as `nvidia_provider.py`, which is also an
OpenAI-compatible client: two near-identical providers are cheaper than one
abstraction nobody asked for, and the difference between them (attribution headers,
how a failure is reported) is where a shared base would have hidden it.
"""

from __future__ import annotations

import json
import logging
import os
import uuid
import re
from dataclasses import dataclass
from typing import Any, Generator, Optional

logger = logging.getLogger("openrouter_provider")

INFERENCE_BASE = "https://openrouter.ai/api/v1"
DEFAULT_STREAM_MAX_TOKENS = int(os.getenv("OPENROUTER_STREAM_MAX_TOKENS", "32768"))


class ProviderPaymentRequired(RuntimeError):
    retryable = False


def _provider_reason(error) -> str:
    """The endpoint's own error message, trimmed. It is the response body, never our
    request headers, so it cannot carry the decrypted key back out."""
    try:
        body = json.loads(error.read(8192))
        err = body.get("error") if isinstance(body, dict) else None
        message = (err.get("message") if isinstance(err, dict) else err) or body.get("message") or ""
        message = " ".join(str(message).split())[:300]
        return f" Provider said: {message}" if message else ""
    except Exception:
        return ""


def provider_http_error(error, max_tokens=None, provider="OpenRouter", host=""):
    """Expose actionable billing metadata without echoing request text."""
    if error.code != 402 or provider != "OpenRouter":
        where = f" ({host})" if host else ""
        hint = " Check the API key and base URL saved for this provider in Settings → Model providers." if error.code in (401, 403) else ""
        return RuntimeError(f"{provider}{where} returned HTTP {error.code} for the selected model.{_provider_reason(error)}{hint}")
    details = ""
    try:
        body = json.loads(error.read(8192))
        message = str((body.get("error") or {}).get("message") or "")
        affordable = re.search(r"(?:can only afford|can afford)\s+([\d,]+)\s+tokens", message, re.I)
        if affordable:
            details = f" Provider reports an affordable output allowance of {int(affordable.group(1).replace(',', ''))} tokens."
        source = (body.get("error") or {}).get("metadata", {}).get("limit_source")
        if source in {"openrouter_credits", "openrouter_key_limit", "openrouter_in_flight_budget"}:
            details += f" Limit category: {source}."
    except Exception:
        pass
    budget = f" This request allowed up to {max_tokens} output tokens." if max_tokens else ""
    return ProviderPaymentRequired("OpenRouter HTTP 402: the account/key credit allowance cannot cover this request."
                        + budget + details + " Check OpenRouter credits and the API key spending limit; a smaller output budget may fit if credit remains. No automatic retry was made.")

# OpenRouter uses these two headers for app attribution on its rankings page; they
# are not authorisation and carry no secret. Absent is fine, a wrong referer is not
# fatal, so they are sent from env with a harmless default.
_REFERER = os.getenv("OPENROUTER_HTTP_REFERER", "")
_TITLE = os.getenv("OPENROUTER_APP_TITLE", "Memex")


@dataclass
class StreamChunk:
    type: str = "content"
    content: str = ""
    tool_name: Optional[str] = None
    tool_input: Optional[dict[str, Any]] = None
    tool_call_id: Optional[str] = None
    agent_name: Optional[str] = None
    event_type: Optional[str] = None
    data: Any = None
    pioneer_name: Optional[str] = None

    def as_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"type": self.type, "content": self.content}
        if self.tool_name:
            d["tool_name"] = self.tool_name
        if self.tool_input is not None:
            d["tool_input"] = self.tool_input
        if self.tool_call_id:
            d["tool_call_id"] = self.tool_call_id
        if self.agent_name:
            d["agent_name"] = self.agent_name
        if self.event_type:
            d["event_type"] = self.event_type
        if self.pioneer_name:
            d["pioneer_name"] = self.pioneer_name
        if self.data is not None:
            d["data"] = self.data
        return d


class OpenRouterProvider:
    """Wraps OpenRouter's chat API. The key is fetched from provider_keys per call."""

    name = "openrouter"
    base_url = INFERENCE_BASE
    # Attribution headers are OpenRouter's; other endpoints get none.
    send_attribution = True

    def __init__(self, user_id: str, model: str = ""):
        self.user_id = user_id
        self.model = model

    @property
    def _label(self) -> str:
        return "OpenRouter" if self.name == "openrouter" else self.name

    @property
    def _host(self) -> str:
        from urllib.parse import urlparse
        return urlparse(self.base_url).netloc

    def _get_api_key(self) -> str:
        from provider_keys import get_key
        record = get_key(self.user_id, self.name)
        if not record:
            raise RuntimeError(
                f"No OpenRouter API key found for user_id={self.user_id}. "
                "Add your key in Settings → Model providers."
            )
        return record.get_api_key()

    def _headers(self, stream: bool) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._get_api_key()}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
        }
        if _REFERER and self.send_attribution:
            headers["HTTP-Referer"] = _REFERER
        if _TITLE and self.send_attribution:
            headers["X-Title"] = _TITLE
        return headers

    def _payload(self, messages: list[dict[str, str]], max_tokens: int, temperature: float, stream: bool, **kwargs: Any) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": stream,
        }
        # Optional per-request routing controls, passed straight through so a caller
        # can pin a provider route without this class learning OpenRouter's grammar.
        for key in ("provider", "models", "route", "top_p", "stop"):
            if key in kwargs and kwargs[key] is not None:
                payload[key] = kwargs[key]
        return payload

    def chat_completion(
        self, messages: list[dict[str, Any]], *, max_tokens: int = 4096,
        temperature: float = 0.2, tools: list[dict[str, Any]] | None = None,
        response_format: dict[str, Any] | None = None, timeout: float = 120.0,
    ) -> dict[str, Any]:
        """Make one OpenAI-compatible completion for coordinator/worker calls."""
        import urllib.error
        import urllib.request

        payload = self._payload(messages, max_tokens, temperature, False)
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        if response_format:
            payload["response_format"] = response_format
        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(payload).encode(), headers=self._headers(stream=False), method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            # Keep the status and provider name actionable without echoing request
            # headers (which contain the decrypted API key) into logs or UI errors.
            raise provider_http_error(exc, payload.get("max_tokens"), self._label, self._host) from None

    def stream_chat_completion(
        self, messages: list[dict[str, Any]], *, max_tokens: int = 4096,
        temperature: float = 0.2, response_format: dict[str, Any] | None = None,
        timeout: float = 300.0,
    ):
        """Yield text/error records from an OpenRouter SSE completion."""
        import urllib.error
        import urllib.request

        payload = self._payload(messages, max_tokens, temperature, True)
        if response_format:
            payload["response_format"] = response_format
        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(payload).encode(), headers=self._headers(stream=True), method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line.startswith("data:"):
                        continue
                    value = line[5:].strip()
                    if value == "[DONE]":
                        return
                    try:
                        event = json.loads(value)
                    except json.JSONDecodeError:
                        continue
                    if event.get("error"):
                        yield {"error": f"{self.name} returned an inference error for the selected model."}
                        return
                    delta = ((event.get("choices") or [{}])[0].get("delta") or {})
                    text = delta.get("content") or (delta.get("reasoning") or delta.get("reasoning_content"))
                    if isinstance(text, str) and text:
                        yield {"content": text}
        except urllib.error.HTTPError as exc:
            yield {"error": str(provider_http_error(exc, payload.get("max_tokens"), self._label, self._host))}

    def generate(
        self,
        messages: list[dict[str, str]],
        max_tokens: int = 4096,
        temperature: float = 0.7,
        **kwargs: Any,
    ) -> StreamChunk:
        import urllib.request
        payload = self._payload(messages, max_tokens, temperature, False, **kwargs)
        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(payload).encode(),
            headers=self._headers(stream=False),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                body = json.loads(resp.read())
            message = body["choices"][0]["message"]
            content = message.get("content") or ""
            # Some OpenRouter routes answer with reasoning plus a null content;
            # reporting that as an empty success would look like a broken model.
            if not content:
                reasoning = message.get("reasoning") or message.get("reasoning_content") or ""
                content = reasoning
            return StreamChunk(type="content", content=content)
        except Exception as e:
            logger.error(f"openrouter generate error: {e}", exc_info=True)
            return StreamChunk(type="error", content=f"{self.name} API error: {e}")

    def generate_stream(
        self,
        messages: list[dict[str, str]],
        max_tokens: int = DEFAULT_STREAM_MAX_TOKENS,
        temperature: float = 0.7,
        **kwargs: Any,
    ) -> Generator[StreamChunk, None, None]:
        import urllib.request
        payload = self._payload(messages, max_tokens, temperature, True, **kwargs)
        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(payload).encode(),
            headers=self._headers(stream=True),
            method="POST",
        )
        finish_reason: str | None = None
        saw_done = False
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").rstrip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[len("data:"):].strip()
                    if data_str == "[DONE]":
                        saw_done = True
                        break
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue
                    # An SSE error frame carries {"error": {...}} and no choices.
                    if isinstance(chunk, dict) and chunk.get("error"):
                        yield StreamChunk(type="error", content=f"{self.name} API error: {chunk['error']}")
                        return
                    try:
                        choice = (chunk.get("choices") or [{}])[0]
                        delta = choice.get("delta") or {}
                    except (AttributeError, IndexError, TypeError):
                        continue
                    if choice.get("finish_reason") is not None:
                        finish_reason = str(choice["finish_reason"])
                    text = delta.get("content")
                    if text:
                        yield StreamChunk(type="content", content=text)
                    reasoning = delta.get("reasoning") or delta.get("reasoning_content")
                    if reasoning and not text:
                        yield StreamChunk(type="content", content=reasoning)
            if finish_reason == "length":
                yield StreamChunk(type="error", content="Incomplete model output: output token limit reached. Partial output is preserved; the task is not complete.")
            elif not saw_done:
                yield StreamChunk(type="error", content="Incomplete model output: OpenRouter closed the stream before its completion marker. Partial output is preserved; the task is not complete.")
        except Exception as e:
            logger.error(f"openrouter stream error: {e}", exc_info=True)
            yield StreamChunk(type="error", content=f"{self.name} API error: {e}")

    def chat_with_tools_stream(self, history, tools: list[dict[str, Any]], emit):
        """Stream OpenAI-compatible text/tool deltas into the DevHarness turn.

        The non-streaming adapter remains available for callers that need a single
        result, but the desktop Code stream uses this method so text appears while
        the model is generating and a tool call is assembled from its deltas.
        """
        from dev_harness.arg_repair import parse_tool_args
        from dev_harness.base import ProviderResult
        from dev_harness.history import StreamChunk as HarnessStreamChunk, ToolCall
        import urllib.error
        import urllib.request

        attempt_id = uuid.uuid4().hex
        messages = history.to_openai_messages(args_as_string=True)
        payload = self._payload(messages, DEFAULT_STREAM_MAX_TOKENS, 0.2, True)
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(payload).encode(), headers=self._headers(stream=True), method="POST",
        )
        text_parts: list[str] = []
        reasoning_parts: list[str] = []
        tool_deltas: dict[int, dict[str, Any]] = {}
        finish_reason: str | None = None
        saw_done = False
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line.startswith("data:"):
                        continue
                    value = line[5:].strip()
                    if value == "[DONE]":
                        saw_done = True
                        break
                    try:
                        event = json.loads(value)
                    except json.JSONDecodeError:
                        continue
                    if event.get("error"):
                        raise RuntimeError(f"{self.name} returned an inference error for the selected model.")
                    choice = ((event.get("choices") or [{}])[0] or {})
                    delta = choice.get("delta") or {}
                    if choice.get("finish_reason") is not None:
                        finish_reason = str(choice["finish_reason"])
                    # Reasoning precedes the answer. At the thinking→answer boundary some
                    # endpoints (Qwen) send one delta carrying both the last reasoning token
                    # and the first answer token; emitting text first split the answer's
                    # opening words from the rest with a stray thinking token between them.
                    reasoning = delta.get("reasoning") or delta.get("reasoning_content")
                    if isinstance(reasoning, str) and reasoning:
                        reasoning_parts.append(reasoning)
                        emit(HarnessStreamChunk(type="generation_delta", data={
                            "channel": "thinking", "text": reasoning, "model": self.model, "attempt_id": attempt_id,
                        }))
                    content = delta.get("content")
                    if isinstance(content, str) and content:
                        text_parts.append(content)
                        emit(HarnessStreamChunk(type="generation_delta", data={
                            "channel": "text", "text": content, "model": self.model, "attempt_id": attempt_id,
                        }))
                    for fragment in delta.get("tool_calls") or []:
                        index = int(fragment.get("index", 0))
                        current = tool_deltas.setdefault(index, {
                            "id": "", "name": "", "arguments": "",
                        })
                        if fragment.get("id"):
                            current["id"] = str(fragment["id"])
                        function = fragment.get("function") or {}
                        current["name"] += str(function.get("name") or "")
                        current["arguments"] += str(function.get("arguments") or "")
        except urllib.error.HTTPError as exc:
            raise provider_http_error(exc, payload.get("max_tokens"), self._label, self._host) from None

        calls: list[ToolCall] = []
        malformed = False
        for index, fragment in sorted(tool_deltas.items()):
            args, valid = parse_tool_args(fragment["arguments"])
            malformed = malformed or not valid
            call_id = fragment["id"] or f"call_{uuid.uuid4().hex[:8]}_{index}"
            calls.append(ToolCall(call_id=call_id, name=fragment["name"], args=args))

        complete = saw_done and finish_reason != "length"
        return ProviderResult(
            text="".join(text_parts), tool_calls=calls, malformed_args=malformed,
            provider_metadata={
                "requested_model": self.model, "actual_model": self.model,
                "provider": self.name, "fallback": False,
                "stream_complete": complete,
                "done_reason": finish_reason or ("stop" if complete else "stream_ended_early"),
                "reasoning_text": "".join(reasoning_parts),
                "partial_tool_calls": bool(tool_deltas),
            },
        )

    def chat_with_tools(self, history, tools: list[dict[str, Any]]):
        """DevHarness adapter: preserve OpenAI tool calls as neutral ToolCall values."""
        from dev_harness.arg_repair import parse_tool_args
        from dev_harness.base import ProviderResult
        from dev_harness.history import ToolCall

        messages = history.to_openai_messages(args_as_string=True)
        body = self.chat_completion(messages, tools=tools)
        message = ((body.get("choices") or [{}])[0].get("message") or {})
        text = message.get("content") or message.get("reasoning") or message.get("reasoning_content") or ""
        if isinstance(text, list):
            text = "".join(str(item.get("text") or "") for item in text if isinstance(item, dict))
        calls = []
        malformed = False
        for raw_call in message.get("tool_calls") or []:
            function = raw_call.get("function") or {}
            args, ok = parse_tool_args(function.get("arguments"))
            malformed = malformed or not ok
            calls.append(ToolCall(
                call_id=raw_call.get("id") or f"call_{uuid.uuid4().hex[:8]}",
                name=str(function.get("name") or ""), args=args,
            ))
        return ProviderResult(
            text=str(text), tool_calls=calls, malformed_args=malformed,
            provider_metadata={"requested_model": self.model, "actual_model": self.model,
                               "provider": self.name, "fallback": False},
        )


class OpenAICompatibleProvider(OpenRouterProvider):
    """DevHarness adapter for any key row using the chat_completions adapter
    (a custom gateway, Qwen Cloud/DashScope, NIM, OpenAI...). Same wire protocol as
    OpenRouter, pointed at the row's own base URL, under the row's provider id."""

    send_attribution = False

    def __init__(self, user_id: str, model: str, provider: str, base_url: str):
        super().__init__(user_id=user_id, model=model)
        self.name = provider
        self.base_url = base_url.rstrip("/")
