"""Every status the Code loop writes must be one the checkpoint store accepts."""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agents"))

from dev_harness import checkpoints


def test_loop_statuses_are_all_accepted():
    src = open(os.path.join(os.path.dirname(__file__), "..", "agents", "dev_harness", "loop.py"), encoding="utf-8").read()
    written = set(re.findall(r'checkpoint\(\s*"([a-z_]+)"', src))
    status_line = next(line for line in src.splitlines() if "checkpoint_status =" in line)
    written |= set(re.findall(r'"([a-z_]+)"', status_line))
    assert "needs_input" in written
    assert written <= checkpoints._STATUSES, written - checkpoints._STATUSES
