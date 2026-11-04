"""The runtime reaches the desktop app's own sandbox engine through the file the app writes."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from coordination import session_sandbox as sb


def _write_cfg(tmp_path, monkeypatch, **extra):
    cfg = {"host": "127.0.0.1", "port": 40001, "tls": {"ca": "ca", "cert": "c", "key": "k"},
           "image": "localhost/memex/dev-sandbox:1", "network": "podman", "pathStyle": "wsl", **extra}
    f = tmp_path / "engine.json"
    f.write_text(json.dumps(cfg))
    monkeypatch.setenv("MEMEX_SANDBOX_CONFIG", str(f))
    return f


def test_no_engine_file_means_the_environment_engine(monkeypatch, tmp_path):
    monkeypatch.setenv("MEMEX_SANDBOX_CONFIG", str(tmp_path / "missing.json"))
    assert sb.app_engine_config() is None
    assert sb.engine_path("C:\\proj") == "C:\\proj"
    assert sb._session_image() == sb.SESSION_IMAGE


def test_windows_folders_are_seen_through_wsl_mounts(monkeypatch, tmp_path):
    _write_cfg(tmp_path, monkeypatch)
    assert sb.engine_path("C:\\Users\\me\\proj") == "/mnt/c/Users/me/proj"
    assert sb.engine_path("D:/work/x") == "/mnt/d/work/x"
    assert sb.engine_path("/already/linux") == "/already/linux"
    assert sb._session_image() == "localhost/memex/dev-sandbox:1"


def test_the_app_engine_names_its_network_over_the_docker_default(monkeypatch, tmp_path):
    _write_cfg(tmp_path, monkeypatch)
    monkeypatch.setenv("SESSION_SANDBOX_NETWORK", "bridge")

    class Net:
        name = "podman"

    class Client:
        class networks:
            @staticmethod
            def get(n):
                assert n == "podman"
                return Net()

    assert sb._resolve_own_networks(Client()) == ["podman"]


def test_an_unreadable_engine_file_is_ignored(monkeypatch, tmp_path):
    f = tmp_path / "engine.json"
    f.write_text("{not json")
    monkeypatch.setenv("MEMEX_SANDBOX_CONFIG", str(f))
    assert sb.app_engine_config() is None
