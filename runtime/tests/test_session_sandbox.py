"""Session sandbox network selection for native and containerized runtimes."""
import os
import sys

_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")
if _AGENTS not in sys.path:
    sys.path.insert(0, _AGENTS)

import pytest

from coordination import session_sandbox  # noqa: E402


class _Network:
    def __init__(self, name):
        self.name = name


class _Networks:
    def __init__(self, names):
        self.names = set(names)
        self.lookups = []

    def get(self, name):
        self.lookups.append(name)
        if name not in self.names:
            raise LookupError(name)
        return _Network(name)


class _Client:
    def __init__(self, networks):
        self.networks = _Networks(networks)


def test_explicit_network_is_validated_without_introspecting_host_as_container(monkeypatch):
    client = _Client(["bridge"])
    monkeypatch.setenv("SESSION_SANDBOX_NETWORK", " bridge ")
    monkeypatch.setattr(session_sandbox, "_resolve_self_container", lambda _client: pytest.fail("host must not be looked up as a container"))

    assert session_sandbox._resolve_own_networks(client) == ["bridge"]
    assert client.networks.lookups == ["bridge"]


def test_invalid_explicit_network_fails_with_configuration_context(monkeypatch):
    client = _Client(["bridge"])
    monkeypatch.setenv("SESSION_SANDBOX_NETWORK", "missing-net")

    with pytest.raises(RuntimeError, match="Configured session sandbox network 'missing-net' is unavailable"):
        session_sandbox._resolve_own_networks(client)


def test_containerized_runtime_keeps_self_network_discovery_without_override(monkeypatch):
    client = _Client(["execution_plane_execution_net"])
    own = type("Container", (), {"attrs": {"NetworkSettings": {"Networks": {"execution_plane_execution_net": {}}}}})()
    monkeypatch.delenv("SESSION_SANDBOX_NETWORK", raising=False)
    monkeypatch.setattr(session_sandbox, "_resolve_self_container", lambda _client: own)

    assert session_sandbox._resolve_own_networks(client) == ["execution_plane_execution_net"]
    assert client.networks.lookups == []


def test_startup_keeps_recoverable_workspace_and_removes_unrelated_orphan(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from coordination.checkpoint_store import CheckpointStore
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    calls = []
    class Container:
        def __init__(self, name): self.name = name
        def stop(self, **kwargs): calls.append((self.name, "stop"))
        def remove(self, **kwargs): calls.append((self.name, "remove"))
    retained = Container("dev-task-saved")
    orphan = Container("dev-task-orphan")
    client = SimpleNamespace(containers=SimpleNamespace(list=lambda **kwargs: [retained, orphan]))
    monkeypatch.setattr(session_sandbox, "_client_and_module", lambda: (None, client))
    CheckpointStore(tmp_path / "coordinator_checkpoints").save("owner", "run", {"container_name": retained.name, "status": "running"})
    assert session_sandbox.cleanup_orphans() == 1
    assert calls == [(retained.name, "stop"), (orphan.name, "remove")]
