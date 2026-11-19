"""Where the harness keeps its database files.

One folder, ``MEMEX_DATA_DIR`` (default ``~/.memex/harness``; the app sets it to a folder under its own data), holds:

  harness.sqlite   the default schema (conversations, preferences, provider keys, ...)
  swarm.sqlite     the ``swarm`` schema (goals, runs, sessions, training runs, ...), attached under that name

so the SQL written for Postgres (``swarm.goals``) keeps working unchanged.
"""
from __future__ import annotations

import os
from pathlib import Path

SCHEMAS = ("swarm",)


def data_dir() -> Path:
    base = os.environ.get("MEMEX_DATA_DIR")
    return Path(base) if base else Path.home() / ".memex" / "harness"


def main_db() -> Path:
    return data_dir() / "harness.sqlite"


def schema_db(schema: str) -> Path:
    return data_dir() / f"{schema}.sqlite"
