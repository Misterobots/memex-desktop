"""`.agents/skills` is the canonical skill folder; `.claude/skills` must mirror it exactly (plan task K2).

Edit skills under `.agents/skills`, then copy them to `.claude/skills`. This test fails when the two drift.
"""
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
CANON, MIRROR = REPO / ".agents" / "skills", REPO / ".claude" / "skills"


def _files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes().replace(b"\r\n", b"\n")
            for p in root.rglob("*") if p.is_file()}


@pytest.mark.skipif(not CANON.is_dir(), reason="no canonical skills folder in this checkout")
def test_claude_skills_mirror_agents_skills():
    canon, mirror = _files(CANON), _files(MIRROR) if MIRROR.is_dir() else {}
    missing = sorted(set(canon) - set(mirror))
    extra = sorted(set(mirror) - set(canon))
    differ = sorted(k for k in set(canon) & set(mirror) if canon[k] != mirror[k])
    assert not (missing or extra or differ), (
        f"skill mirror drift: missing in .claude {missing}, only in .claude {extra}, different {differ}. "
        "Edit .agents/skills and copy to .claude/skills."
    )
