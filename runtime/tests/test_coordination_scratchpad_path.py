"""Packaged coordinator scratchpads must live in the writable user data dir."""

import importlib

from coordination import session as session_module


def test_coordinator_scratchpad_uses_memex_data_dir(monkeypatch, tmp_path):
    data_root = tmp_path / "harness-data"
    with monkeypatch.context() as scoped_env:
        scoped_env.setenv("MEMEX_DATA_DIR", str(data_root))
        importlib.reload(session_module)

        coordinator = session_module.CoordinatorSession(
            "session-test", coordination_id="coordination-test"
        )
        coordinator.write_to_scratchpad("probe.md", "scratchpad is writable")

        assert coordinator.scratchpad_dir == data_root / "scratchpad" / "session-test" / "coordination-test"
        assert (coordinator.scratchpad_dir / "probe.md").read_text(encoding="utf-8") == "scratchpad is writable"

    # Restore the module-level path after the scoped environment change so
    # other tests see the environment they started with.
    importlib.reload(session_module)
