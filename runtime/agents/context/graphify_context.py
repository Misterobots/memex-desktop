"""Scoped code context from the graphify knowledge graph (D3).

Runs in the runtime, never in the per-run sandbox (S4). Reads `<root>/graphify-out/graph.json` directly (a
node-link graph: nodes carry `id`, `label`, `source_file`; edges carry `source`, `target`, `relation`) so it is fast,
deterministic and needs no subprocess. Result is plain text capped to a token budget, ready for B11 to inject.

`scope` mirrors AgentSpec `context.graphify_scope`: None/"none" -> disabled, "project" -> whole graph, anything else
-> a glob matched against each node's source file (e.g. "runtime/agents/**").
"""

from __future__ import annotations

import fnmatch
import json
import os
import shutil
import subprocess
import threading

_CHARS_PER_TOKEN = 4
DEFAULT_BUDGET_TOKENS = 1500
_MAX_GRAPH_BYTES = 64 * 1024 * 1024

NO_GRAPH_NOTE = "[code graph] No code graph available (graphify-out/graph.json not found); skipping code context."


def _norm(path: str) -> str:
    p = (path or "").replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p.lower()


def _load_graph(root: str) -> tuple[list[dict], list[dict]] | None:
    path = os.path.join(root, "graphify-out", "graph.json")
    try:
        if os.path.getsize(path) > _MAX_GRAPH_BYTES:
            return None
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    nodes = [n for n in data.get("nodes") or [] if isinstance(n, dict) and n.get("id") is not None]
    edges = [e for e in (data.get("links") or data.get("edges") or []) if isinstance(e, dict)]
    return nodes, edges


def _in_scope(node: dict, scope: str | None) -> bool:
    if scope in ("project",):
        return True
    src = _norm(str(node.get("source_file") or ""))
    return bool(src) and fnmatch.fnmatch(src, _norm(scope))


def _label(node: dict) -> str:
    return str(node.get("label") or node.get("id"))


def _matches(node: dict, target: str) -> bool:
    t = _norm(target)
    if not t:
        return False
    src = _norm(str(node.get("source_file") or ""))
    if src and (src == t or src.endswith("/" + t) or t.endswith("/" + src)):
        return True
    return t in _label(node).lower()


def graphify_context(root: str, targets: list[str], scope: str | None = "project",
                     budget_tokens: int = DEFAULT_BUDGET_TOKENS) -> str:
    """Bounded text summary of the subgraph around `targets` (file paths or concept names).

    Returns "" when scope is none/empty or there are no targets, an explicit note when no graph exists, and a note
    when nothing matched. Output never exceeds `budget_tokens` (~4 chars/token).
    """
    if not scope or str(scope).strip().lower() == "none":
        return ""
    targets = [t for t in (targets or []) if t and t.strip()]
    if not targets or budget_tokens <= 0:
        return ""
    scope = str(scope).strip()
    scope = "project" if scope.lower() == "project" else scope

    graph = _load_graph(root)
    if graph is None:
        return NO_GRAPH_NOTE[: budget_tokens * _CHARS_PER_TOKEN]
    nodes, edges = graph
    by_id = {n["id"]: n for n in nodes if _in_scope(n, scope)}

    seeds: dict = {}
    for n in by_id.values():
        if any(_matches(n, t) for t in targets):
            seeds[n["id"]] = n
    if not seeds:
        note = f"[code graph] No nodes matched: {', '.join(targets[:5])}."
        return note[: budget_tokens * _CHARS_PER_TOKEN]

    # Collect edges touching a seed whose other end is in scope; seed-to-seed first, then by relation/label for stable output.
    rel_lines: dict = {}
    for e in edges:
        a, b = e.get("source"), e.get("target")
        if a not in by_id or b not in by_id or (a not in seeds and b not in seeds):
            continue
        rel_lines.setdefault(a, []).append((str(e.get("relation") or "related_to"), b))

    def _loc(n: dict) -> str:
        return f" ({n['source_file']})" if n.get("source_file") else ""

    lines = ["[code graph] Relevant code (from graphify):"]
    for sid in sorted(seeds, key=lambda i: (_label(seeds[i]).lower(), str(i))):
        lines.append(f"- {_label(seeds[sid])}{_loc(seeds[sid])}")
        for rel, other in sorted(rel_lines.get(sid, []), key=lambda r: (r[0], _label(by_id[r[1]]).lower())):
            lines.append(f"    {rel} -> {_label(by_id[other])}{_loc(by_id[other])}")
    # Edges pointing INTO a seed from a non-seed node are recorded under that node's source; surface them too.
    for a, outs in rel_lines.items():
        if a in seeds:
            continue
        for rel, b in outs:
            if b in seeds:
                lines.append(f"- {_label(by_id[a])}{_loc(by_id[a])}\n    {rel} -> {_label(seeds[b])}")

    cap = budget_tokens * _CHARS_PER_TOKEN
    out, used = [], 0
    for ln in lines:
        if used + len(ln) + 1 > cap - 20:
            out.append("… (truncated)")
            break
        out.append(ln)
        used += len(ln) + 1
    return "\n".join(out)[:cap]


# --- background refresh -----------------------------------------------------------------------------------------

_update_lock = threading.Lock()
_running: dict[str, subprocess.Popen] = {}


def schedule_graphify_update(root: str) -> subprocess.Popen | None:
    """Run `graphify update .` in `root` in the background (AST-only, no API cost).

    Returns the process, or None when graphify isn't installed or an update for this root is already running.
    Never raises; callers fire and forget after a run modifies code.
    """
    exe = shutil.which("graphify")
    if not exe:
        return None
    key = os.path.abspath(root)
    with _update_lock:
        prev = _running.get(key)
        if prev is not None and prev.poll() is None:
            return None
        try:
            proc = subprocess.Popen(
                [exe, "update", "."], cwd=key,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except OSError:
            return None
        _running[key] = proc
        return proc
