"""Tests for providers/streaming.py — the activity-gated timeout.

These run without a model or a socket: the producer is any iterable, so the behaviour
under test is the budget arithmetic, which is the part that was wrong in the first place.
"""
import os
import sys
import time

import pytest

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

from providers.streaming import StreamStalled, StreamWatchdog  # noqa: E402


def _slow(items, gap=0.05):
    def gen():
        for item in items:
            time.sleep(gap)
            yield item
    return gen()


def test_a_stream_that_keeps_talking_is_never_cut_off_by_duration():
    """The whole point: total time is not a failure condition. Six chunks at 80 ms apart
    with a 50 ms idle budget and a 2 s first budget must all arrive."""
    got = list(StreamWatchdog(_slow(["a", "b", "c", "d", "e", "f"], gap=0.08),
                              first_budget=2.0, idle_budget=0.2))
    assert got == ["a", "b", "c", "d", "e", "f"]


def test_a_cold_start_longer_than_the_idle_budget_is_allowed():
    """qwen3:14b produced no bytes for 415 s while loading. The idle budget must not be
    applied to the gap before the first chunk, or every cold model looks like a hang."""
    started = time.monotonic()
    got = list(StreamWatchdog(_slow(["x", "y"], gap=0.01),
                              first_budget=2.0, idle_budget=0.05))
    assert got == ["x", "y"]
    assert time.monotonic() - started < 2.0


def test_silence_after_activity_is_a_stall():
    def gen():
        yield "first"
        time.sleep(1.0)
        yield "never-arrives-in-time"

    with pytest.raises(StreamStalled) as exc:
        list(StreamWatchdog(gen(), first_budget=2.0, idle_budget=0.2))
    assert exc.value.phase == "idle"
    assert exc.value.received == 1


def test_silence_before_any_activity_is_a_first_token_stall():
    def gen():
        time.sleep(1.0)
        yield "late"

    with pytest.raises(StreamStalled) as exc:
        list(StreamWatchdog(gen(), first_budget=0.2, idle_budget=2.0))
    assert exc.value.phase == "first-token"
    assert exc.value.received == 0
    assert "model stream silent" in str(exc.value)


def test_a_producer_error_surfaces_rather_than_looking_like_a_stall():
    def gen():
        yield "one"
        raise ConnectionError("engine went away")

    with pytest.raises(ConnectionError):
        list(StreamWatchdog(gen(), first_budget=2.0, idle_budget=2.0))


def test_received_counts_activity_for_the_heartbeat():
    watchdog = StreamWatchdog(_slow(["a", "b", "c"], gap=0.01),
                              first_budget=2.0, idle_budget=1.0)
    for _ in watchdog:
        pass
    assert watchdog.received == 3
