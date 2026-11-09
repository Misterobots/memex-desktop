"""OpenRouter's DevHarness adapter streams text and assembles tool-call deltas."""
import json
import os
import sys

AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if AGENTS not in sys.path:
    sys.path.insert(0, AGENTS)

from dev_harness.history import History, StreamChunk as HarnessStreamChunk
from providers.openrouter_provider import DEFAULT_STREAM_MAX_TOKENS, OpenRouterProvider, StreamChunk as OpenRouterStreamChunk


class Response:
    def __init__(self, lines):
        self.lines = [f"data: {json.dumps(line)}\n".encode() if isinstance(line, dict) else line.encode() for line in lines]

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def __iter__(self):
        return iter(self.lines)


def packet(delta=None, finish=None):
    choice = {"index": 0, "delta": delta or {}, "finish_reason": finish}
    return {"choices": [choice]}


def test_streams_long_text_and_reassembles_fragmented_tool_calls(monkeypatch):
    lines = [
        packet({"content": "A long answer "}),
        packet({"content": "keeps arriving live."}),
        packet({"tool_calls": [{"index": 0, "id": "call-1", "type": "function", "function": {"name": "read_file", "arguments": "{\"path\":"}}]}),
        packet({"tool_calls": [{"index": 0, "function": {"arguments": "\"src/main.py\"}"}}]}, finish="tool_calls"),
        "data: [DONE]",
    ]
    captured = {}

    def urlopen(request, timeout):
        captured["payload"] = json.loads(request.data)
        captured["timeout"] = timeout
        return Response(lines)

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    provider = OpenRouterProvider(user_id="desktop", model="openrouter/test-model")
    monkeypatch.setattr(provider, "_headers", lambda stream: {"Accept": "text/event-stream"})
    history = History(system="System instruction")
    history.add_user("inspect the file")
    emitted = []

    result = provider.chat_with_tools_stream(history, [{"type": "function", "function": {"name": "read_file"}}], emitted.append)

    assert [item.data["text"] for item in emitted] == ["A long answer ", "keeps arriving live."]
    for item in emitted:
        assert isinstance(item, HarnessStreamChunk)
        assert hasattr(item, "agent_name") and item.agent_name is None
        assert hasattr(item, "event_type") and item.event_type is None
        assert hasattr(item, "pioneer_name") and item.pioneer_name is None
    # OpenRouter's standalone StreamChunk also satisfies the DevHarness SSE attribute contract.
    standalone = OpenRouterStreamChunk(type="content", content="hi")
    assert standalone.agent_name is None and standalone.event_type is None and standalone.pioneer_name is None
    assert result.text == "A long answer keeps arriving live."
    assert [(call.call_id, call.name, call.args) for call in result.tool_calls] == [
        ("call-1", "read_file", {"path": "src/main.py"}),
    ]
    assert result.provider_metadata["stream_complete"] is True
    assert captured["payload"]["max_tokens"] == DEFAULT_STREAM_MAX_TOKENS == 32768
    assert captured["payload"]["tools"][0]["function"]["name"] == "read_file"
    assert captured["timeout"] == 300


def test_reports_provider_token_limit_as_incomplete(monkeypatch):
    monkeypatch.setattr("urllib.request.urlopen", lambda *_args, **_kwargs: Response([
        packet({"content": "Partial answer"}, finish="length"),
        "data: [DONE]",
    ]))
    provider = OpenRouterProvider(user_id="desktop", model="openrouter/test-model")
    monkeypatch.setattr(provider, "_headers", lambda stream: {"Accept": "text/event-stream"})
    history = History()
    history.add_user("explain fully")

    result = provider.chat_with_tools_stream(history, [], lambda _chunk: None)

    assert result.text == "Partial answer"
    assert result.provider_metadata["stream_complete"] is False
    assert result.provider_metadata["done_reason"] == "length"


def test_plain_chat_stream_uses_larger_budget_and_marks_length_finish(monkeypatch):
    captured = {}

    def urlopen(request, timeout):
        captured["payload"] = json.loads(request.data)
        return Response([
            packet({"content": "Partial"}, finish="length"),
            "data: [DONE]",
        ])

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    provider = OpenRouterProvider(user_id="desktop", model="openrouter/test-model")
    monkeypatch.setattr(provider, "_headers", lambda stream: {"Accept": "text/event-stream"})

    chunks = list(provider.generate_stream([{"role": "user", "content": "explain fully"}]))

    assert captured["payload"]["max_tokens"] == DEFAULT_STREAM_MAX_TOKENS == 32768
    assert [(chunk.type, chunk.content) for chunk in chunks] == [
        ("content", "Partial"),
        ("error", "Incomplete model output: output token limit reached. Partial output is preserved; the task is not complete."),
    ]


def test_dev_harness_auto_continues_when_reasoning_exhausts_turn_token_limit():
    import asyncio
    from dev_harness.base import ProviderResult
    from dev_harness.loop import DevHarness

    class ReasoningLengthRouter:
        def __init__(self):
            self.calls = 0

        def complete(self, history, _tools, _state):
            self.calls += 1
            if self.calls == 1:
                return ProviderResult(
                    text="",
                    provider_metadata={
                        "stream_complete": False,
                        "done_reason": "length",
                        "reasoning_text": "Inspecting BFRES offsets at 0x10 and 0x23C...",
                        "partial_tool_calls": False,
                    },
                ), []
            return ProviderResult(
                text="Completed BFRES validation.",
                provider_metadata={"stream_complete": True, "done_reason": "stop"},
            ), []

    router = ReasoningLengthRouter()
    history = History()
    history.add_user("Validate the BFRES offsets")

    async def collect():
        return [chunk async for chunk in DevHarness(max_iterations=4).run(history, [], lambda *_a: None, router)]

    chunks = asyncio.run(collect())
    assert router.calls == 2
    assert any(c.type == "status" and "continuing automatically" in c.content for c in chunks)
    assert "".join(c.content for c in chunks if c.type == "content") == "Completed BFRES validation."
    assert not any(c.type == "error" for c in chunks)


def test_dev_harness_auto_continues_when_text_exhausts_turn_token_limit():
    import asyncio
    from dev_harness.base import ProviderResult
    from dev_harness.loop import DevHarness

    class TextLengthRouter:
        def __init__(self):
            self.calls = 0

        def complete(self, history, _tools, _state):
            self.calls += 1
            if self.calls == 1:
                return ProviderResult(
                    text="Part 1 of the explanation: Found 13 instruction sites in the binary.",
                    provider_metadata={
                        "stream_complete": False,
                        "done_reason": "length",
                        "reasoning_text": "",
                        "partial_tool_calls": False,
                    },
                ), []
            return ProviderResult(
                text=" Part 2: All 13 sites belong to the unsupported SIMD category.",
                provider_metadata={"stream_complete": True, "done_reason": "stop"},
            ), []

    router = TextLengthRouter()
    history = History()
    history.add_user("Explain the instruction sites")

    async def collect():
        return [chunk async for chunk in DevHarness(max_iterations=4).run(history, [], lambda *_a: None, router)]

    chunks = asyncio.run(collect())
    assert router.calls == 2
    assert any(c.type == "status" and "continuing automatically" in c.content for c in chunks)
    text_chunks = [c.content for c in chunks if c.type == "content"]
    assert "Part 1 of the explanation" in "".join(text_chunks)
    assert "Part 2" in "".join(text_chunks)
    assert not any(c.type == "error" for c in chunks)
