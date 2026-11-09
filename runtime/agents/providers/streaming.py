"""
providers/streaming.py — an activity-gated timeout for model calls.

Owner ruling, 2026-10-06, on why a single wall-clock timeout is the wrong instrument:
*"Instead of raising the timeout. Why don't we just equip the coordinator and the agents
with check-in/heartbeats to ensure we are accurately tracking activity and the 120 sec
timeout should apply after that has not succeeded."*

The distinction that matters, measured the same day: a request to `qwen3:14b` produced no
bytes for 415 s because the 12.3 GB model was being loaded, and produced tokens steadily
afterwards. One timeout cannot express both facts, so the codebase has been reading
"slow to start" and "stopped talking" as the same event and calling both a timeout.

So there are two budgets:

    first_budget  how long to wait for the FIRST sign of activity (covers model load)
    idle_budget   how long to tolerate silence AFTER activity has begun (a real stall)

`idle_budget` is the number the owner named. `first_budget` is deliberately separate and
deliberately not applied to mid-stream gaps.

Deliberately dependency-free: the producer is any iterable of items, so this is testable
with a generator that sleeps, without a model, a socket, or `requests`. The caller passes
`resp.iter_lines()` and gets back the same lines, with stall detection attached.
"""
from __future__ import annotations
import json
import queue
import threading
import time

# Defaults from the owner's ruling and the measured cold load. 900 s for the first token
# is generous on purpose: a cold 12 GB load on this box has been observed at 415 s, and
# the correct response to a slow load is to wait, not to retry and load it again.
DEFAULT_FIRST_BUDGET = float(900)
DEFAULT_IDLE_BUDGET = float(120)

_SENTINEL = object()


class StreamStalled(Exception):
    """No item arrived within the applicable budget.

    `phase` says which budget expired, because the two mean different things to the
    failure ladder: a first-token stall is usually the engine loading or down, while an
    idle stall mid-generation is a hung decode.
    """

    def __init__(self, seconds: float, phase: str, received: int):
        super().__init__(
            f"model stream silent for {seconds:.0f}s ({phase} budget), "
            f"after {received} chunk(s)"
        )
        self.seconds = seconds
        self.phase = phase
        self.received = received


class StreamWatchdog:
    """Iterate `producer`, raising `StreamStalled` on silence rather than on duration.

    The producer runs on its own thread so that a blocking read cannot hold the caller
    past the budget: the budget is enforced by the consumer's `get(timeout=...)`, which is
    the only clock that can be trusted when the socket itself is the thing that has stopped.
    """

    def __init__(self, producer, *, first_budget: float = DEFAULT_FIRST_BUDGET,
                 idle_budget: float = DEFAULT_IDLE_BUDGET, clock=time.monotonic):
        self._producer = producer
        self._first_budget = first_budget
        self._idle_budget = idle_budget
        self._clock = clock
        self._q: "queue.Queue" = queue.Queue(maxsize=64)
        self._stop = threading.Event()
        self._received = 0
        self._last_activity = None
        self._error = None

    def _pump(self):
        try:
            for item in self._producer:
                if self._stop.is_set():
                    return
                self._q.put(item)
        except Exception as exc:  # surface the producer's error on the consumer thread
            self._error = exc
        finally:
            try:
                self._q.put(_SENTINEL, timeout=1.0)
            except queue.Full:
                pass

    def __iter__(self):
        thread = threading.Thread(target=self._pump, daemon=True)
        self._last_activity = self._clock()
        thread.start()
        try:
            while True:
                budget = (self._idle_budget if self._received else self._first_budget)
                elapsed = self._clock() - self._last_activity
                try:
                    item = self._q.get(timeout=max(0.001, budget - elapsed))
                except queue.Empty:
                    silent = self._clock() - self._last_activity
                    if silent >= budget:
                        raise StreamStalled(
                            silent,
                            "idle" if self._received else "first-token",
                            self._received,
                        )
                    continue
                if item is _SENTINEL:
                    if self._error is not None:
                        raise self._error
                    return
                self._received += 1
                self._last_activity = self._clock()
                yield item
        finally:
            self._stop.set()

    @property
    def received(self) -> int:
        """Chunks delivered so far — the activity count a heartbeat can report."""
        return self._received


class StreamedResponse:
    """A minimal stand-in for `requests.Response`, built from a streamed generation.

    `utils/gpu_queue.call_with_model_fallback` inspects `result.status_code` and
    `result.text` to decide whether to drop a model and try the next, and the decomposer
    and synthesizer then read `result.json()`. Those two contracts are why a stalled
    generation is reported here as a **504 whose body says timeout** rather than as a
    raised `StreamStalled`: the wrapper already treats 5xx as retriable, so a hung model
    falls through to the next one in the chain with no change to shared code.
    """

    def __init__(self, status_code: int, payload: dict, text: str = ""):
        self.status_code = status_code
        self._payload = payload
        self.text = text or json.dumps(payload)
        self.ok = status_code < 400

    def json(self) -> dict:
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            import requests
            raise requests.exceptions.HTTPError(
                f"{self.status_code} Server Error: streamed response"
            )


def stream_generate(url: str, payload: dict, *, connect_budget: float = 10.0,
                    first_budget: float = DEFAULT_FIRST_BUDGET,
                    idle_budget: float = DEFAULT_IDLE_BUDGET, session=None):
    """Stream generation from Ollama or a routed provider into a StreamedResponse.

    Same request shape the callers already build, except `stream` is forced true and the
    two budgets replace the single wall clock. Ollama's response and thinking chunks are
    accumulated as before; provider routes are normalized into the same response shape.
    """
    from providers.coordination_client import route_from_url
    route = route_from_url(url)
    if route is not None:
        provider_id, user_id, endpoint = route
        if endpoint.rstrip("/") != "/api/generate":
            return StreamedResponse(400, {}, "Unsupported provider streaming endpoint.")
        if provider_id != "openrouter":
            from providers.coordination_client import _unsupported
            error = _unsupported(provider_id)
            return StreamedResponse(400, {}, str(error))
        from providers.openrouter_provider import OpenRouterProvider
        body = dict(payload)
        messages = []
        if body.get("system"):
            messages.append({"role": "system", "content": body["system"]})
        messages.append({"role": "user", "content": str(body.get("prompt") or "")})
        response_format = {"type": "json_object"} if body.get("format") == "json" else None
        options = body.get("options") or {}
        provider = OpenRouterProvider(user_id=user_id, model=str(body.get("model") or ""))

        def openrouter_chunks():
            for item in provider.stream_chat_completion(
                messages,
                max_tokens=int(options.get("num_predict") or 4096),
                temperature=float(options.get("temperature", 0.2)),
                response_format=response_format,
                timeout=max(connect_budget, first_budget),
            ):
                if item.get("error"):
                    raise RuntimeError(str(item["error"]))
                if item.get("content"):
                    yield {"response": item["content"]}
            yield {"done": True, "model": provider.model}

        try:
            parts = []
            for item in StreamWatchdog(
                openrouter_chunks(), first_budget=first_budget, idle_budget=idle_budget,
            ):
                if item.get("response"):
                    parts.append(str(item["response"]))
            return StreamedResponse(200, {"response": "".join(parts), "model": provider.model})
        except StreamStalled as stall:
            return StreamedResponse(504, {}, f"OpenRouter stream silent — read timeout: {stall}")
        except Exception as exc:
            return StreamedResponse(502, {}, f"OpenRouter coordinator request failed: {exc}")

    import requests

    body = dict(payload)
    body["stream"] = True
    poster = (session or requests).post
    resp = poster(url, json=body, stream=True, timeout=(connect_budget, first_budget))
    try:
        if resp.status_code >= 400:
            return StreamedResponse(resp.status_code, {}, str(getattr(resp, "text", ""))[:400])
        parts, thinking, meta = [], [], {}
        try:
            for obj in StreamWatchdog(
                (json.loads(raw.decode("utf-8")) for raw in resp.iter_lines() if raw),
                first_budget=first_budget, idle_budget=idle_budget,
            ):
                if obj.get("response"):
                    parts.append(str(obj["response"]))
                if obj.get("thinking"):
                    thinking.append(str(obj["thinking"]))
                if obj.get("done"):
                    meta = {k: v for k, v in obj.items() if k not in ("response", "thinking")}
                    break
        except StreamStalled as stall:
            return StreamedResponse(504, {}, f"model stream silent — read timeout: {stall}")
        payload_out = dict(meta)
        payload_out["response"] = "".join(parts)
        payload_out["thinking"] = "".join(thinking)
        return StreamedResponse(200, payload_out)
    finally:
        try:
            resp.close()
        except Exception:
            pass
