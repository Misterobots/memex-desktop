from pathlib import Path

import pytest
from fastapi import HTTPException

import main


def test_debate_request_requires_a_valid_parent_id():
    request = main.ChatRequest(
        messages=[main.ChatMessage(role="user", content="Debate it out")],
        debate_mode=True,
        swarm_mode=True,
        research_mode=True,
    )
    with pytest.raises(HTTPException) as error:
        main._validate_collective_debate_request(request)
    assert error.value.status_code == 422


def test_debate_request_forces_collective_routing_and_rejects_gauntlet():
    request = main.ChatRequest(
        messages=[main.ChatMessage(role="user", content="Debate it out")],
        debate_mode=True,
        parent_coordination_id="coord-12345678",
    )
    main._validate_collective_debate_request(request)
    assert request.swarm_mode is True
    assert request.research_mode is True

    mixed = main.ChatRequest(
        messages=[main.ChatMessage(role="user", content="Debate it out")],
        debate_mode=True,
        parent_coordination_id="coord-12345678",
        gauntlet_mode=True,
    )
    with pytest.raises(HTTPException) as error:
        main._validate_collective_debate_request(mixed)
    assert error.value.status_code == 422


def test_stream_and_router_forward_explicit_debate_contract():
    root = Path(main.__file__).parent
    main_source = Path(main.__file__).read_text(encoding="utf-8")
    church_source = (root / "church.py").read_text(encoding="utf-8")
    handler_source = (root / "handlers" / "coordinate.py").read_text(encoding="utf-8")

    assert "debate_mode=request.debate_mode" in main_source
    assert "parent_coordination_id=request.parent_coordination_id" in main_source
    assert "debate_focus=request.debate_focus" in main_source
    assert "bool(debate_mode and parent_coordination_id)" in church_source
    assert "clear_context(session_id=session_id, owner_id=owner_id)" in church_source
    assert "parent_coordination_id=parent_coordination_id" in handler_source
    assert "debate_mode=debate_mode" in handler_source
