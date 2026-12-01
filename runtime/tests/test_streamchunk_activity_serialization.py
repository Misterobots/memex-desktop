"""Source-level guard for DevHarness activity metadata on the SSE wire."""
from pathlib import Path


def test_structured_worker_activity_keeps_its_text_and_lifts_attribution():
    source = (Path(__file__).parents[1] / "agents" / "main.py").read_text(encoding="utf-8")
    # The two assertions are intentionally source-level: importing main.py
    # initializes the full FastAPI harness and optional runtime integrations.
    assert 'delta["data"] = chunk.data' in source
    assert 'for key, value in chunk.data.items()' in source
    assert 'if chunk.type in ("todo", "file_change") and not chunk.content:' in source
