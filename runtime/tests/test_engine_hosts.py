"""A model is usable however it was added: engines the desktop declares (saved, discovered, GPU lanes) are where
host selection and the chat gate look, by the tags each one actually serves."""
from __future__ import annotations

import pytest

from inference import node_health
from inference.node_health import NodeHealthMonitor, NodeStatus, _model_exact

GEMMA = "mannix/gemma4-26b-agentic:latest"


def monitor(tags: dict[str, list[str]], loaded: dict[str, list[str]] | None = None) -> NodeHealthMonitor:
    """A monitor whose probes answer from `tags` (host -> pulled tags); hosts not listed are down."""
    m = NodeHealthMonitor(nodes={"http://[::1]:11434": NodeStatus(host="http://[::1]:11434", name="Lovelace")})

    def probe(status, now=None):
        status.healthy = status.host in tags
        status.available_models = tags.get(status.host, [])
        status.loaded_models = (loaded or {}).get(status.host, [])
        status.last_checked = 1e18
        return status
    m._probe = probe
    return m


def test_exact_tag_matching():
    assert _model_exact("qwen3:14b", ["qwen3:14b"])
    assert _model_exact("llama3", ["llama3:latest"])
    assert _model_exact(GEMMA, ["mannix/gemma4-26b-agentic"])
    assert not _model_exact("qwen3:14b", ["qwen3.6:27b", "qwen3:8b"])
    assert not _model_exact("gemma4", ["gemma4:26b"])


def test_a_declared_engine_is_a_placement_candidate(monkeypatch):
    monkeypatch.setenv("MEMEX_LOCAL_HOSTS", "")
    m = monitor({"http://127.0.0.1:61000": ["qwen3:14b"]})
    assert m.set_engine_hosts(["http://127.0.0.1:61000/"]) == ["http://127.0.0.1:61000"]
    assert m.hosts_serving("qwen3:14b") == ["http://127.0.0.1:61000"]
    assert m.get_hosts_with_model("qwen3:14b") == ["http://127.0.0.1:61000"]


def test_a_lane_is_used_only_when_nothing_else_serves_the_model(monkeypatch):
    m = monitor({"http://127.0.0.1:61000": ["qwen3:14b"], "http://127.0.0.1:60247": [GEMMA, "qwen3:14b"]})
    m.set_engine_hosts(["http://127.0.0.1:61000"])
    m.set_report_hosts(["http://127.0.0.1:60247"])
    assert m.hosts_serving(GEMMA) == ["http://127.0.0.1:60247"]
    assert m.hosts_serving("qwen3:14b") == ["http://127.0.0.1:61000"]


def test_another_machine_is_refused_unless_set_up_as_remote(monkeypatch):
    monkeypatch.setenv("MEMEX_ALLOWED_OLLAMA_HOSTS", "")
    monkeypatch.setattr("ollama_policy._own_addresses", lambda: set())
    m = monitor({})
    assert m.set_engine_hosts(["http://192.168.2.103:11434", "http://127.0.0.1:61000"]) == ["http://127.0.0.1:61000"]
    monkeypatch.setenv("MEMEX_ALLOWED_OLLAMA_HOSTS", "http://192.168.2.103:11434")
    assert "http://192.168.2.103:11434" in m.set_engine_hosts(["http://192.168.2.103:11434"])


def test_host_selection_reaches_a_lane_only_model(monkeypatch):
    m = monitor({"http://127.0.0.1:60247": [GEMMA]})
    m.set_report_hosts(["http://127.0.0.1:60247"])
    monkeypatch.setattr(node_health, "_monitor", m)
    from utils.gpu_queue import get_best_host_for_model
    assert get_best_host_for_model(GEMMA) == "http://127.0.0.1:60247"


def test_a_down_or_unlisted_engine_serves_nothing():
    m = monitor({})
    m.set_engine_hosts(["http://127.0.0.1:61000"])
    assert m.hosts_serving("qwen3:14b") == []


@pytest.mark.parametrize("model", ["qwen3:14b", GEMMA])
def test_the_monitor_lists_declared_engines_in_its_statuses(model):
    m = monitor({"http://127.0.0.1:61000": [model]})
    m.set_engine_hosts(["http://127.0.0.1:61000"])
    hosts = [s["host"] for s in m.get_cached_statuses()]
    assert "http://127.0.0.1:61000" in hosts
