"""
host_readonly.py — read-only access to a linked project folder on the host.

Used only when a coordinated run is linked to a host folder (session mode
"host_dir") and no container engine is reachable. Agents can still read,
list and search that folder, so questions about a project ("summarize it",
"where is X handled") work without Docker. Nothing here writes, deletes or
executes anything: the sandbox tools that would (write_file, edit_file,
run_command, git) are refused by tools/sandbox_ops.py with a message that
names Docker as the missing piece.

Paths use the same vocabulary as the container (/workspace/...), so a model's
tool calls mean the same thing in both modes. Every path is resolved with
realpath and must stay inside the linked root, which also stops a symlink or
junction inside the project from reaching elsewhere on the machine.
"""
from __future__ import annotations

import fnmatch
import os
import re
from pathlib import PurePosixPath

WORKSPACE = "/workspace"
MAX_OUTPUT = 64 * 1024
MAX_FILE_BYTES = 2 * 1024 * 1024
_SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".next", ".cache"}
_MAX_FILES_SCANNED = 20000


def _resolve(root: str, path: str | None) -> str:
    """Map a /workspace-relative or relative path onto `root`, refusing escapes."""
    root_real = os.path.realpath(root)
    p = (path or "").strip().replace("\\", "/")
    if p in ("", ".", "/", WORKSPACE):
        return root_real
    if p.startswith(WORKSPACE + "/"):
        p = p[len(WORKSPACE) + 1:]
    rel = PurePosixPath(p.lstrip("/"))
    if any(part == ".." for part in rel.parts):
        raise ValueError(f"Path traversal rejected: {path!r}")
    target = os.path.realpath(os.path.join(root_real, *rel.parts))
    if os.path.normcase(os.path.commonpath([target, root_real])) != os.path.normcase(root_real):
        raise ValueError(f"Path is outside the linked project: {path!r}")
    return target


def _rel(root: str, abs_path: str) -> str:
    return os.path.relpath(abs_path, os.path.realpath(root)).replace("\\", "/")


def _cap(text: str) -> str:
    return text if len(text) <= MAX_OUTPUT else text[:MAX_OUTPUT] + f"\n... (truncated at {MAX_OUTPUT} chars)"


def _walk(root: str, start: str):
    """Yield files under `start`, skipping bulky tool directories, with a hard cap."""
    seen = 0
    for dirpath, dirnames, filenames in os.walk(start):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS and not os.path.islink(os.path.join(dirpath, d)))
        for name in sorted(filenames):
            seen += 1
            if seen > _MAX_FILES_SCANNED:
                return
            yield os.path.join(dirpath, name)


def read_file(
    root: str,
    path: str,
    offset: int | float | str | None = None,
    limit: int | float | str | None = None,
) -> str:
    target = _resolve(root, path)
    if not os.path.isfile(target):
        return f"Error reading {path}: no such file"
    if os.path.getsize(target) > MAX_FILE_BYTES:
        return f"Error reading {path}: file is larger than {MAX_FILE_BYTES // 1024} KB"
    with open(target, "rb") as fh:
        data = fh.read()
    if b"\x00" in data[:8192]:
        return f"{path} is a binary file ({len(data)} bytes); not shown."
    text = data.decode("utf-8", errors="replace")

    start_line: int | None = None
    line_count: int | None = None
    if offset is not None:
        try:
            start_line = max(1, int(float(str(offset).strip())))
        except (ValueError, TypeError):
            start_line = 1
    if limit is not None:
        try:
            line_count = max(1, int(float(str(limit).strip())))
        except (ValueError, TypeError):
            line_count = None

    if start_line is not None or line_count is not None:
        lines = text.splitlines(keepends=True)
        s_idx = (start_line or 1) - 1
        e_idx = s_idx + line_count if line_count is not None else len(lines)
        return _cap("".join(lines[s_idx:e_idx]))

    return _cap(text)


def list_dir(root: str, path: str = ".") -> str:
    target = _resolve(root, path)
    if not os.path.isdir(target):
        return f"Error listing {path}: not a directory"
    lines = []
    for name in sorted(os.listdir(target)):
        full = os.path.join(target, name)
        if os.path.isdir(full):
            lines.append(f"{name}/")
        else:
            try:
                lines.append(f"{name}  ({os.path.getsize(full)} bytes)")
            except OSError:
                lines.append(name)
    return _cap("\n".join(lines)) or "(empty directory)"


def glob(root: str, pattern: str) -> str:
    if not pattern or not pattern.strip():
        return "Error: pattern must not be empty"
    pat = pattern.strip().replace("\\", "/")
    if pat.startswith(WORKSPACE + "/"):
        pat = pat[len(WORKSPACE) + 1:]
    # rg -g semantics: a pattern without a slash matches the file name anywhere.
    by_name = "/" not in pat.lstrip("*")
    hits = []
    for f in _walk(root, os.path.realpath(root)):
        rel = _rel(root, f)
        if fnmatch.fnmatch(os.path.basename(rel) if by_name else rel, pat) or (not by_name and fnmatch.fnmatch(rel, pat.replace("**/", ""))):
            hits.append(rel)
    return _cap("\n".join(hits)) if hits else f"No files match {pattern!r}."


def grep(root: str, pattern: str, path: str = ".", ignore_case: bool = False, file_glob: str | None = None) -> str:
    if not pattern or not pattern.strip():
        return "Error: pattern must not be empty"
    try:
        rx = re.compile(pattern, re.IGNORECASE if ignore_case else 0)
    except re.error as e:
        return f"Error: invalid pattern — {e}"
    start = _resolve(root, path)
    files = [start] if os.path.isfile(start) else _walk(root, start)
    out: list[str] = []
    size = 0
    for f in files:
        rel = _rel(root, f)
        if file_glob and not fnmatch.fnmatch(os.path.basename(rel), file_glob) and not fnmatch.fnmatch(rel, file_glob):
            continue
        try:
            if os.path.getsize(f) > MAX_FILE_BYTES:
                continue
            with open(f, "rb") as fh:
                data = fh.read()
        except OSError:
            continue
        if b"\x00" in data[:8192]:
            continue
        for n, line in enumerate(data.decode("utf-8", errors="replace").splitlines(), 1):
            if rx.search(line):
                row = f"{rel}:{n}:{line[:400]}"
                out.append(row)
                size += len(row) + 1
                if size > MAX_OUTPUT:
                    return _cap("\n".join(out))
    return "\n".join(out) if out else f"No matches for {pattern!r}."
