"""Session storage for the agent framework (phidata), on SQLite instead of Postgres.

The agents keep their conversation sessions through ``phi.storage.agent``. Postgres was one implementation
(``PgAgentStorage``); phidata's SQLite one (``SqlAgentStorage``) has the same interface, so an agent does not know the
difference. All tables share one file, ``agent_sessions.sqlite``, in the harness data folder.
"""
from __future__ import annotations

from . import paths


def agent_storage(table_name: str):
    """Session storage for one kind of agent (one table per kind, as before)."""
    from phi.storage.agent.sqlite import SqlAgentStorage
    path = paths.data_dir() / "agent_sessions.sqlite"
    path.parent.mkdir(parents=True, exist_ok=True)
    return SqlAgentStorage(table_name=table_name, db_file=str(path))
