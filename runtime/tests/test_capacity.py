"""Tests for coordination/capacity.py — the declared hardware budget.

`node_capacity` reaches the live node monitor, so every test that would otherwise depend
on what this machine happens to have installed patches it out. The pure arithmetic is
tested directly; only the *use* of the monitor is stubbed.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from coordination import capacity  # noqa: E402
from coordination.capacity import (  # noqa: E402
    capacity_brief, estimate_model_vram_mb, param_count_b, plan_worker_concurrency,
    slots_from_vram,
)


def test_param_count_reads_the_tag():
    assert param_count_b("qwen3:14b") == 14.0
    assert param_count_b("qwen2.5:7b-instruct") == 7.0
    assert param_count_b("llama3:latest") is None
    assert param_count_b("") is None


def test_a_model_with_no_size_is_unknown_not_free():
    # Returning 0 here would mean "infinite slots", which is the dangerous direction.
    assert estimate_model_vram_mb("llama3:latest") is None
    assert slots_from_vram(32768, None) == capacity.UNKNOWN_CAPACITY_SLOTS


def test_slots_use_declared_capacity_with_headroom():
    # 32 GB card, 0.75 headroom → 24.5 GB usable; a 14b costs ~11.8 GB → 2 copies.
    model_mb = estimate_model_vram_mb("qwen3:14b")
    assert slots_from_vram(32768, model_mb) == 2
    # An 8 GB card cannot hold two 8b models with headroom; it never drops below one.
    assert slots_from_vram(8192, estimate_model_vram_mb("qwen3:8b")) == 1


def test_same_model_workers_get_one_slot(monkeypatch):
    """The bug this module exists for: 3 concurrent calls on one resident model are a
    queue, not parallelism, and every caller in the queue holds a read timeout."""
    monkeypatch.setattr(
        capacity, "node_capacity",
        lambda model_name="", host="": {"vram_mb": 32768, "vram_source": "configured",
                                        "slots": 2},
    )
    slots, reason = plan_worker_concurrency([("qwen3:14b", "http://ollama:11434")] * 4)
    assert slots == 1
    assert reason["why"] == "same_model"
    assert reason["workers"] == 4
    assert "queue" in reason["note"]


def test_distinct_models_can_run_concurrently_up_to_the_node(monkeypatch):
    monkeypatch.setattr(
        capacity, "node_capacity",
        lambda model_name="", host="": {"vram_mb": 32768, "vram_source": "configured",
                                        "slots": 3},
    )
    slots, reason = plan_worker_concurrency([
        ("qwen3:14b", "http://a:11434"), ("qwen3:8b", "http://b:11434"),
    ], ceiling=3)
    assert slots == 2
    assert reason["why"] == "distinct_models"


def test_ceiling_caps_distinct_models(monkeypatch):
    monkeypatch.setattr(
        capacity, "node_capacity",
        lambda model_name="", host="": {"vram_mb": 999_999, "vram_source": "configured",
                                        "slots": 40},
    )
    requests = [(f"model{i}:14b", f"http://h{i}:11434") for i in range(10)]
    assert plan_worker_concurrency(requests, ceiling=2)[0] == 2


def test_brief_states_the_number_and_the_reason(monkeypatch):
    monkeypatch.setattr(
        capacity, "node_capacity",
        lambda model_name="", host="": {"vram_mb": 32768, "vram_source": "configured",
                                        "slots": 2},
    )
    brief = capacity_brief([("qwen3:14b", "http://ollama:11434")] * 3)
    assert "Concurrent workers available: 1" in brief
    assert "qwen3:14b" in brief
    assert "32 GB" in brief


def test_brief_is_empty_when_there_is_nothing_to_plan():
    assert capacity_brief([]) == ""


def test_monitor_failure_degrades_to_serial_not_crash():
    """The orchestrator container has no GPU and the monitor may not answer at all.
    That has to read as "one worker at a time", never as an exception out of a run and
    never as an unbounded pool."""
    cap = capacity.node_capacity("qwen3:14b", "http://192.0.2.1:11434")
    assert cap["slots"] >= 1
    assert cap["slots"] == capacity.UNKNOWN_CAPACITY_SLOTS or cap["source"] in (
        "configured", "measured",
    )
    assert capacity_brief([("qwen3:14b", "http://192.0.2.1:11434")] * 3) != ""
