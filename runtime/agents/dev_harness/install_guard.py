"""Installing software is the user's decision, every time.

Any agent that wants to install an application, package or tool goes through
`install_tool`, which carries a short form: what the tool is, what it is for, how it
applies to the project, where it comes from, and the exact command. The user sees that
form and approves or rejects it. A plain `run_command` that installs something is
refused with a pointer to `install_tool`, so there is no quiet way around the form.
"""
from __future__ import annotations

import re

INSTALL_TOOL = "install_tool"
FIELDS = ("name", "purpose", "project_relevance", "source", "command")
LABELS = {
    "name": "Tool",
    "purpose": "Intended use",
    "project_relevance": "How it applies to the project",
    "source": "Source",
    "command": "Command",
}

_MANAGERS = (
    r"pip3?", r"python3?\s+-m\s+pip", r"uv\s+pip", r"pipx", r"poetry", r"conda", r"mamba", r"micromamba",
    r"npm", r"pnpm", r"yarn", r"bun", r"npx\s+--yes",
    r"apt(?:-get)?", r"apk", r"dnf", r"yum", r"zypper", r"pacman", r"brew", r"port", r"snap", r"flatpak",
    r"choco", r"winget", r"scoop", r"cargo", r"go", r"gem", r"composer", r"dotnet\s+tool", r"nuget",
)
_INSTALL = re.compile(
    r"(?:^|[;&|(]\s*|\bsudo\s+)(?:" + "|".join(_MANAGERS) + r")\s+(?:-\S+\s+)*(?:install|add|i|get|ci)\b",
    re.IGNORECASE,
)
# Fetch-and-run installers: curl/wget piped into a shell.
_PIPE_TO_SHELL = re.compile(r"\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b", re.IGNORECASE)


def is_install_command(command: str) -> bool:
    text = command or ""
    return bool(_INSTALL.search(text) or _PIPE_TO_SHELL.search(text))


REFUSAL = (
    "Refused: that command installs software, and installs need the user's approval. "
    "Call install_tool instead, with: name (the tool), purpose (what you will use it for), "
    "project_relevance (how it applies to this project), source (where it comes from: the "
    "package registry, repository or URL) and command (the exact install command)."
)

SUBAGENT_REFUSAL = (
    "Refused: that command installs software. Sub-agents cannot install anything. "
    "Finish what you can without it and report which tool you need, why, and where it comes from."
)


def missing_fields(args: dict) -> list[str]:
    return [f for f in FIELDS if not str((args or {}).get(f, "")).strip()]


def form_lines(args: dict) -> list[str]:
    return [f"{LABELS[f]}: {str((args or {}).get(f, '')).strip()}" for f in FIELDS]


def rejection_reply(args: dict) -> str:
    """What the agent says when the user rejects an install: acknowledged, and the request restated."""
    name = str((args or {}).get("name", "")).strip() or "the tool"
    details = "\n".join(f"- **{line.split(': ', 1)[0]}:** {line.split(': ', 1)[1]}" for line in form_lines(args))
    return (
        f"Understood: you rejected installing **{name}**, so I haven't installed it and I've stopped here.\n\n"
        f"For reference, this is what I asked for:\n{details}\n\n"
        "Tell me how you'd like to proceed, for example a different tool, or continuing without it."
    )


TOOL_DEFINITION = {
    "type": "function",
    "function": {
        "name": INSTALL_TOOL,
        "description": (
            "Install an application, package or tool in the sandbox. This is the only way to install "
            "anything: the user reviews the request and approves or rejects it. Fill every field honestly."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "The tool or package, e.g. 'hactool' or 'ripgrep'"},
                "purpose": {"type": "string", "description": "What you will use it for, in one sentence"},
                "project_relevance": {"type": "string", "description": "How it applies to this project and the current step"},
                "source": {"type": "string", "description": "Where it comes from: registry (PyPI, npm, apk…), repository URL, or download URL"},
                "command": {"type": "string", "description": "The exact command that installs it"},
            },
            "required": list(FIELDS),
        },
    },
}


# Commands the user approved, each usable once. Only the approval path adds to it, so a
# model cannot grant itself an install by passing a flag in run_command's arguments.
import threading as _threading

_approved: dict = {}
_lock = _threading.Lock()


def allow_once(command: str) -> None:
    with _lock:
        _approved[command] = _approved.get(command, 0) + 1


def consume(command: str) -> bool:
    with _lock:
        count = _approved.get(command, 0)
        if not count:
            return False
        if count == 1:
            del _approved[command]
        else:
            _approved[command] = count - 1
        return True
