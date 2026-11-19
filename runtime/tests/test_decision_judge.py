import json
from dev_harness import decision_judge as judge

EVIDENCE = [
    {"call_id": "call_a", "tool": "read_file", "failed": False, "output": "header v2"},
    {"call_id": "call_b", "tool": "run_command", "failed": False, "output": "frontier constructor 3233"},
]


def test_progress_request_offers_only_real_ids_and_fixed_labels():
    body = judge.build_request("nimble", "Find the frontier", "Find the frontier", EVIDENCE)
    assert body["model"] == "nimble"
    assert set(body["questions"]["decision"]["criteria"]) == {"progress", "correct", "blocked"}
    assert set(body["questions"]["evidence"]["criteria"]) == {"call_a", "call_b"}
    assert "frontier constructor 3233" in body["state"]
    json.dumps(body)  # serialisable as sent


def test_progress_verdict_maps_probabilities():
    response = {"answers": {
        "decision": {"choice": "correct", "probabilities": {"progress": 0.2, "correct": 0.7, "blocked": 0.1}},
        "evidence": {"choice": "call_b", "probabilities": {"call_a": 0.1, "call_b": 0.9}},
    }}
    verdict = judge.verdict_from_response(response, EVIDENCE)
    assert verdict.decision == "correct"
    assert verdict.evidence_ids == ["call_b"]
    assert verdict.next_action  # a correction always carries a next step


def test_final_answer_uses_the_yes_probability():
    body = judge.build_request("tev1:4b", "obj", "obj", EVIDENCE, answer="The frontier is 3233.")
    assert body["questions"]["supported"]["type"] == "noul"
    ok = {"answers": {"supported": {"noul": 0.81}, "evidence": {"choice": "call_b"}}}
    bad = {"answers": {"supported": {"noul": 0.2}, "evidence": {"choice": "call_b"}}}
    assert judge.verdict_from_response(ok, EVIDENCE, answer="x").decision == "accept"
    assert judge.verdict_from_response(bad, EVIDENCE, answer="x").decision == "correct"


def test_unknown_option_is_rejected_so_the_router_falls_back():
    import pytest
    with pytest.raises(ValueError):
        judge.verdict_from_response({"answers": {"decision": {"choice": "maybe"}}}, EVIDENCE)


def _router(monkeypatch, mode, judge_review):
    from dev_harness import router as router_mod
    from dev_harness.process_verifier import ProcessVerdict
    import dev_harness.process_verifier as pv
    monkeypatch.setenv("MEMEX_JUDGE_URL", "http://127.0.0.1:9/v1/systemone")
    monkeypatch.setenv("MEMEX_JUDGE_MODEL", "nimble")
    monkeypatch.setenv("MEMEX_JUDGE_MODE", mode)
    monkeypatch.setattr(judge, "review", judge_review)
    monkeypatch.setattr(pv, "verify_process", lambda *a, **k: ProcessVerdict("progress", "llm", "", ["call_a"]))
    r = router_mod.ModelRouter.__new__(router_mod.ModelRouter)
    r._current_target = None; r.primary = object()
    return r


def test_active_judge_falls_back_to_llm_verifier_when_it_fails(monkeypatch):
    r = _router(monkeypatch, "active", lambda *a, **k: (_ for _ in ()).throw(ConnectionError("refused")))
    assert r.review_progress("obj", "obj", EVIDENCE).reason == "llm"


def test_active_judge_decides(monkeypatch):
    from dev_harness.process_verifier import ProcessVerdict
    r = _router(monkeypatch, "active", lambda *a, **k: ProcessVerdict("correct", "judge", "step", ["call_b"]))
    assert r.review_progress("obj", "obj", EVIDENCE).reason == "judge"


def test_shadow_judge_records_both_verdicts_without_deciding(monkeypatch, tmp_path):
    import json, time
    from dev_harness.process_verifier import ProcessVerdict
    monkeypatch.setenv("MEMEX_DATA_DIR", str(tmp_path))
    r = _router(monkeypatch, "shadow", lambda *a, **k: ProcessVerdict("correct", "judge", "step", ["call_b"]))
    assert r.review_progress("obj", "obj", EVIDENCE).reason == "llm"  # the LLM verifier still decides
    path = tmp_path / "judge-cases.jsonl"
    for _ in range(50):
        if path.exists():
            break
        time.sleep(0.02)
    record = json.loads(path.read_text(encoding="utf-8").splitlines()[0])
    assert record["logged_decision"] == "progress" and record["judge_decision"] == "correct"
    assert record["judge"] == "nimble" and record["evidence"] == EVIDENCE
