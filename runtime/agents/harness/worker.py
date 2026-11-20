"""Running a team member on Claude Code or Codex (H1–H3), end to end.

Order, each step stopping with a plain BLOCKED result when it can't go on:
1. consent for this provider (C14), and a saved credential for it (H0 5a);
2. a git worktree of the project folder (decision 2: worktree, never the folder itself);
3. the per-run secret and config folders, then the hardened container (C2–C4, C6, C8; no host fallback, C3);
4. the CLI with the fixed argv (C5), the prompt on stdin, the stream adapted (C7, C13) and capped (C10), Claude Code's
   permission prompts relayed to the user (C11);
5. release: the container, secret and config folders are always removed (C9);
6. the result as a return block. The worktree's changes are reported, sensitive paths flagged, and nothing is applied
   to the user's folder: the diff waits for review.
"""
from __future__ import annotations

import io
import json
import logging
import queue
import socket
import struct
import subprocess
import tarfile
import threading
import uuid
from pathlib import Path

from . import argv as argv_mod
from . import approval, consent, container, policy, review, runner
from .stream import StreamAdapter

logger = logging.getLogger("agents.harness.worker")


class DockerExecProcess:
    """A harness CLI run with `exec` in its container, in its own process group (so a stop reaches its children)."""

    def __init__(self, client, ctr, argv: list[str], prompt: str):
        self.client, self.ctr = client, ctr
        wrapper = ["setsid", "sh", "-c", 'echo $$ > /tmp/harness.pid; exec "$@"', "sh", *argv]
        self.exec_id = client.api.exec_create(ctr.id, wrapper, stdin=True, stdout=True, stderr=True, user="dev",
                                              workdir="/workspace")["Id"]
        sock = client.api.exec_start(self.exec_id, socket=True)
        self._sock = getattr(sock, "_sock", sock)
        self._lines: queue.Queue = queue.Queue()
        self._sock.sendall(prompt.encode("utf-8"))
        try:
            self._sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self) -> None:
        buf, out = b"", b""
        try:
            while True:
                chunk = self._sock.recv(65536)
                if not chunk:
                    break
                buf += chunk
                while len(buf) >= 8:
                    stream, size = buf[0], struct.unpack(">I", buf[4:8])[0]
                    if len(buf) < 8 + size:
                        break
                    data, buf = buf[8:8 + size], buf[8 + size:]
                    if stream == 1:
                        out += data
                        while b"\n" in out:
                            line, out = out.split(b"\n", 1)
                            self._lines.put(line.decode("utf-8", "replace"))
                    else:
                        logger.debug("[Harness] stderr: %s", data[:500])
        finally:
            if out:
                self._lines.put(out.decode("utf-8", "replace"))
            self._lines.put(EOFError)

    def read_line(self, timeout: float):
        try:
            item = self._lines.get(timeout=timeout)
        except queue.Empty:
            return None
        if item is EOFError:
            raise EOFError
        return item

    def _signal(self, sig: str) -> None:
        self.ctr.exec_run(["sh", "-c", f"kill -{sig} -- -$(cat /tmp/harness.pid) 2>/dev/null || true"], user="dev")

    def terminate(self) -> None:
        self._signal("TERM")

    def kill(self) -> None:
        self._signal("KILL")

    def alive(self) -> bool:
        try:
            return bool(self.client.api.exec_inspect(self.exec_id).get("Running"))
        except Exception:
            return False


def _read_file(ctr, path: str) -> bytes | None:
    try:
        stream, _ = ctr.get_archive(path)
        data = b"".join(stream)
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            member = tar.next()
            return tar.extractfile(member).read() if member else None
    except Exception:
        return None


def approvals_handler(ctr, owner_id: str, session_id: str, mode: str, publish, *, relay=approval.relay):
    """Answer each pending request from approve_mcp.py through the user (C11)."""
    seen: set[str] = set()

    def handle() -> int:
        out = ctr.exec_run(["sh", "-c", "ls /tmp/memex-approve 2>/dev/null || true"], user="dev")
        names = (out.output or b"").decode().split() if hasattr(out, "output") else []
        handled = 0
        for name in names:
            if not name.endswith(".req") or name in seen:
                continue
            seen.add(name)
            raw = _read_file(ctr, f"/tmp/memex-approve/{name}")
            try:
                req = json.loads(raw or b"{}")
            except ValueError:
                req = {}
            decision = "deny"
            if req.get("tool_name"):
                decision = relay(owner_id, session_id, f"harness-{uuid.uuid4().hex[:12]}", str(req["tool_name"]),
                                 req.get("input") or {}, mode, publish=publish)
            container.put_file(ctr, f"/tmp/memex-approve/{name[:-4]}.resp", json.dumps({"decision": decision}).encode())
            handled += 1
        return handled
    return handle


def _changes(worktree: Path) -> tuple[list[str], str]:
    def git(*args):
        return subprocess.run(["git", *args], cwd=str(worktree), capture_output=True, text=True, timeout=60).stdout
    paths = [line[3:].strip() for line in git("status", "--porcelain", "--untracked-files=all").splitlines() if line.strip()]
    return paths, git("diff")


def blocked(text: str) -> str:
    return (f"CHANGED: nothing\nEVIDENCE: none\nNOT CHECKED: everything (the member didn't run)\n"
            f"UNCERTAINTY: none\nNEXT: BLOCKED: {text}\n")


def run_member(session, worker_id: str, runtime: str, prompt: str, *, mode: str = "default", model: str | None = None,
               caps: runner.Caps | None = None, publish=lambda _d: None) -> str:
    """Run one member on an external harness. Returns the worker's result text, ending in a return block."""
    owner = str(getattr(session, "owner_id", "") or "anonymous")
    caps = caps or runner.Caps()
    name = {"claude-code": "Claude Code", "codex": "Codex"}[runtime]
    if not consent.granted(owner, runtime):
        return blocked(f"allow {name} for this member in Settings (consent for {policy.PROVIDER[runtime]} isn't given yet)")
    key = consent.credential(owner, runtime)
    if not key:
        return blocked(f"save an {policy.PROVIDER[runtime].title()} API key for {name} in Settings")
    host_path = (getattr(session, "recovery_contract", {}) or {}).get("host_path")
    if not host_path:
        return blocked(f"{name} members need a project folder; link one to this task")
    if runtime == "codex" and mode != "plan":
        publish({"type": "agent_event", "content": "Codex runs without permission prompts: it is limited to its workspace "
                 "and the egress allowlist (approved policy).", "event_type": "status", "automated": True})
    cid = getattr(session, "coordination_id", "run")
    ctr = secret_dir = config_dir = None
    try:
        argv = argv_mod.build(runtime, mode, model=model, max_turns=caps.max_turns)
        worktree = container.make_worktree(host_path, cid, worker_id)
        secret_dir = container.write_secret(runtime, key, cid, worker_id)
        config_dir = container.write_config_dir(runtime, cid, worker_id, approval.timeout_s())
        ctr = container.create(runtime, cid, worker_id, worktree, mode, secret_dir, config_dir)
        from coordination import session_sandbox as sb
        client = sb._client_and_module()[1]
        proc = DockerExecProcess(client, ctr, argv, prompt)
        adapter = StreamAdapter(runtime, secrets=(key,))
        handler = approvals_handler(ctr, owner, getattr(session, "session_id", cid), mode, publish) if runtime == "claude-code" else None
        worker = getattr(session, "workers", {}).get(worker_id)
        result = runner.run(proc, adapter, caps, publish=publish, approvals=handler,
                            cancelled=(lambda: worker.cancel_flag.is_set()) if worker is not None else (lambda: False))
    except (container.HarnessUnavailable, argv_mod.ArgvError) as exc:
        return blocked(str(exc))
    finally:
        container.release(ctr, secret_dir, config_dir)
    changed, diff = _changes(worktree)
    flags = review.flagged(changed, diff)
    note = (f"Changes are in the worktree {worktree}, not applied to your folder; review the diff first."
            + (f" Flagged for review (instructions, config or CI): {', '.join(flags)}." if flags else ""))
    text = result.text.strip()
    evidence = f"{name} transcript: {result.turns} turn(s), about US${result.spend_usd:.2f}"
    if result.status != "completed":
        return (f"{text}\n\nCHANGED: {', '.join(changed) or 'nothing'}\nEVIDENCE: {evidence}\n"
                f"NOT CHECKED: {note}\nUNCERTAINTY: the run didn't finish\nNEXT: BLOCKED: {result.reason}\n")
    return (f"{text}\n\nCHANGED: {', '.join(changed) or 'nothing'}\nEVIDENCE: {evidence}\n"
            f"NOT CHECKED: {note}\nUNCERTAINTY: {name}'s own checks weren't re-run by Memex\n"
            f"NEXT: review the worktree diff and apply it if it's right\n")
