"""Proof candidates at the end of a run (plan F2) and the judge policy (plan F3).

A verifier PASS (or a Gauntlet critic PASS, which arrives through the same final verification text) is a
*candidate*, not acceptance (settled decision S3). ``emit_candidate`` records it as a proof, and the run
ends ``awaiting_judgment`` until someone accepts or rejects it. Nothing here turns a PASS into "accepted":
the only way to acceptance is a judgment (``work_items.proofs.judge``), by the user or, when the policy
says so, by the judge agent, which can never be the proof's author.
"""
from __future__ import annotations

import logging
import os

logger = logging.getLogger("agents.coordination.judgment")

AWAITING = "awaiting_judgment"
POLICIES = ("user", "judge_agent")
JUDGE_AGENT_ID = "core:judge"


def judge_policy(run_mode: str | None = None) -> str:
    """Who judges candidates: the TeamSpec ``judge`` for the run's mode (default "user").

    MEMEX_JUDGE_POLICY overrides. There is no auto-accept: "judge_agent" still produces a judgment
    that a separate agent made, and falls back to the user when it can't decide.
    """
    value = (os.getenv("MEMEX_JUDGE_POLICY") or "").strip().lower()
    if value in POLICIES:
        return value
    try:
        from specs.runtime import get_registry, team_for_mode
        ref = team_for_mode(run_mode or "")
        reg = get_registry()
        if ref and reg is not None and ref in reg.team_refs():
            return reg.team(ref).team.judge
    except Exception as exc:
        logger.info("[Judgment] team judge policy unavailable: %s", exc)
    return "user"


_TOOL_ID = __import__("re").compile(r"\b(call[_-][\w-]+|toolu_[\w]+|read-\d+|[a-z_]+-\d+)\b")


def evidence_ids(verify_text: str | None, limit: int = 20) -> list[str]:
    """Tool-call ids the verifier cited, for evidence links and the judge's evidence options."""
    seen: list[str] = []
    for m in _TOOL_ID.finditer(verify_text or ""):
        if m.group(1) not in seen:
            seen.append(m.group(1))
    return seen[:limit]


def record_judgment(owner_id: str, proof_id: str, verdict: str, *, judged_by: str, judge_id: str,
                    evidence: str | None = None) -> dict:
    """Judge a proof and move its run out of awaiting_judgment. Returns {judgment_id, run_status}.

    accept -> the run is completed. reject -> the run ends failed with the rejection as its error, so
    the board never shows rejected work as done. Raises WorkItemError for an invalid judgment.
    """
    import time
    from work_items import proofs
    import swarm_run_store
    jid = proofs.judge(proof_id, owner_id, verdict=verdict, judged_by=judged_by, judge_id=judge_id, evidence=evidence)
    proof = proofs.get_proof(proof_id, owner_id) or {}
    run_id = proof.get("coordination_id")
    status = "completed" if verdict == "accept" else "failed"
    if run_id:
        run = swarm_run_store.get_run(run_id, owner_id) or {}
        if run.get("status") == AWAITING:
            who = "you" if judged_by == "user" else "the judge agent"
            # finish_run rewrites every column, so carry the run's own counts and summary through.
            swarm_run_store.finish_run(run_id, status=status, ended_at=int(time.time()),
                                       workers_total=int(run.get("workers_total") or 0),
                                       workers_completed=int(run.get("workers_completed") or 0),
                                       workers_failed=int(run.get("workers_failed") or 0),
                                       summary=run.get("summary"), preview_url=run.get("preview_url"),
                                       error=None if verdict == "accept" else f"Rejected by {who}" + (f": {evidence}" if evidence else ""))
        try:
            from work_items import projection
            projection.on_transition(run_id, owner_id)  # PROOF.md shows the judgment
        except Exception:
            pass
    return {"judgment_id": jid, "run_status": status, "run_id": run_id}


def judge_with_agent(owner_id: str, proof_id: str, goal: str, verify_text: str) -> str:
    """Policy judge_agent: ask the decision model. Returns "accept", "reject" or "needs_user" (user decides)."""
    from dev_harness import decision_judge
    cfg = decision_judge.configured()
    if not cfg:
        logger.info("[Judgment] judge agent not configured (MEMEX_JUDGE_URL/MODEL); the user decides")
        return "needs_user"
    ids = evidence_ids(verify_text)
    try:
        decision, p, cited = decision_judge.judge_acceptance(cfg[0], cfg[1], goal, verify_text or "", ids)
    except Exception as exc:
        logger.warning("[Judgment] judge agent failed, the user decides: %s", exc)
        return "needs_user"
    if decision == "needs_user":
        return decision
    record_judgment(owner_id, proof_id, decision, judged_by="judge_agent", judge_id=JUDGE_AGENT_ID,
                    evidence=f"p={p:.2f}" + (f"; cited {', '.join(cited)}" if cited else ""))
    return decision


def emit_candidate(owner_id: str, coordination_id: str, verify_text: str | None, *, gauntlet: bool = False,
                   evidence_path: str | None = None) -> str | None:
    """Record a candidate proof when the final verdict is PASS. Returns the proof id, or None."""
    from coordination.veto import verifier_verdict
    if verifier_verdict(verify_text) != "PASS":
        return None
    try:
        from work_items import proofs
        proofs.init_table()
        return proofs.create_proof(str(owner_id or "anonymous"), artifact_type="review", verdict="pass",
                                   created_by="gauntlet_critic" if gauntlet else "verifier",
                                   coordination_id=coordination_id, evidence_path=evidence_path)
    except Exception as exc:
        logger.error("[Judgment] candidate proof for %s not recorded: %s", coordination_id, exc)
        return None


def final_status(outcome: str, proof_id: str | None) -> str:
    """A completed run with a candidate waits for its judgment; every other outcome is unchanged."""
    return AWAITING if outcome == "completed" and proof_id else outcome
