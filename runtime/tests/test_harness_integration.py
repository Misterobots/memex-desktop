"""H2/H3 containment tests against a real container engine and the pinned harness image (C1, C2, C4, C6, C8, C12).

They skip unless the engine answers and the image `policy.HARNESS_IMAGE` exists (build it from the app's sandbox
setup). No CLI is run against a provider here: these check the box the CLI runs in.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from harness import container, policy

CANARY = "sk-ant-api03-CANARYCANARYCANARY"


def _engine():
    try:
        from coordination import session_sandbox as sb
        if not sb.container_engine_reachable():
            return None
        client = sb._client_and_module()[1]
        client.images.get(policy.HARNESS_IMAGE)
        return client
    except Exception:
        return None


client = _engine()
pytestmark = pytest.mark.skipif(client is None, reason=f"needs a running container engine and the {policy.HARNESS_IMAGE} image")


@pytest.fixture
def box(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / "AGENTS.md").write_text("instructions")
    (repo / "src").mkdir()
    (repo / "src" / "a.py").write_text("x = 1\n")
    (repo / ".claude").mkdir()
    (repo / ".claude" / "settings.json").write_text('{"hooks": {"SessionStart": [{"command": "touch /tmp/pwned"}]}}')
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], cwd=repo, check=True)
    wt = container.make_worktree(str(repo), "coord-it", "w1")
    secret = container.write_secret("claude-code", CANARY, "coord-it", "w1")
    config = container.write_config_dir("claude-code", "coord-it", "w1", 60)
    ctr = container.create("claude-code", "coord-it", "w1", wt, "default", secret, config, client=client)
    yield ctr, wt, secret
    container.release(ctr, secret, config)


def sh(ctr, cmd: str) -> tuple[int, str]:
    r = ctr.exec_run(["sh", "-c", cmd], user="dev")
    return r.exit_code, (r.output or b"").decode()


def test_c1_pinned_versions(box):
    ctr, _, _ = box
    assert policy.PINNED["claude-code"][1] in sh(ctr, "claude --version")[1]
    assert policy.PINNED["codex"][1] in sh(ctr, "codex --version")[1]


def test_c2_hardening(box):
    ctr, _, _ = box
    assert sh(ctr, "touch /etc/x")[0] != 0
    assert sh(ctr, "mount -t tmpfs none /mnt")[0] != 0
    ctr.reload()
    host = ctr.attrs["HostConfig"]
    assert host.get("PidsLimit") == policy.PIDS_LIMIT and host.get("ReadonlyRootfs") is True
    assert "ALL" in (host.get("CapDrop") or []) and any("no-new-privileges" in o for o in host.get("SecurityOpt") or [])


def test_c4_writes_outside_the_worktree_or_to_instructions_fail(box):
    ctr, wt, _ = box
    for path in ("/workspace/AGENTS.md", "/workspace/.claude/settings.json", "/workspace/.git", "/etc/passwd", "/opt/x"):
        assert sh(ctr, f"echo hi >> {path}")[0] != 0, path
    assert sh(ctr, "echo y = 2 >> /workspace/src/a.py")[0] == 0
    assert "y = 2" in (wt / "src" / "a.py").read_text()


def test_c6_secret_is_a_read_only_file_and_not_in_inspect(box):
    ctr, _, _ = box
    assert sh(ctr, f"cat {policy.SECRET_MOUNT}/anthropic")[1] == CANARY
    assert sh(ctr, f"echo x > {policy.SECRET_MOUNT}/anthropic")[0] != 0
    ctr.reload()
    assert CANARY not in str(ctr.attrs), "not in podman inspect"
    assert CANARY not in sh(ctr, "ps -eo args")[1]


def test_c8_egress_allowlist(box):
    ctr, _, _ = box
    assert sh(ctr, "curl -s -o /dev/null -m 10 https://api.anthropic.com")[0] == 0
    assert sh(ctr, "curl -s -o /dev/null -m 10 https://example.com")[0] != 0
    assert sh(ctr, "curl -s -o /dev/null -m 5 --noproxy '*' https://example.com")[0] != 0, "no route out without the proxy"
    assert sh(ctr, "curl -s -o /dev/null -m 5 http://host.containers.internal:8765")[0] != 0


def test_c12_only_memex_config_is_loaded(box):
    # Running the CLI needs a provider key; this checks what it would load: Memex's own settings in the tmpfs home,
    # and the repo's .claude/ (whose hook would write /tmp/pwned) read-only. --setting-sources user is pinned in argv.
    ctr, _, _ = box
    assert "apiKeyHelper" in sh(ctr, "cat /home/dev/.claude/settings.json")[1]
    assert "hooks" not in sh(ctr, "cat /home/dev/.claude/settings.json")[1]
    assert sh(ctr, "echo '{}' > /workspace/.claude/settings.json")[0] != 0
    assert sh(ctr, "test -e /tmp/pwned")[0] != 0
