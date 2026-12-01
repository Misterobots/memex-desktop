import asyncio
import json
import threading
from unittest.mock import patch

import pytest

from dev_harness.base import ProviderResult
from dev_harness.history import History, StreamChunk
from dev_harness.loop import DevHarness
from providers.ollama_provider import OllamaProvider


@pytest.mark.parametrize("markup,native", [(False, False), (True, False), (False, True)])
def test_replay_preserves_request_result_and_history(markup, native):
    text = '<tool_call>{"name":"read_file","arguments":{"path":"a.txt"}}</tool_call>' if markup else 'Hello world'
    frames = [{"message": {"thinking": "Inspect first"}},
              {"message": {"content": text[:8]}},
              {"message": {"content": text[8:]}}, {"done": True}]
    if native:
        frames.insert(-1, {"message": {"tool_calls": [{"function": {"name": "read_file", "arguments": {"path": "a.txt"}}}]}})
    class Response:
        def raise_for_status(self): pass
        def close(self): pass
        def iter_lines(self):
            yield from (json.dumps(frame).encode() for frame in frames)
    provider = OllamaProvider("gemma4:26b")
    histories = [History(), History()]
    events = []
    with patch("providers.ollama_provider.requests.post", side_effect=lambda *a, **k: Response()) as post, patch("providers.ollama_provider.uuid.uuid4") as uid:
        uid.return_value.hex = "fixed"
        a = provider.chat_with_tools(histories[0], [])
        b = provider.chat_with_tools_stream(histories[1], [], events.append)
    assert post.call_args_list[0] == post.call_args_list[1]
    assert a == b
    for history, result in zip(histories, [a, b]):
        history.add_assistant(result.text, result.tool_calls)
    assert histories[0].to_openai_messages(args_as_string=False) == histories[1].to_openai_messages(args_as_string=False)
    assert ''.join(e.data['text'] for e in events if e.data['channel'] == 'text') == text
    assert ''.join(e.data['text'] for e in events if e.data['channel'] == 'thinking') == 'Inspect first'
    assert events[-1].data['channel'] == 'completed'


def test_thinking_stream_batches_small_fragments_without_losing_text():
    frames = [{"message": {"thinking": "think"}} for _ in range(200)] + [{"done": True}]
    class Response:
        def raise_for_status(self): pass
        def close(self): pass
        def iter_lines(self):
            yield from (json.dumps(frame).encode() for frame in frames)
    emitted = []
    with patch("providers.ollama_provider.requests.post", return_value=Response()):
        OllamaProvider("gemma4:26b").chat_with_tools_stream(History(), [], emitted.append)
    thinking = [event.data["text"] for event in emitted if event.data["channel"] == "thinking"]
    assert "".join(thinking) == "think" * 200
    assert len(thinking) < 20


def test_preview_arrives_before_completion_and_final_answer_is_once():
    async def run():
        release = threading.Event()
        class Router:
            def complete_stream(self, history, tools, state, emit):
                emit(StreamChunk(type='generation_delta', data={'channel': 'text', 'text': 'hello'}))
                assert release.wait(3)
                return ProviderResult(text='hello'), []
        async def execute(*args):
            raise AssertionError('No tool should execute')
        stream = DevHarness().run(History(), [], execute, Router())
        try:
            first = await asyncio.wait_for(anext(stream), 2)
            assert first.type == 'generation_delta'
        finally:
            release.set()
        rest = [event async for event in stream]
        assert ''.join(e.content for e in rest if e.type == 'content') == 'hello'
    asyncio.run(run())


def test_cancelled_preview_never_executes_tools():
    async def run():
        release, exited = threading.Event(), threading.Event()
        class Router:
            def complete_stream(self, history, tools, state, emit):
                try:
                    emit(StreamChunk(type='generation_delta'))
                    release.wait(3)
                    emit(StreamChunk(type='generation_delta'))
                    raise AssertionError('Cancelled emitter must stop')
                finally:
                    exited.set()
        async def execute(*args):
            raise AssertionError('Cancelled run executed a tool')
        stream = DevHarness().run(History(), [], execute, Router())
        await anext(stream)
        await stream.aclose()
        release.set()
        assert await asyncio.to_thread(exited.wait, 2)
    asyncio.run(run())


@pytest.mark.parametrize("terminal,reason", [(None, None), ({"done": True, "done_reason": "length"}, "length")])
def test_incomplete_provider_output_cannot_finish_as_success(terminal, reason):
    frames = [{"message": {"content": "Partial heading"}}] + ([terminal] if terminal else [])
    class Response:
        def raise_for_status(self): pass
        def close(self): pass
        def iter_lines(self):
            yield from (json.dumps(frame).encode() for frame in frames)
    with patch("providers.ollama_provider.requests.post", return_value=Response()):
        result = OllamaProvider("gemma4:26b").chat_with_tools(History(), [])
    assert result.provider_metadata["stream_complete"] == (terminal is not None)
    assert result.provider_metadata["done_reason"] == reason
    class Router:
        def complete(self, *args): return result, []
    async def execute(*args): raise AssertionError("No partial tool call may execute")
    async def collect(): return [chunk async for chunk in DevHarness().run(History(), [], execute, Router())]
    chunks = asyncio.run(collect())
    assert any(chunk.type == "error" for chunk in chunks)
    assert "".join(chunk.content for chunk in chunks if chunk.type == "content") == "Partial heading"


def test_unfinished_plan_continues_but_cannot_checkpoint_completed():
    from dev_harness.history import ToolCall
    calls = []
    checkpoints = []
    class Router:
        def complete(self, history, tools, state):
            calls.append(state.turn)
            if state.turn == 1:
                return ProviderResult(tool_calls=[ToolCall(call_id="plan", name="TodoWrite", args={})]), []
            return ProviderResult(text="Analysis only."), []
    async def execute(*args):
        return "Updated task plan", [StreamChunk(type="todo", data={"todos": [{"content": "Implement", "status": "pending"}]})]
    async def checkpoint(status, *args):
        checkpoints.append(status)
        return True
    async def collect():
        return [chunk async for chunk in DevHarness(max_iterations=3).run(History(), [], execute, Router(), checkpoint=checkpoint)]
    chunks = asyncio.run(collect())
    assert calls == [1, 2, 3]
    assert "completed" not in checkpoints
    assert checkpoints[-1] == "needs_input"
    assert any(chunk.data and chunk.data.get("type") == "task_incomplete" for chunk in chunks)
