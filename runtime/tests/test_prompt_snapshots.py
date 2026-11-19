"""Golden snapshots of composed agent prompts (agent-platform plan, B1–B4).

A prompt change must show up as a diff in tests/golden/prompts/. To accept an
intended change, run:  UPDATE_GOLDEN=1 pytest tests/test_prompt_snapshots.py
"""
import os
from pathlib import Path

import pytest

from coordination.devharness_worker import _ROLE_SYSTEM, compose_worker_system
from prompts.role_contracts import CONTRACTS, RoleContract

GOLDEN = Path(__file__).parent / "golden" / "prompts"
PIONEER = {"full_name": "Ada Lovelace", "motto": "imagination is a discovering faculty", "name": "Ada"}


def _check(name: str, text: str) -> None:
    path = GOLDEN / f"{name}.txt"
    if os.environ.get("UPDATE_GOLDEN") == "1" or not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
        if os.environ.get("UPDATE_GOLDEN") != "1":
            pytest.fail(f"golden {path.name} was missing and has been written; review and re-run")
    assert text == path.read_text(encoding="utf-8"), f"prompt changed: {path.name} (UPDATE_GOLDEN=1 to accept)"


@pytest.mark.parametrize("role", sorted(_ROLE_SYSTEM))
def test_worker_prompt_snapshot(role):
    _check(f"worker_{role}", compose_worker_system(role, _ROLE_SYSTEM[role], PIONEER))


@pytest.mark.parametrize("role", sorted(CONTRACTS))
def test_contract_has_all_fields(role):
    c: RoleContract = CONTRACTS[role]
    assert c.owns and c.done_means and c.returns and c.never


def test_every_worker_role_has_a_contract():
    assert set(_ROLE_SYSTEM) <= set(CONTRACTS)


def test_contract_comes_first_and_persona_is_last_and_style_only():
    text = compose_worker_system("coder", _ROLE_SYSTEM["coder"], PIONEER)
    assert text.startswith("## Your working contract")
    assert text.rstrip().endswith("never what your contract requires.")
    assert text.index("## Style") > text.index("Only the coordinator can")


def test_no_persona_means_no_style_section():
    assert "## Style" not in compose_worker_system("coder", _ROLE_SYSTEM["coder"], None)


def test_verifier_may_report_no_defects():
    assert "no defects found is a valid result" in compose_worker_system("verifier", _ROLE_SYSTEM["verifier"], None)


def test_main_agent_prompt_snapshot():
    from prompts.hivecode import HIVECODE_SYSTEM_PROMPT
    _check("main_hivecode", HIVECODE_SYSTEM_PROMPT)


def test_main_agent_must_name_what_it_did_not_verify():
    from prompts.hivecode import HIVECODE_SYSTEM_PROMPT
    assert "name anything you did not verify" in HIVECODE_SYSTEM_PROMPT


def test_main_prompt_ask_vs_act_procedure():
    from prompts.hivecode import HIVECODE_SYSTEM_PROMPT as P
    assert "genuinely ambiguous" not in P
    assert "Inspect the relevant code" in P
    assert "only the one decision whose answer changes what you do" in P
    assert "just answer it" in P


def test_main_prompt_tool_hygiene():
    from prompts.hivecode import HIVECODE_SYSTEM_PROMPT as P
    assert "never with shell redirection" in P
    assert "One command per run_command call" in P
    assert "No heredocs" in P


def test_tool_description_snapshot():
    from agents.dev_harness.tool_defs import DEV_TOOL_DEFINITIONS
    wanted = ("write_file", "run_command", "edit_file")
    text = "\n\n".join(
        f"{t['function']['name']}: {t['function']['description']}"
        for t in DEV_TOOL_DEFINITIONS if t["function"]["name"] in wanted
    ) + "\n"
    _check("tool_descriptions_hygiene", text)
    assert "heredocs" in text and "ONE command per call" in text
