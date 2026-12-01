"""MemPalace HTTP client — team scratchpad and project memory."""

import os

import requests

from logger_setup import setup_logger

logger = setup_logger("Lamport")

from config import MEMPALACE_URL as _MEMPALACE_URL, memory_headers
_MEMPALACE_TIMEOUT = 5.0


def _team_store(team_id: str, key: str, value: str, author: str = "lamport"):
    """Upsert a team-scoped key/value into MemPalace via /v1/team/{team_id}."""
    try:
        requests.post(
            f"{_MEMPALACE_URL}/v1/team/{team_id}",
            json={"key": key, "value": value, "author_agent": author},
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
    except Exception as e:
        logger.debug(f"[Coordinator] Team memory store failed (non-fatal): {e}")


def _team_recall(team_id: str) -> dict[str, str]:
    """Read a team's whole scratchpad via GET /v1/team/{team_id} as {key: value}.

    Used by a later stage (e.g. the framework debate) that runs as its own
    coordination and therefore cannot see the originating run's scratchpad dir.
    Returns {} on any failure — an unreachable service degrades to "no prior
    findings", never to a raised error inside coordination.
    """
    if not team_id:
        return {}
    try:
        resp = requests.get(
            f"{_MEMPALACE_URL}/v1/team/{team_id}",
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
        if resp.status_code != 200:
            logger.debug(f"[Coordinator] Team recall HTTP {resp.status_code}: {resp.text[:200]}")
            return {}
        rows = resp.json() or []
        return {
            str(r.get("key")): str(r.get("value") or "")
            for r in rows if isinstance(r, dict) and r.get("key")
        }
    except Exception as e:
        logger.debug(f"[Coordinator] Team recall failed (non-fatal): {e}")
        return {}


def _team_clear(team_id: str):
    """Clear a team's scratchpad via DELETE /v1/team/{team_id}."""
    try:
        requests.delete(
            f"{_MEMPALACE_URL}/v1/team/{team_id}",
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
    except Exception as e:
        logger.debug(f"[Coordinator] Team memory clear failed (non-fatal): {e}")


def _palace_project_lookup(owner_id: str, query: str, limit: int = 3) -> list[dict]:
    """Search the user's project memories via /v1/memories/search."""
    if not owner_id:
        return []
    try:
        resp = requests.post(
            f"{_MEMPALACE_URL}/v1/memories/search",
            json={
                "query": query,
                "owner_id": owner_id,
                "domain": "projects",
                "limit": limit,
            },
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
        if resp.status_code == 200:
            return resp.json() or []
        logger.debug(f"[Coordinator] Palace project lookup HTTP {resp.status_code}: {resp.text[:200]}")
        return []
    except Exception as e:
        logger.debug(f"[Coordinator] Palace project lookup failed (non-fatal): {e}")
        return []


def _palace_project_save(owner_id: str, slug: str, url: str, description: str, path: str = None) -> None:
    """Record a completed project under the user's palace wing as an episodic memory."""
    if not owner_id:
        return
    try:
        from datetime import datetime as _dt
        content = (
            f"PROJECT: {slug}\n"
            f"URL: {url}\n"
            f"PATH: {path or f'user_projects/{slug}/index.html'}\n"
            f"DESCRIPTION: {description}\n"
            f"STATUS: active\n"
            f"BUILT: {_dt.now().strftime('%Y-%m-%d')}\n"
        )
        requests.post(
            f"{_MEMPALACE_URL}/v1/memories",
            json={
                "content": content,
                "memory_type": "episodic",
                "domain": "projects",
                "owner_id": owner_id,
                "agent_id": "lamport",
            },
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
        logger.info(f"[Coordinator] Saved project '{slug}' to palace wing for '{owner_id}'")
    except Exception as e:
        logger.debug(f"[Coordinator] Palace project save failed (non-fatal): {e}")


# ---------------------------------------------------------------------------
# Member scope (D1): per-agent lessons, optionally narrowed to one project.
#
# Namespace is `agent/<agent_ref>[/project/<id>]` (agent_ref like `core:coder`, matching AgentSpec
# `memory.namespace`). MemPalace's team API takes the scope as a single URL path segment, so the namespace is mapped
# to a segment with no "/" and a reserved "agent__" prefix that coordination ids never carry. That keeps team,
# member and project scopes disjoint without changing the service's schema.
# ---------------------------------------------------------------------------

_CHARS_PER_TOKEN = 4
DEFAULT_MEMBER_BUDGET_TOKENS = 1500


def member_namespace(agent_ref: str, project_id: str | None = None) -> str:
    """Canonical namespace string: `agent/<agent_ref>` or `agent/<agent_ref>/project/<project_id>`."""
    ref = (agent_ref or "").strip().strip("/")
    if not ref:
        raise ValueError("agent_ref is required")
    ns = f"agent/{ref}"
    pid = (project_id or "").strip().strip("/")
    return f"{ns}/project/{pid}" if pid else ns


def _member_scope_id(agent_ref: str, project_id: str | None = None) -> str:
    """URL-safe scope id for the namespace (the service routes `{team_id}` as one path segment)."""
    return member_namespace(agent_ref, project_id).replace("/", "__")


def _approx_tokens(text: str) -> int:
    return (len(text) + _CHARS_PER_TOKEN - 1) // _CHARS_PER_TOKEN


def _member_store(agent_ref: str, key: str, value: str, project_id: str | None = None,
                  author: str | None = None) -> bool:
    """Upsert one lesson/fact under the member's namespace. Returns False on any failure (non-fatal)."""
    if not agent_ref or not key:
        return False
    try:
        resp = requests.post(
            f"{_MEMPALACE_URL}/v1/team/{_member_scope_id(agent_ref, project_id)}",
            json={"key": key, "value": value, "author_agent": author or agent_ref},
            headers=memory_headers(),
            timeout=_MEMPALACE_TIMEOUT,
        )
        return resp.status_code == 200
    except Exception as e:
        logger.debug(f"[Palace] Member memory store failed (non-fatal): {e}")
        return False


def _member_recall(agent_ref: str, project_id: str | None = None, query: str | None = None,
                   budget_tokens: int = DEFAULT_MEMBER_BUDGET_TOKENS, limit: int = 20) -> dict[str, str]:
    """Recall a member's memories as {key: value}, capped to `budget_tokens` (~4 chars/token).

    With `query`, results are semantically ranked (most relevant first); otherwise newest first. Entries are taken
    in order until the budget is spent; the entry that crosses the line is truncated, later ones dropped.
    Returns {} on any failure or an empty namespace.
    """
    if not agent_ref or budget_tokens <= 0:
        return {}
    scope = _member_scope_id(agent_ref, project_id)
    try:
        if query:
            resp = requests.post(
                f"{_MEMPALACE_URL}/v1/team/{scope}/search",
                json={"query": query, "limit": limit},
                headers=memory_headers(),
                timeout=_MEMPALACE_TIMEOUT,
            )
        else:
            resp = requests.get(
                f"{_MEMPALACE_URL}/v1/team/{scope}",
                headers=memory_headers(),
                timeout=_MEMPALACE_TIMEOUT,
            )
        if resp.status_code != 200:
            logger.debug(f"[Palace] Member recall HTTP {resp.status_code}: {resp.text[:200]}")
            return {}
        rows = [r for r in (resp.json() or []) if isinstance(r, dict) and r.get("key")]
    except Exception as e:
        logger.debug(f"[Palace] Member recall failed (non-fatal): {e}")
        return {}
    if not query:
        rows = list(reversed(rows))[:limit]  # service returns oldest first
    out: dict[str, str] = {}
    remaining = budget_tokens * _CHARS_PER_TOKEN
    for r in rows:
        key, value = str(r["key"]), str(r.get("value") or "")
        cost = len(key) + len(value)
        if cost <= remaining:
            out[key] = value
            remaining -= cost
            continue
        room = remaining - len(key) - 1
        if room > 0:
            out[key] = value[:room].rstrip() + "…"
        break
    return out


def _member_forget(agent_ref: str, key: str | None = None, project_id: str | None = None) -> bool:
    """Delete one key (or the whole namespace when key is None). Returns False on failure."""
    if not agent_ref:
        return False
    from urllib.parse import quote
    url = f"{_MEMPALACE_URL}/v1/team/{_member_scope_id(agent_ref, project_id)}"
    if key:
        url += f"/{quote(key, safe='')}"
    try:
        resp = requests.delete(url, headers=memory_headers(), timeout=_MEMPALACE_TIMEOUT)
        return resp.status_code == 200
    except Exception as e:
        logger.debug(f"[Palace] Member forget failed (non-fatal): {e}")
        return False
