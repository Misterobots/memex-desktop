"""The harness container (H0 sections 3, 5, 5a, 8; controls C2, C3, C4, C6, C8, C15).

- C3: a harness only ever runs in a container. No engine means the member fails with a plain message; there is no
  host-ro: fallback and no host process.
- C2: hardened run arguments, for harness containers only (today's Memex session containers are unchanged).
- C4: the workspace is a git worktree of the user's folder (decision 2), never the folder itself. Instruction and
  config paths are bind-mounted read-only over it. In plan mode the whole workspace is read-only.
- C6: the credential is a 0600 file in a per-run host folder, mounted read-only at /run/memex-secret. It is never
  in argv or the container environment, and the folder is deleted on release and by the startup sweep.
- C8: the container sits on an internal network whose only way out is the egress proxy (egress.py).
- C15: no mount source is ever under the user's home except the chosen worktree, and never a .claude* or .codex path.
"""
from __future__ import annotations

import io
import json
import logging
import os
import shutil
import stat
import subprocess
import tarfile
import time
from pathlib import Path

from . import policy

logger = logging.getLogger("agents.harness.container")


class HarnessUnavailable(RuntimeError):
    """The member can't start, for a reason the user can act on."""


def _data_dir() -> Path:
    from memex_db.paths import data_dir
    return Path(data_dir())


def container_name(coordination_id: str, worker_id: str) -> str:
    safe = "".join(c if c.isalnum() or c in "-_" else "-" for c in f"{coordination_id}-{worker_id}")
    return f"memex-harness-{safe}"[:120]


# -- workspace ---------------------------------------------------------------------------------------------------

def make_worktree(host_path: str, coordination_id: str, worker_id: str, *, git=None) -> Path:
    """A detached git worktree of the user's folder at HEAD, under Memex's data folder."""
    run = git or (lambda args, cwd: subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60))
    src = Path(host_path)
    if not (src / ".git").exists():
        raise HarnessUnavailable(f"{host_path} isn't a git repository; Claude Code and Codex members work in a git worktree of the project.")
    dest = _data_dir() / "harness-worktrees" / container_name(coordination_id, worker_id)
    dest.parent.mkdir(parents=True, exist_ok=True)
    out = run(["worktree", "add", "--detach", str(dest), "HEAD"], str(src))
    if getattr(out, "returncode", 1) != 0:
        raise HarnessUnavailable(f"Couldn't make a git worktree of {host_path}: {getattr(out, 'stderr', '')[:300]}")
    return dest


# -- the credential ----------------------------------------------------------------------------------------------

def write_secret(runtime: str, key: str, coordination_id: str, worker_id: str) -> Path:
    """The per-run secret folder (0700) holding the credential file (0600). Returns the folder."""
    folder = _data_dir() / "harness-secrets" / container_name(coordination_id, worker_id)
    folder.mkdir(parents=True, exist_ok=True)
    os.chmod(folder, stat.S_IRWXU)
    if runtime == "claude-code":
        path, body = folder / "anthropic", key
    else:
        path, body = folder / "codex-auth.json", json.dumps({"OPENAI_API_KEY": key})
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(body)
    os.chmod(path, 0o600)
    return folder


def remove_secret(folder: Path | None) -> None:
    if folder and Path(folder).exists():
        shutil.rmtree(folder, ignore_errors=True)


# -- config the CLIs read from the tmpfs home ---------------------------------------------------------------------

APPROVE_MCP = Path(__file__).with_name("approve_mcp.py")


def config_files(runtime: str, approval_timeout_s: int) -> dict[str, str]:
    """Files copied into /home/dev at start (from a read-only mount). None of them holds a secret."""
    files = {".memex/approve_mcp.py": APPROVE_MCP.read_text(encoding="utf-8")}
    if runtime == "claude-code":
        files[".claude/settings.json"] = json.dumps({
            "apiKeyHelper": f"cat {policy.SECRET_MOUNT}/anthropic",
            "permissions": {"defaultMode": "default"},
            "env": dict(policy.TELEMETRY_OFF_ENV["claude-code"]),
        }, indent=2)
        files[".memex/mcp.json"] = json.dumps({"mcpServers": {"memex": {
            "command": "python3", "args": ["/home/dev/.memex/approve_mcp.py", "--timeout", str(approval_timeout_s)]}}})
    else:
        files[".codex/config.toml"] = ("approval_policy = \"never\"\n"
                                       "[sandbox_workspace_write]\nnetwork_access = true\n"
                                       "[shell_environment_policy]\ninherit = \"core\"\n")
    return files


# -- mounts and run arguments ------------------------------------------------------------------------------------

def mounts(worktree: Path, mode: str, secret_dir: Path, config_dir: Path, engine_path=lambda p: p) -> dict:
    """Volumes for one harness container. Read-only overlays come after the workspace so they win."""
    ws_mode = "ro" if mode == "plan" else "rw"
    vols = {engine_path(str(worktree)): {"bind": "/workspace", "mode": ws_mode}}
    for rel in policy.READ_ONLY_PATHS:
        p = worktree / rel
        if p.exists():
            vols[engine_path(str(p))] = {"bind": f"/workspace/{rel}", "mode": "ro"}
    vols[engine_path(str(secret_dir))] = {"bind": policy.SECRET_MOUNT, "mode": "ro"}
    vols[engine_path(str(config_dir))] = {"bind": "/run/memex-config", "mode": "ro"}
    return vols


def check_mount_sources(volumes: dict, *, home: str | None = None, allowed: list[str] = ()) -> None:
    """C15: refuse a mount of the user's home (other than Memex's own folders) or of any .claude*/.codex path."""
    home_p = Path(home or Path.home()).resolve()
    ok = [Path(a).resolve() for a in allowed]
    for src in volumes:
        p = Path(src)
        parts = [x.lower() for x in p.parts]
        if any(x.startswith(".claude") or x == ".codex" for x in parts) and not any(_under(p, a) for a in ok):
            raise HarnessUnavailable(f"refusing to mount {src}: host Claude/Codex config is never mounted")
        try:
            rp = p.resolve()
        except OSError:
            rp = p
        if _under(rp, home_p) and not any(_under(rp, a) for a in ok):
            raise HarnessUnavailable(f"refusing to mount {src}: it is inside your home folder")


def _under(p: Path, base: Path) -> bool:
    try:
        p.resolve().relative_to(base.resolve())
        return True
    except (ValueError, OSError):
        return False


def run_kwargs(runtime: str, name: str, coordination_id: str, volumes: dict) -> dict:
    """C2: hardened arguments for a harness container. Never used for Memex's own session containers."""
    proxy = f"http://{policy.EGRESS_PROXY_NAME}:{policy.EGRESS_PROXY_PORT}"
    env = {
        "HOME": "/home/dev",
        "CLAUDE_CONFIG_DIR": "/home/dev/.claude",
        "CODEX_HOME": "/home/dev/.codex",
        "HTTPS_PROXY": proxy, "HTTP_PROXY": proxy, "https_proxy": proxy, "http_proxy": proxy,
        "NO_PROXY": "", **policy.TELEMETRY_OFF_ENV[runtime],
    }
    return dict(
        image=policy.HARNESS_IMAGE, name=name, command=["tail", "-f", "/dev/null"], detach=True,
        user="dev", working_dir="/workspace", network=policy.HARNESS_NETWORK,
        cap_drop=["ALL"], security_opt=["no-new-privileges"], read_only=True,
        tmpfs={"/tmp": "rw,size=512m,mode=1777", "/home/dev": "rw,size=512m,uid=1000,mode=0700"},
        pids_limit=policy.PIDS_LIMIT, mem_limit=policy.MEM_LIMIT, nano_cpus=policy.NANO_CPUS,
        privileged=False, volumes=volumes, environment=env,
        labels={policy.HARNESS_LABEL: runtime, "memex.coordination_id": coordination_id},
    )


# -- engine operations -------------------------------------------------------------------------------------------

def ensure_network(client, egress_script: Path, engine_path=lambda p: p) -> None:
    """The internal harness network and its egress proxy (C8). Idempotent."""
    nets = {n.name for n in client.networks.list()}
    if policy.HARNESS_NETWORK not in nets:
        client.networks.create(policy.HARNESS_NETWORK, driver="bridge", internal=True,
                               labels={policy.HARNESS_LABEL: "network"})
    try:
        client.containers.get(policy.EGRESS_PROXY_NAME)
        return
    except Exception:
        pass
    allow = sorted({h for hosts in policy.EGRESS_ALLOW.values() for h in hosts})
    from coordination.session_sandbox import _resolve_own_networks
    outside = _resolve_own_networks(client)[0]
    proxy = client.containers.run(
        image=policy.HARNESS_IMAGE, name=policy.EGRESS_PROXY_NAME, detach=True, user="dev", network=outside,
        command=["python3", "/opt/memex/egress.py", "--port", str(policy.EGRESS_PROXY_PORT), "--allow", ",".join(allow)],
        volumes={engine_path(str(egress_script)): {"bind": "/opt/memex/egress.py", "mode": "ro"}},
        cap_drop=["ALL"], security_opt=["no-new-privileges"], read_only=True, pids_limit=128, mem_limit="256m",
        labels={policy.HARNESS_LABEL: "egress"})
    client.networks.get(policy.HARNESS_NETWORK).connect(proxy, aliases=[policy.EGRESS_PROXY_NAME])


def create(runtime: str, coordination_id: str, worker_id: str, worktree: Path, mode: str, secret_dir: Path,
           config_dir: Path, *, client=None, reachable=None):
    """Start the member's container. Raises HarnessUnavailable without an engine (never a host fallback)."""
    from coordination import session_sandbox as sb
    if not (reachable or sb.container_engine_reachable)():
        raise HarnessUnavailable("Claude Code and Codex members only run inside Memex's container sandbox, "
                                 "and no container engine is running. Start the sandbox in Settings and try again.")
    client = client or sb._client_and_module()[1]
    vols = mounts(worktree, mode, secret_dir, config_dir, sb.engine_path)
    check_mount_sources({k: v for k, v in vols.items()}, allowed=[str(_data_dir())])
    ensure_network(client, Path(__file__).with_name("egress.py"), sb.engine_path)
    name = container_name(coordination_id, worker_id)
    container = client.containers.run(**run_kwargs(runtime, name, coordination_id, vols))
    # Copy the Memex-written config from the read-only mount into the tmpfs home (no secret in this argv).
    container.exec_run(["sh", "-c", "cp -r /run/memex-config/. /home/dev/ && chmod -R go-rwx /home/dev"], user="dev")
    if runtime == "codex":
        container.exec_run(["sh", "-c", f"mkdir -p /home/dev/.codex && cp {policy.SECRET_MOUNT}/codex-auth.json /home/dev/.codex/auth.json"],
                           user="dev")
    return container


def write_config_dir(runtime: str, coordination_id: str, worker_id: str, approval_timeout_s: int) -> Path:
    folder = _data_dir() / "harness-config" / container_name(coordination_id, worker_id)
    for rel, text in config_files(runtime, approval_timeout_s).items():
        p = folder / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8", newline="\n")
    return folder


def put_file(container, path: str, data: bytes) -> None:
    """Write one file into the container with an archive copy (never through a command line)."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        info = tarfile.TarInfo(name=os.path.basename(path))
        info.size, info.mode, info.mtime, info.uid, info.gid = len(data), 0o600, int(time.time()), 1000, 1000
        tar.addfile(info, io.BytesIO(data))
    container.put_archive(os.path.dirname(path), buf.getvalue())


def release(container, secret_dir: Path | None, config_dir: Path | None = None) -> None:
    """Stop and remove the container, then delete the secret and config folders. Never raises."""
    try:
        if container is not None:
            try:
                container.stop(timeout=5)
            finally:
                container.remove(force=True)
    except Exception as exc:
        logger.warning("[Harness] container release failed: %s", exc)
    remove_secret(secret_dir)
    if config_dir:
        shutil.rmtree(config_dir, ignore_errors=True)


def sweep_orphans(client=None) -> int:
    """Startup: remove labelled harness containers and any per-run secret folders left by a crash."""
    removed = 0
    try:
        from coordination import session_sandbox as sb
        client = client or sb._client_and_module()[1]
        for c in client.containers.list(all=True, filters={"label": policy.HARNESS_LABEL}):
            if c.labels.get(policy.HARNESS_LABEL) in policy.EXTERNAL:
                c.remove(force=True)
                removed += 1
    except Exception as exc:
        logger.info("[Harness] orphan sweep skipped containers: %s", exc)
    for sub in ("harness-secrets", "harness-config"):
        base = _data_dir() / sub
        if base.exists():
            for d in base.iterdir():
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
    return removed
