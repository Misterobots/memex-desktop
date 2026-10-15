"""Distillation: turn a conversation into the few durable memories worth keeping.

Ported from the MemPalace service (embeddings.extract_memories and the pending-extraction queue), with the same
prompt and the same tolerance for messy model output, but no network dependency of its own: the model call is a
function you hand in (``llm(prompt) -> text``), so the app's routing decides which model answers and tests run
without one. ``ollama_llm`` is the default for a plain local Ollama.

  extract(conversation)            ask the model, parse the answer, return validated items
  distill(conversation, ...)       extract, then store each item as a memory (and log the attempt)
  queue(...)                       store the conversation for later, with no model call (instant)
  process_pending(limit)           drain the queue through the model; a conversation that fails stays queued
  search_pending(owner, query)     keyword fallback over conversations not yet distilled
"""
from __future__ import annotations

import json
import logging
import os
import re
import urllib.request
from typing import Callable, Optional

from .memories import MemoryService

logger = logging.getLogger("memex.memory.distill")

LLM = Callable[[str], str]
MEMORY_TYPES = {"semantic", "episodic", "procedural"}
ATTEMPT_CHARS = (4000, 2000)           # a long conversation is tried whole-ish, then shorter if the model chokes

EXTRACTION_PROMPT = """\
Analyze the following conversation and extract key facts, preferences, \
learnings, or rules that should be remembered for future interactions.

Return ONLY a JSON array. Each element must have:
- "content": the fact or learning (one clear sentence)
- "type": one of "semantic" (factual knowledge), "episodic" (event/experience), "procedural" (rule/how-to)
- "domain": category such as "visual", "coding", "general", "architecture", "preferences"

Rules:
- Only extract genuinely useful, durable information.
- Skip trivial, temporary, or context-specific details.
- If the conversation includes a "[Tool activity this exchange: ...]" block, that is a
  technical trace of device/tool calls that were attempted and their results — look for
  a call that failed one way but then succeeded with different arguments (or failed
  repeatedly the same way). Extract the WORKING pattern, or the specific combination to
  avoid, as a "procedural" memory (e.g. "For HassTurnOff area-wide commands, use area
  and domain only — combining domain with device_class causes InvalidSlotInfo"). This is
  exactly the kind of durable, reusable lesson worth keeping, even though it comes from
  a technical trace rather than something the user said directly.
- If nothing is worth remembering, return an empty array [].
- Do NOT include any text outside the JSON array.

Conversation:
{conversation}

JSON array:"""

_STOPWORDS = {"what", "was", "were", "the", "and", "that", "this", "with", "have", "from", "your", "about", "again",
              "does", "did", "for", "are", "you", "tell", "know", "there", "when", "where", "which"}


class ExtractionFailed(RuntimeError):
    """The model could not be reached or never answered. Different from "answered, nothing worth keeping"."""


def ollama_llm(host: Optional[str] = None, model: Optional[str] = None, timeout: float = 120.0, num_predict: int = 1024) -> LLM:
    """A plain local Ollama as the distillation model. Host and model come from the arguments or the environment."""
    base = (host or os.environ.get("MEMEX_EXTRACT_HOST") or os.environ.get("OLLAMA_HOST") or "http://127.0.0.1:11434").rstrip("/")
    name = model or os.environ.get("MEMEX_EXTRACT_MODEL") or "llama3.2:3b"

    def call(prompt: str) -> str:
        body = json.dumps({"model": name, "prompt": prompt, "stream": False, "options": {"temperature": 0.1, "num_predict": num_predict}}).encode()
        req = urllib.request.Request(f"{base}/api/generate", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:      # noqa: S310 - the host is the user's own configured model server
            return json.loads(resp.read().decode()).get("response", "")

    return call


def parse_llm_json(raw: str):
    """Best-effort JSON array out of messy model output (fences, prose, trailing commas, a cut-off tail)."""
    raw = (raw or "").strip()
    if "```" in raw:
        for part in raw.split("```")[1::2]:
            part = part.strip()
            if part.startswith("json"):
                part = part[4:].strip()
            if part.startswith("["):
                try:
                    return json.loads(part)
                except json.JSONDecodeError:
                    pass
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        pass
    start = raw.find("[")
    if start == -1:
        return None
    depth, end = 0, start
    for i, ch in enumerate(raw[start:], start):
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if depth != 0:                                   # cut off mid-array: close it after the last complete object
        last = raw.rfind("}")
        if last <= start:
            return None
        fragment = raw[start:last + 1] + "]"
    else:
        fragment = raw[start:end]
    try:
        return json.loads(fragment)
    except json.JSONDecodeError:
        pass
    cleaned = re.sub(r",\s*([}\]])", r"\1", fragment)
    cleaned = re.sub(r"(\})\s*(\{)", r"\1, \2", cleaned)
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    found = []
    for obj in re.findall(r"\{[^{}]*\}", fragment):
        try:
            found.append(json.loads(obj))
        except json.JSONDecodeError:
            continue
    return found or None


def validate(items) -> list:
    out = []
    if not isinstance(items, list):
        return out
    for m in items:
        if isinstance(m, dict) and str(m.get("content", "")).strip() and "type" in m:
            kind = str(m.get("type") or "semantic").strip().lower()
            out.append({"content": str(m["content"]).strip()[:500], "type": kind if kind in MEMORY_TYPES else "semantic",
                        "domain": str(m.get("domain") or "general").strip().lower() or "general"})
    return out


def keywords(text: str, limit: int = 8) -> list:
    out: list = []
    for w in re.findall(r"[a-zA-Z0-9]{4,}", text.lower()):
        if w not in _STOPWORDS and w not in out:
            out.append(w)
            if len(out) >= limit:
                break
    return out


class Distiller:
    def __init__(self, memories: MemoryService, llm: LLM) -> None:
        self.memories, self.llm = memories, llm

    def extract(self, conversation: str) -> list:
        """Ask the model; return validated items. [] means it answered and found nothing worth keeping.
        Raises ExtractionFailed when it never answered, so a queued conversation is not marked done and lost."""
        answered, last_error = False, None
        for attempt, max_chars in enumerate(ATTEMPT_CHARS, 1):
            try:
                raw = self.llm(EXTRACTION_PROMPT.format(conversation=conversation[:max_chars]))
            except Exception as e:                    # noqa: BLE001 - network, timeout: try the shorter cut
                last_error = e
                logger.warning("extraction attempt %d failed: %s", attempt, e)
                continue
            answered = True
            items = validate(parse_llm_json(raw))
            if items:
                return items
            logger.warning("extraction attempt %d returned nothing usable", attempt)
        if not answered:
            raise ExtractionFailed(f"the extraction model did not answer: {last_error}")
        return []

    def _store(self, items: list, owner_id: str, agent_id: Optional[str], team_id: Optional[str]) -> list:
        stored = []
        for it in items:
            stored.append(self.memories.create(it["content"], owner_id=owner_id, memory_type=it["type"], domain=it["domain"],
                                               agent_id=agent_id, team_id=team_id, actor_id=agent_id or owner_id))
        return stored

    def distill(self, conversation: str, *, owner_id: str, agent_id: Optional[str] = None, team_id: Optional[str] = None) -> list:
        owner_id = (owner_id or "").strip()
        if not owner_id:
            raise ValueError("owner_id is required for extraction")
        stored = self._store(self.extract(conversation), owner_id, agent_id, team_id)
        self.memories.store.log_extraction(owner_id, agent_id, len(stored), len(conversation))
        return stored

    def queue(self, conversation: str, *, owner_id: str, agent_id: Optional[str] = None, team_id: Optional[str] = None,
              source_device: Optional[str] = None) -> dict:
        owner_id = (owner_id or "").strip()
        if not owner_id:
            raise ValueError("owner_id is required for extraction")
        return self.memories.store.queue_extraction(conversation, owner_id, agent_id, team_id, source_device)

    def process_pending(self, limit: int = 200) -> dict:
        """Drain queued conversations through the model. Each is finished on its own, so a crash loses no progress."""
        rows = self.memories.store.pending(limit)
        stored_total = errors = 0
        for row in rows:
            try:
                items = self.extract(row["conversation"])
                stored = self._store(items, row["owner_id"], row["agent_id"], row["team_id"])
                self.memories.store.log_extraction(row["owner_id"], row["agent_id"], len(stored), len(row["conversation"]))
                self.memories.store.mark_processed(row["id"])
                stored_total += len(stored)
            except Exception as e:                    # noqa: BLE001 - leave it queued for the next cycle
                errors += 1
                logger.warning("process_pending: %s failed, will retry: %s", row["id"], e)
        return {"rows_examined": len(rows), "memories_stored": stored_total, "errors": errors}

    def search_pending(self, owner_id: str, query: str, limit: int = 10) -> list:
        rows = self.memories.store.pending_search(owner_id, keywords(query), limit)
        return [{"content": r["conversation"][:500], "created_at": r["created_at"], "source_device": r["source_device"]} for r in rows]
