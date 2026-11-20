"""Diff review for harness work (C13, H0 section 7.4). Changes come back as a diff and are never applied silently;
these paths are flagged so the review calls them out."""
from __future__ import annotations

import re

from . import policy

_SCRIPTS = re.compile(r'^[+-]\s*"scripts"\s*:|^[+-]\s*"(pre|post)?(install|prepare|test|build|start)"\s*:', re.M)


def flagged(changed_paths: list[str], diff_text: str = "") -> list[str]:
    """The changed paths a reviewer must look at: instructions, agent/CI config, git internals, package scripts."""
    out = []
    for p in changed_paths:
        norm = p.replace("\\", "/")
        while norm.startswith("./"):
            norm = norm[2:]
        if any(norm == s.rstrip("/") or norm.startswith(s) for s in policy.SENSITIVE_PREFIXES):
            out.append(p)
        elif norm.endswith("package.json") and _touches_scripts(diff_text, norm):
            out.append(p)
    return out


def _touches_scripts(diff_text: str, path: str) -> bool:
    if not diff_text:
        return True  # can't tell: flag it
    section = re.split(r"^diff --git ", diff_text, flags=re.M)
    for s in section:
        if s.startswith(f"a/{path} ") or f" b/{path}\n" in s.split("\n", 1)[0] + "\n":
            return bool(_SCRIPTS.search(s))
    return False
