"""Synthesis helpers — merging research findings into implementation plans."""

import json
import os
import re as _re

import requests

from config import COORDINATOR_MODEL, CONTEXT_WINDOWS
from logger_setup import setup_logger
from utils.gpu_queue import (
    call_with_model_fallback,
    get_swarm_worker_host,
    request_lock,
    select_available_model,
)
from providers.streaming import stream_generate
from providers.coordination_client import coordinator_chat_client

logger = setup_logger("Lamport")


UNVERIFIED_CAP = 0.85


def cap_for_unverified(findings: str, confidence: float) -> tuple[float, list[str]]:
    """Workers' NOT CHECKED / UNCERTAINTY fields limit how sure the synthesis may be (B2).

    A synthesis built on findings whose authors said they did not verify something cannot
    report near-certainty; the gaps are surfaced as ambiguous points instead of vanishing.
    """
    import re
    gaps = []
    for label in ("NOT CHECKED", "UNCERTAINTY"):
        for m in re.finditer(rf"^[\s*\-]*\**{label}\**\s*:\s*\**\s*(.+)$", findings or "", re.I | re.M):
            value = m.group(1).strip()
            if value.lower().rstrip(".") not in ("none", "n/a", "-", ""):
                gaps.append(f"{label.title()}: {value[:200]}")
    if gaps:
        confidence = min(confidence, UNVERIFIED_CAP)
    return confidence, gaps


def _synthesize_findings(findings: str, original_task: str, model_name: str | None = None,
                         host_url: str | None = None) -> dict:
    """
    LLM synthesis step: read all research findings and produce an implementation plan.
    Returns dict: {"plan", "confidence", "ambiguity", "ambiguous_points",
                   "clarification_question", "suggested_answers"}
    """
    from config import COORDINATOR_MODEL as _COORD_MODEL, ROUTER_MODEL as _ROUTER_MODEL
    _preferred = model_name or os.getenv("COORDINATOR_MODEL", _COORD_MODEL)
    _fallback = os.getenv("ROUTER_MODEL", _ROUTER_MODEL)
    # Resolve once for context-window / log purposes. The inference call
    # below uses call_with_model_fallback to retry against the chain.
    synth_model, host = (_preferred, host_url.rstrip("/")) if host_url else select_available_model(_preferred, [_fallback, "qwen3:8b"])

    system_prompt = (
        "You are a technical lead synthesizing research findings into an implementation plan.\n"
        "Rules:\n"
        "- Read ALL findings carefully\n"
        "- Identify key insights, constraints, and dependencies\n"
        "- Produce a clear, actionable implementation plan\n"
        "- Note any conflicts or gaps in the research\n"
        "- Be specific about file paths, function names, and technical details\n\n"
        "IMPORTANT: At the very end of your response, on its own line, output a JSON block:\n"
        '{"confidence": 0.92, "ambiguity": 0.03, "ambiguous_points": ["brief point 1"], '
        '"clarification_question": "Single direct question to ask the user", '
        '"suggested_answers": ["Concrete option A", "Concrete option B", "Concrete option C"]}\n'
        "confidence: 0.0–1.0 — how confident you are this plan is complete and correct\n"
        "ambiguity:  0.0–1.0 — how much unclear information remains (0 = none, 1 = all unclear)\n"
        "ambiguous_points: list of short strings naming WHAT is unclear (empty list if nothing is ambiguous)\n"
        "clarification_question: a single, direct question to ask the user when ambiguity > 0.05 — "
        "phrase it as a genuine question, NOT a statement of need (e.g. 'Which visual style do you prefer?' NOT 'Art style details needed')\n"
        "suggested_answers: 3–4 short concrete answer options the user could click to resolve the question — "
        "these should be specific, actionable choices (e.g. 'Dark neon cyberpunk with glowing UI', "
        "'Gritty industrial dystopia palette') — leave empty list [] if nothing is ambiguous"
    )

    try:
        MAX_FINDINGS_CHARS = 24000
        if len(findings) > MAX_FINDINGS_CHARS:
            findings = findings[:MAX_FINDINGS_CHARS] + "\n\n[...truncated for context window...]"

        prompt = (
            f"Original Task: {original_task}\n\n"
            f"Research Findings:\n{findings}\n\n"
            "Synthesize these findings into a concrete implementation plan."
        )

        def _call(model_name: str, host_url: str):
            # Activity-gated, not wall-clock. This call asks for 8 192 tokens under a 300 s
            # total ceiling — arithmetic that could never hold for a real synthesis, which
            # is why Phase 3 kept reporting `timed out` even after the workers succeeded.
            return stream_generate(
                f"{host_url}/api/generate",
                {
                    "model": model_name,
                    "prompt": prompt,
                    "system": system_prompt,
                    "options": {
                        "temperature": 0.4,
                        "num_predict": 8192,
                        "num_ctx": CONTEXT_WINDOWS.get(model_name, CONTEXT_WINDOWS["default"]),
                    },
                },
                first_budget=float(os.getenv("MEMEX_MODEL_FIRST_BUDGET_SECS", 900)),
                idle_budget=float(os.getenv("MEMEX_MODEL_IDLE_BUDGET_SECS", 120)),
            )

        # A desktop lane assignment is strict; falling back would violate the saved role route.
        resp = _call(_preferred, host) if host_url else call_with_model_fallback(_preferred, [_fallback, "qwen3:8b"], _call)
        try:
            synth_model = resp.json().get("model", synth_model)
        except Exception:
            pass
        logger.info(f"[Coordinator] Synthesis HTTP {resp.status_code}, response_len={len(resp.text)}")

        if resp.status_code == 200:
            resp_json = resp.json()
            raw_text = resp_json.get("response", "")
            thinking_text = resp_json.get("thinking", "") or ""
            if not raw_text:
                logger.warning(f"[Coordinator] Synthesis empty response. done_reason={resp_json.get('done_reason')} eval_count={resp_json.get('eval_count')} thinking_len={len(thinking_text)}")
            clean_text = _re.sub(r"```(?:json)?", "", raw_text, flags=_re.IGNORECASE).replace("```", "")
            confidence = 0.80
            ambiguity = 0.15
            ambiguous_points = []
            plan_text = raw_text
            scores = None
            last_brace = clean_text.rfind("{")
            if last_brace != -1:
                try:
                    decoder = json.JSONDecoder()
                    candidate = clean_text[last_brace:].strip()
                    parsed, end_pos = decoder.raw_decode(candidate)
                    if "confidence" in parsed:
                        scores = parsed
                        json_start = raw_text.rfind("{")
                        json_end = json_start + end_pos
                        text_before = raw_text[:json_start].rstrip()
                        text_after = raw_text[json_end:].strip()
                        plan_text = text_before if text_before else text_after
                except (json.JSONDecodeError, ValueError):
                    pass
            if scores is None:
                lines = raw_text.strip().splitlines()
                for line in reversed(lines):
                    stripped = line.strip()
                    if stripped.startswith("{") and "confidence" in stripped:
                        try:
                            scores = json.loads(stripped)
                            text_before = raw_text[: raw_text.rfind(stripped)].rstrip()
                            text_after = raw_text[raw_text.rfind(stripped) + len(stripped):].strip()
                            plan_text = text_before if text_before else text_after
                        except (json.JSONDecodeError, ValueError):
                            pass
                        break
            clarification_question = ""
            suggested_answers: list = []
            if scores:
                confidence = float(scores.get("confidence", 0.80))
                ambiguity = float(scores.get("ambiguity", 0.15))
                ambiguous_points = scores.get("ambiguous_points", [])
                if not isinstance(ambiguous_points, list):
                    ambiguous_points = []
                clarification_question = scores.get("clarification_question", "") or ""
                suggested_answers = scores.get("suggested_answers", []) or []
                if not isinstance(suggested_answers, list):
                    suggested_answers = []
                logger.info(
                    f"[Coordinator] Synthesis JSON parsed: confidence={confidence:.0%} "
                    f"ambiguity={ambiguity:.0%} points={ambiguous_points} "
                    f"question={clarification_question!r} suggestions={suggested_answers}"
                )
            else:
                logger.warning(f"[Coordinator] Could not parse synthesis JSON block from response tail: {raw_text[-200:]!r}")
            if not plan_text:
                if thinking_text:
                    plan_text = thinking_text
                    logger.info(
                        f"[Coordinator] Using 'thinking' field as synthesis plan "
                        f"({len(thinking_text)} chars, model put plan in <think> block)"
                    )
                else:
                    plan_text = "Synthesis failed — no response from model."
                    confidence = 0.0
                    ambiguity = 1.0
                    logger.warning(
                        "[Coordinator] Synthesis plan_text empty after JSON extraction — "
                        f"forcing confidence=0.0 to trigger retry. raw_text len={len(raw_text)}, "
                        f"scores={scores}"
                    )
            confidence, gaps = cap_for_unverified(findings, confidence)
            if gaps:
                ambiguous_points = list(ambiguous_points) + gaps
            return {
                "plan": plan_text,
                "confidence": confidence,
                "ambiguity": ambiguity,
                "ambiguous_points": ambiguous_points,
                "clarification_question": clarification_question,
                "suggested_answers": suggested_answers,
            }
    except Exception as e:
        logger.error(f"[Coordinator] Synthesis failed: {e}")

    return {
        "plan": f"Synthesis failed. Raw findings:\n{findings}",
        "confidence": 0.50,
        "ambiguity": 0.50,
        "ambiguous_points": [],
        "clarification_question": "",
        "suggested_answers": [],
    }


def _generate_followups(synthesis: str, impl_tasks: list) -> str:
    """Build a short 'What next?' section appended to the final synthesis."""
    code_roles = {"coder", "devops", "architect"}
    has_code = any(t.get("role", "") in code_roles for t in impl_tasks)

    suggestions = []
    if has_code:
        suggestions.append("**🛠 Build it** — Ask me to implement a specific step from the plan above")
        suggestions.append("**🚀 DevOps** — Deploy and test this in the dev environment")
    else:
        suggestions.append("**📝 Draft it** — Have me write up a detailed spec or document for this plan")
    suggestions.append("**🔍 Dig deeper** — Ask me to expand on any specific section")
    suggestions.append("**🔄 Alternative** — Explore a completely different approach")

    lines = ["\n---", "**💡 What would you like to do next?**"]
    for s in suggestions[:3]:
        lines.append(f"- {s}")
    return "\n".join(lines)


# The coordinator is the face of a Collective run: it opens with the plan and it
# closes. This is the first place in the coordination path that says who the
# coordinator is — until now the only "summary" it produced was an f-string of
# counters followed by the pre-implementation plan text.
COORDINATOR_VOICE = (
    "You are Memex, coordinating a team of Pioneer agents on a task the user asked for. "
    "You are the user's single point of contact: the workers do the work, you decide, you "
    "report, and you own the outcome — including the parts that failed.\n"
    "Speak in the first person, in plain conversational language, to the person who asked. "
    "Say what you made and where it is, what went wrong and what you did about it, and what "
    "you still need from them.\n"
    "Do not restate the plan you were handed. Do not turn the workers into a table. Never "
    "invent a result that is not in the evidence below."
)


def write_coordinator_closing(*, user_input: str, worker_lines: str, verification: str,
                              project_root: str | None,
                              model_name: str | None = None,
                              host_url: str | None = None,
                              execution_evidence: str = "",
                              on_token=None) -> str:
    """Ask the coordinator's own model to close the run in its own voice.

    `on_token` receives each piece as it is generated, so the closing can stream.

    Returns "" when no model answers, so the caller can fall back to the plain
    counters rather than to prose written by hand here.
    """
    _model = model_name or COORDINATOR_MODEL
    prompt = (
        f"THE REQUEST: {user_input}\n\n"
        f"WHAT EACH WORKER DID:\n{worker_lines}\n\n"
        f"INDEPENDENT VERIFICATION:\n{(verification or '(none run)')[-12000:]}\n\n"
        f"PROJECT ROOT: {project_root or '(not declared)'}\n\n"
        f"RECORDED EXECUTION EVIDENCE:\n{execution_evidence or '(unavailable)'}\n\n"
        "Runtime role/provider metadata and tool results above are authoritative. "
        "Identify the independent verifier by its verifier role, not by a builder's label. "
        "Do not claim cleaned-up files still exist. Honor the requested output format. "
        "Write the closing message for this run. Four to eight short paragraphs, in your own "
        "voice: what you made, where it lives, what failed and how you handled it, and two or "
        "three concrete things the user can ask for next. If verification found the work "
        "incomplete, lead with that — do not bury it under the plan."
    )
    try:
        host = host_url.rstrip("/") if host_url else get_swarm_worker_host(_model)
        client = coordinator_chat_client(_model, host, timeout=_client_timeout())
        content = _stream_chat(
            client,
            model=_model,
            messages=[
                {"role": "system", "content": COORDINATOR_VOICE},
                {"role": "user", "content": prompt},
            ],
            options={"temperature": 0.4, "num_ctx": CONTEXT_WINDOWS.get(_model, CONTEXT_WINDOWS["default"])},
            on_token=on_token,
        )
    except Exception as e:
        logger.warning(f"[synthesizer] coordinator closing failed on {_model}: {e}")
        return ""
    return (content or "").strip()


def _stream_chat(client, *, model, messages, options, format=None, on_token=None):
    """One ollama Client chat call, activity-gated instead of wall-clock limited.

    Returns the accumulated message text.

    Streaming is what makes two budgets possible. Non-streaming sends no bytes until the
    generation is whole, so a read timeout can only measure duration — and duration here
    is legitimately long: the matrix call asks for `num_predict: 8192`, which at this box's
    token rate can never complete inside the 300 s ceiling this file used. That is why
    `_synthesize_perspective_matrix failed: timed out` was recurring even when every worker
    had succeeded: the ceiling was smaller than the request, always, for any real answer.

    Budgets come from the same env vars as the worker provider, so one setting moves the
    whole Collective path: MEMEX_MODEL_FIRST_BUDGET_SECS (silence before the first token,
    covers model load) and MEMEX_MODEL_IDLE_BUDGET_SECS (silence after activity begins).
    """
    from providers.streaming import (
        DEFAULT_FIRST_BUDGET, DEFAULT_IDLE_BUDGET, StreamWatchdog,
    )
    first_budget = float(os.getenv("MEMEX_MODEL_FIRST_BUDGET_SECS", DEFAULT_FIRST_BUDGET))
    idle_budget = float(os.getenv("MEMEX_MODEL_IDLE_BUDGET_SECS", DEFAULT_IDLE_BUDGET))
    kwargs = {"model": model, "messages": messages, "options": options, "stream": True}
    if format is not None:
        kwargs["format"] = format
        # Structured synthesis must reserve its output budget for the JSON.
        # Gemma can otherwise exhaust num_predict in hidden thinking alone.
        kwargs["think"] = False
    parts = []
    for obj in StreamWatchdog(
        client.chat(**kwargs), first_budget=first_budget, idle_budget=idle_budget,
    ):
        # `Client.chat(stream=True)` yields ChatResponse MODELS, not dicts — proven live
        # 2026-10-06. Reading `obj["message"]["content"]` finds nothing and returns an
        # empty string rather than raising, which is how a working generation turns into
        # `json.loads('')` at the caller. Attribute access first, mapping second.
        msg = getattr(obj, "message", None)
        if msg is None and isinstance(obj, dict):
            msg = obj.get("message")
        piece = getattr(msg, "content", None)
        if piece is None and isinstance(msg, dict):
            piece = msg.get("content")
        if piece:
            parts.append(piece)
            if on_token is not None:
                on_token(piece)
    return "".join(parts)


def _client_timeout():
    """The httpx read budget on a Client: the first-token budget, never the idle one.

    The watchdog owns idle detection; leaving this at 300 would just reinstate the wall
    clock under the streaming code.
    """
    from providers.streaming import DEFAULT_FIRST_BUDGET
    return float(os.getenv("MEMEX_MODEL_FIRST_BUDGET_SECS", DEFAULT_FIRST_BUDGET))


def _synthesize_perspective_matrix(findings_by_perspective: dict[str, str], original_task: str,
                                   model_name: str | None = None,
                                   host_url: str | None = None) -> dict:
    """
    Merge per-perspective findings into a Perspective Matrix with convergent and divergent highlights.

    Returns::
        {
          "matrix_md": str,
          "convergent_points": list[str],
          "divergent_points": list[str],
          "controversy_level": "low"|"medium"|"high",
          "synthesis_narrative": str,
        }
    """
    _model = model_name or COORDINATOR_MODEL
    _host = host_url.rstrip("/") if host_url else get_swarm_worker_host(_model)
    # The Client read budget is the first-token budget, not a duration ceiling — see
    # _stream_chat. 300 here used to cap a request that asks for 8192 tokens.
    client = coordinator_chat_client(_model, _host, timeout=_client_timeout())

    schema = {
        "type": "object",
        "required": ["convergent_points", "divergent_points", "controversy_level", "synthesis_narrative"],
        "properties": {
            "convergent_points":   {"type": "array", "items": {"type": "string"}},
            "divergent_points":    {"type": "array", "items": {"type": "string"}},
            "controversy_level":   {"type": "string", "enum": ["low", "medium", "high"]},
            "synthesis_narrative": {"type": "string"},
        },
    }

    findings_text = "\n\n".join(
        f"=== {label} ===\n{text}" for label, text in findings_by_perspective.items()
    )

    prompt = (
        f"You are a research synthesis coordinator. Below are findings about the following "
        f"topic gathered from multiple distinct expert perspectives:\n\n"
        f"TOPIC: {original_task}\n\n"
        f"FINDINGS BY PERSPECTIVE:\n{findings_text}\n\n"
        f"Your tasks:\n"
        f"1. Identify CONVERGENT POINTS — facts, conclusions, or recommendations where ALL or "
        f"MOST perspectives agree. These are the most reliable takeaways.\n"
        f"2. Identify DIVERGENT POINTS — areas where perspectives CONFLICT, reach opposite "
        f"conclusions, or where the topic is genuinely controversial or contested. Be specific "
        f"about WHICH perspectives disagree and WHY.\n"
        f"3. Rate the overall CONTROVERSY LEVEL: 'low' (broad consensus), 'medium' (some tensions), "
        f"'high' (strong disagreements or value conflicts).\n"
        f"4. Write a synthesis_narrative (3-5 paragraphs) that integrates all perspectives, "
        f"names the tensions explicitly, and gives the user a balanced view.\n\n"
        f"Return valid JSON only."
    )

    result = {
        "convergent_points": [],
        "divergent_points": [],
        "controversy_level": "medium",
        "synthesis_narrative": "",
    }

    try:
        MAX_FINDING_CHARS = 6000
        truncated_findings = {}
        for label, text in findings_by_perspective.items():
            # Coerce non-string values defensively (primary fix is in executor._run_worker)
            if not isinstance(text, str):
                text = json.dumps(text, ensure_ascii=False) if isinstance(text, (dict, list)) else str(text)
            truncated_findings[label] = (
                text[:MAX_FINDING_CHARS] + "\n[... truncated for synthesis ...]"
                if len(text) > MAX_FINDING_CHARS
                else text
            )
        findings_text_trunc = "\n\n".join(
            f"=== {label} ===\n{text}" for label, text in truncated_findings.items()
        )
        trunc_prompt = prompt.replace(findings_text, findings_text_trunc)

        with request_lock(context="text"):
            raw = _stream_chat(
                client,
                model=_model,
                messages=[{"role": "user", "content": trunc_prompt}],
                options={"temperature": 0.3, "num_predict": 8192,
                         "num_ctx": CONTEXT_WINDOWS.get(_model, CONTEXT_WINDOWS["default"])},
                format=schema,
            )
        parsed = json.loads(raw)
        result.update(parsed)
        if not result.get("synthesis_narrative"):
            logger.warning("[Coordinator] _synthesize_perspective_matrix returned empty synthesis_narrative")
    except Exception as e:
        logger.warning(f"[Coordinator] _synthesize_perspective_matrix failed: {e}")

    table_rows = []
    for label, text in findings_by_perspective.items():
        # Guard: text must be a str; dicts/lists can slip in if a worker returns JSON content
        if not isinstance(text, str):
            text = json.dumps(text, ensure_ascii=False) if isinstance(text, (dict, list)) else str(text)
        snippet = text.replace("\n", " ").strip()[:200]
        if len(text) > 200:
            snippet += "…"
        table_rows.append(f"| {label} | {snippet} |")

    table_md = (
        f"| Perspective | Summary |\n"
        f"|-------------|----------|\n"
        + "\n".join(table_rows)
    )

    convergent_md = (
        "\n".join(f"- {p}" for p in result["convergent_points"])
        or "_No strong convergent points identified._"
    )
    divergent_md = (
        "\n".join(f"- {p}" for p in result["divergent_points"])
        or "_No strong divergent points identified._"
    )

    controversy_alert = ""
    if result["controversy_level"] == "high":
        controversy_alert = (
            f"> **Controversy Alert** — Perspectives significantly disagree on this topic. "
            f"Consider which lens is most relevant to your context before acting on any single viewpoint.\n\n"
        )

    matrix_md = (
        f"## Perspective Research Matrix\n\n"
        f"{table_md}\n\n"
        f"### Convergent Points _(broad agreement across perspectives)_\n\n"
        f"{convergent_md}\n\n"
        f"### Divergent Points _(conflicting views or contested territory)_\n\n"
        f"{controversy_alert}"
        f"{divergent_md}\n\n"
        f"**Controversy Level:** {result['controversy_level'].capitalize()}\n\n"
        f"### Synthesis\n\n"
        f"{result['synthesis_narrative']}\n"
    )

    result["matrix_md"] = matrix_md
    return result
