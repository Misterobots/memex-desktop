"""What the coordinator says to the user while a run is in progress.

A coordinated run used to talk only in telemetry: phase banners, worker spawns and a
single closing dump. These helpers turn the moments that matter into short plain
sentences, emitted as `narration` events that the chat shows as the assistant speaking.
Everything else stays telemetry and lands in the collapsed work trace.

Templates, not a model call: narration must cost nothing and must never stall a run.
The facts come from the plan and from worker results the run already has.
"""
from __future__ import annotations

import queue
import re
import threading
from typing import Callable, Iterator

_MD_NOISE = re.compile(r"^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)")
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")


def narration_event(text: str) -> dict:
    return {"type": "narration", "content": text.strip()}


def plan_event(summary: str, research_tasks: list, impl_tasks: list) -> dict:
    """The plan as data, so the chat can show it as a checklist instead of answer text."""
    def rows(tasks: list, phase: str) -> list[dict]:
        return [{"phase": phase, "role": t.get("role", ""), "task": t.get("task", "")} for t in tasks]
    return {
        "type": "swarm_plan",
        "content": summary,
        "summary": summary,
        "tasks": rows(research_tasks, "research") + rows(impl_tasks, "implementation"),
    }


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def gist(output: str, limit: int = 220) -> str:
    """The first real sentence of a worker's output, without markdown furniture."""
    for line in (output or "").splitlines():
        line = _MD_NOISE.sub("", line).replace("**", "").replace("__", "").strip()
        if len(line) < 12 or line.startswith(("```", "|", "---")):
            continue
        sentence = _SENTENCE_END.split(line, maxsplit=1)[0].strip()
        if len(sentence) > limit:
            sentence = sentence[: limit - 1].rsplit(" ", 1)[0] + "…"
        return sentence
    return ""


def _norm(text: str) -> str:
    return re.sub(r"\W+", " ", (text or "").lower()).strip()


def opening(summary: str, research_tasks: list, impl_tasks: list, user_input: str = "") -> str:
    parts = []
    # A summary that only repeats the request back says nothing.
    if summary and not (user_input and _norm(summary) in _norm(user_input)):
        parts.append(summary.rstrip(".") + ".")
    if research_tasks and impl_tasks:
        parts.append(
            f"I'll start with {_plural(len(research_tasks), 'research task')}, "
            f"then {_plural(len(impl_tasks), 'build step')}. I'll check in as each piece lands."
        )
    elif len(research_tasks) == 1:
        parts.append("I'm starting with one research task and I'll tell you what it finds.")
    elif research_tasks:
        parts.append(
            f"I've split this into {_plural(len(research_tasks), 'research task')} running in parallel. "
            "I'll tell you what each one finds as it comes in."
        )
    elif impl_tasks:
        parts.append(f"I've broken the work into {_plural(len(impl_tasks), 'build step')}. I'll report as each one finishes.")
    return " ".join(parts)


def worker_finished(name: str, role: str, output: str, done: int, total: int) -> str:
    found = gist(output)
    head = f"**{name}** ({role}) is done" + (f": {found}" if found else ".")
    if not head.endswith((".", "!", "?", "…")):
        head += "."
    if total and done < total:
        return f"{head} {done} of {total} finished."
    return f"{head} That's all {total} in." if total > 1 else head


_ERROR_PREFIX = re.compile(r"^\s*ERROR:\s*(Worker\s*\([^)]*\)\s*)?", re.IGNORECASE)


def worker_failed(name: str, role: str, reason: str, done: int, total: int) -> str:
    cleaned = _ERROR_PREFIX.sub("", (reason or "").strip())
    first_line = cleaned.splitlines()[0][:160] if cleaned else ""
    why = gist(cleaned, 160) or first_line or "it produced no usable output"
    tail = f" {done} of {total} finished." if total else ""
    return f"**{name}** ({role}) didn't make it: {why.rstrip('.')}. I'll carry on without it.{tail}"


def after_synthesis(*, research_ok: int, research_total: int, confidence: float, building: bool) -> str:
    """What happens after research, said truthfully: nothing came back, some did, or all."""
    if research_total and research_ok == 0:
        return ("None of the research came back with anything, so I have nothing solid to work from. "
                "This usually means the model isn't answering; check the selected model or provider.")
    head = (f"{research_ok} of {research_total} research tasks came back. "
            if research_total and research_ok < research_total else "The research is in. ")
    if confidence < 0.5:
        head += "The findings are thin, so treat what follows with care. "
    return head + ("Starting the build now." if building else "I'm checking it before I write up the answer.")


def stream_in_thread(fn: Callable[..., str], **kwargs) -> Iterator[tuple[str, str | None]]:
    """Run `fn(on_token=..., **kwargs)` on a thread and yield its tokens as they arrive.

    Yields ("token", piece) while it runs, then exactly one ("result", text). A sync
    generator can't yield from inside a callback, so the tokens cross over a queue.
    """
    q: queue.Queue = queue.Queue()
    result: dict = {}

    def run():
        try:
            result["text"] = fn(on_token=lambda piece: q.put(piece), **kwargs)
        except Exception as exc:  # the caller decides how to fall back
            result["error"] = exc
        finally:
            q.put(None)

    threading.Thread(target=run, daemon=True).start()
    while True:
        piece = q.get()
        if piece is None:
            break
        yield "token", piece
    if "error" in result:
        raise result["error"]
    yield "result", result.get("text", "")
