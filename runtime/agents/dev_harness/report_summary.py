"""One-line summary of a subagent's final report, for its "Finished:" event."""
import re

_UNVERIFIED = re.compile(r"^\s*\[Unverified[^\]]*\]\s*", re.IGNORECASE)


def report_summary(text: str, limit: int = 120) -> str:
    """First meaningful line of the report, without an [Unverified...] prefix or heading marks."""
    text = _UNVERIFIED.sub("", str(text or ""))
    for raw in text.splitlines():
        line = re.sub(r"^\s*(?:#{1,6}\s*|>\s*|[-*+]\s+|\d+[.)]\s+)", "", raw).strip()
        line = line.replace("**", "").replace("__", "").strip("`# ").strip()
        if not re.search(r"\w", line):
            continue  # blank lines, rules ("---") and bare markers
        return line if len(line) <= limit else line[:limit] + "…"
    return ""
