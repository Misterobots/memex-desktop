"""The harness command line (C5, H0 section 4): a fixed template per runtime and Memex mode.

Spec or user text never becomes a flag. The only values that vary are the model name, turn cap and paths Memex
chooses, and each is checked. Bypass modes are refused outright: an external harness never gets more freedom than
the Memex mode, and `bypass` is not offered at all in v1.
"""
from __future__ import annotations

import re

from . import policy

MODES = ("plan", "default", "acceptEdits")
FORBIDDEN = ("--dangerously-skip-permissions", "bypassPermissions", "danger-full-access", "--dangerously-bypass-approvals-and-sandbox",
             "--yolo", "--full-auto")
_MODEL = re.compile(r"^[A-Za-z0-9._:/-]{1,80}$")
NO_INSTALL = ("Bash(npm install:*)", "Bash(npm i:*)", "Bash(pip install:*)", "Bash(pip3 install:*)", "Bash(apk add:*)",
              "Bash(yarn add:*)", "Bash(pnpm add:*)")


class ArgvError(ValueError):
    pass


def check_mode(mode: str) -> str:
    if mode == "bypass":
        raise ArgvError("bypass isn't offered for external harnesses; Memex runs them in plan, default or acceptEdits")
    if mode not in MODES:
        raise ArgvError(f"unknown permission mode {mode!r}")
    return mode


def build(runtime: str, mode: str, *, model: str | None = None, max_turns: int = policy.DEFAULT_MAX_TURNS,
          mcp_config: str = "/home/dev/.memex/mcp.json") -> list[str]:
    """The argv for one harness run. The prompt goes on stdin, never on the command line."""
    check_mode(mode)
    if model is not None and not _MODEL.match(model):
        raise ArgvError(f"model name {model!r} has characters a model name can't have")
    if not isinstance(max_turns, int) or not 1 <= max_turns <= 200:
        raise ArgvError("max_turns must be between 1 and 200")
    if runtime == "claude-code":
        argv = ["claude", "-p", "--output-format", "stream-json", "--verbose",
                "--permission-mode", mode, "--max-turns", str(max_turns),
                "--setting-sources", "user", "--strict-mcp-config", "--mcp-config", mcp_config,
                "--disallowedTools", ",".join(NO_INSTALL)]
        if mode != "plan":
            argv += ["--permission-prompt-tool", "mcp__memex__approve"]
        if model:
            argv += ["--model", model]
    elif runtime == "codex":
        sandbox = "read-only" if mode == "plan" else "workspace-write"
        argv = ["codex", "exec", "--json", "--sandbox", sandbox, "--skip-git-repo-check",
                "-c", "approval_policy=never", "-c", "project_doc_max_bytes=65536"]
        if model:
            argv += ["--model", model]
        argv.append("-")  # read the prompt from stdin
    else:
        raise ArgvError(f"{runtime!r} is not an external harness")
    validate(argv)
    return argv


def validate(argv: list[str]) -> None:
    """Refuse anything that would loosen the template, wherever it came from."""
    for part in argv:
        for bad in FORBIDDEN:
            if bad in part:
                raise ArgvError(f"refused flag {bad!r}: external harnesses never run without Memex's permission checks")
