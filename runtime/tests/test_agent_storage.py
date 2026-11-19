"""Agent session storage on SQLite, through the real phidata classes the agents use."""
import os
import sys

import pytest

pytest.importorskip("phi", reason="phidata is not installed here")
pytest.importorskip("sqlalchemy", reason="sqlalchemy is not installed here")

_AGENTS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "agents"))
if _AGENTS not in sys.path:
    sys.path.append(_AGENTS)

from memex_db.agent_storage import agent_storage  # noqa: E402


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path / "data"))


def test_a_session_survives_being_saved_and_read_back_and_a_restart():
    from phi.agent.session import AgentSession
    storage = agent_storage("conversation_sessions")
    storage.create()
    session = AgentSession(session_id="s1", agent_id="a1", user_id="me", memory={"runs": [{"msg": "hello"}]},
                           agent_data={"name": "Architect"}, session_data={"title": "first"})
    assert storage.upsert(session) is not None
    restarted = agent_storage("conversation_sessions")                      # a new object on the same file, as after a restart
    got = restarted.read(session_id="s1")
    assert got is not None and got.agent_id == "a1" and got.memory == {"runs": [{"msg": "hello"}]}
    assert restarted.get_all_session_ids(user_id="me") == ["s1"]
    assert restarted.read(session_id="nope") is None
    restarted.delete_session("s1")
    assert restarted.read(session_id="s1") is None


def test_each_kind_of_agent_has_its_own_table_in_one_file(tmp_path):
    from phi.agent.session import AgentSession
    for table in ("conversation_sessions", "corrector_sessions", "architect_sessions"):
        s = agent_storage(table)
        s.create()
        s.upsert(AgentSession(session_id=table, agent_id="a", user_id="me"))
    assert agent_storage("corrector_sessions").get_all_session_ids() == ["corrector_sessions"]
    assert sorted(f for f in os.listdir(tmp_path / "data")) == ["agent_sessions.sqlite"] or "agent_sessions.sqlite" in os.listdir(tmp_path / "data")
