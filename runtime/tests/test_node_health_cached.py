"""The node report must answer from cache, never wait on a probe.

Regression: /api/v1/health/nodes probed every host inline (3s per call, tags +
ps), so a down host took ~4s and the desktop's 4s timeout always fired.
"""
import threading
import time

import pytest

import inference.node_health as nh


class _Resp:
    status_code = 200

    def __init__(self, payload):
        self._payload = payload

    def json(self):
        return self._payload


@pytest.fixture
def monitor(monkeypatch):
    monkeypatch.delenv("OLLAMA_HOST", raising=False)
    monkeypatch.delenv("SECONDARY_OLLAMA_HOST", raising=False)
    monkeypatch.setenv("MEMEX_LOCAL_HOSTS", "192.168.2.101")
    monkeypatch.delenv("MEMEX_ALLOWED_OLLAMA_HOSTS", raising=False)
    monkeypatch.setattr(nh, "_measure_visible_vram_mb", lambda: None)
    return nh.NodeHealthMonitor()


def _wait_for(predicate, timeout=3.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def test_cached_report_returns_immediately_while_the_probe_is_slow(monitor, monkeypatch):
    gate = threading.Event()

    def slow_get(url, timeout=None):
        gate.wait(5)
        raise OSError("down")

    monkeypatch.setattr(nh.requests, "get", slow_get)
    started = time.time()
    payload = monitor.get_cached_statuses()
    elapsed = time.time() - started
    assert elapsed < 0.5, f"endpoint blocked on a probe for {elapsed:.2f}s"
    assert payload and all(n["pending"] for n in payload)
    gate.set()


def test_background_refresh_updates_the_cache(monitor, monkeypatch):
    def fake_get(url, timeout=None):
        if url.endswith("/api/tags"):
            return _Resp({"models": [{"name": "qwen3:14b"}]})
        return _Resp({"models": []})

    monkeypatch.setattr(nh.requests, "get", fake_get)
    first = monitor.get_cached_statuses()
    assert first[0]["healthy"] is False and first[0]["pending"] is True
    host = first[0]["host"]
    assert _wait_for(lambda: monitor.nodes[host].last_checked > 0)
    second = monitor.get_cached_statuses()
    assert second[0]["healthy"] is True
    assert second[0]["pending"] is False
    assert second[0]["available_models"] == ["qwen3:14b"]


def test_one_probe_per_host_at_a_time(monitor, monkeypatch):
    calls = []
    gate = threading.Event()

    def slow_get(url, timeout=None):
        calls.append(url)
        gate.wait(2)
        raise OSError("down")

    monkeypatch.setattr(nh.requests, "get", slow_get)
    for _ in range(5):
        monitor.get_cached_statuses()
    time.sleep(0.1)
    hosts = len(monitor.nodes)
    assert len([c for c in calls if c.endswith("/api/tags")]) == hosts
    gate.set()


def test_lane_hosts_are_reported_when_local(monitor, monkeypatch):
    monkeypatch.setattr(nh.requests, "get", lambda *a, **k: (_ for _ in ()).throw(OSError("down")))
    payload = monitor.get_cached_statuses([
        "http://host.docker.internal:49153",
        "http://127.0.0.1:49154/",
    ])
    hosts = {n["host"]: n for n in payload}
    assert "http://host.docker.internal:49153" in hosts
    assert "http://127.0.0.1:49154" in hosts
    assert hosts["http://127.0.0.1:49154"]["name"] == "GPU lane :49154"
    assert hosts["http://127.0.0.1:49154"]["vram_mb"] is None
    # Report-only: lanes never become placement candidates.
    assert "http://127.0.0.1:49154" not in monitor.nodes


def test_remote_lane_hosts_are_refused_never_probed(monitor, monkeypatch):
    probed = []
    monkeypatch.setattr(nh.requests, "get", lambda url, timeout=None: probed.append(url) or (_ for _ in ()).throw(OSError("down")))
    payload = monitor.get_cached_statuses(["http://192.168.2.103:11434", "http://example.com:11434"])
    time.sleep(0.2)
    assert not any("192.168.2.103" in n["host"] or "example.com" in n["host"] for n in payload)
    assert not any("192.168.2.103" in url or "example.com" in url for url in probed)


def test_lane_hosts_dropped_when_no_longer_requested(monitor, monkeypatch):
    monkeypatch.setattr(nh.requests, "get", lambda *a, **k: (_ for _ in ()).throw(OSError("down")))
    monitor.get_cached_statuses(["http://127.0.0.1:49154"])
    payload = monitor.get_cached_statuses([])
    assert all(n["host"] != "http://127.0.0.1:49154" for n in payload)
