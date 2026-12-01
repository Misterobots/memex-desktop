"""Consent and credentials for external harnesses (C14, H0 section 5a).

- Consent: before a member first runs on Claude Code or Codex, the user confirms which credential and provider are
  used, that the provider sees repo content, and that usage is billed to that account. Stored per owner and provider,
  revocable. No consent means the member doesn't start.
- Credential: an API key the user pastes for this purpose, kept in Memex's encrypted provider_keys store under its
  own name (harness:claude-code / harness:codex). Memex never copies ~/.claude/.credentials.json or ~/.codex/auth.json.
"""
from __future__ import annotations

import time
from contextlib import contextmanager

from memex_db import pg as psycopg2

from . import policy

TEXT = {
    "claude-code": ("Claude Code will use the Anthropic API key you save for it. Anthropic will see the code and files the "
                    "member works on, and usage is billed to that key's account."),
    "codex": ("Codex will use the OpenAI API key you save for it. OpenAI will see the code and files the member works on, "
              "and usage is billed to that key's account."),
}


@contextmanager
def _db():
    conn = psycopg2.connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_table() -> None:
    with _db() as conn:
        conn.cursor().execute("""
            CREATE TABLE IF NOT EXISTS harness_consent (
                owner_id TEXT NOT NULL, runtime TEXT NOT NULL, granted_at BIGINT NOT NULL,
                PRIMARY KEY (owner_id, runtime))""")


def _check(runtime: str) -> str:
    if runtime not in policy.EXTERNAL:
        raise ValueError(f"{runtime!r} is not an external harness")
    return runtime


def granted(owner_id: str, runtime: str) -> bool:
    _check(runtime)
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT 1 FROM harness_consent WHERE owner_id=%s AND runtime=%s", (str(owner_id), runtime))
        return cur.fetchone() is not None


def grant(owner_id: str, runtime: str) -> None:
    _check(runtime)
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM harness_consent WHERE owner_id=%s AND runtime=%s", (str(owner_id), runtime))
        cur.execute("INSERT INTO harness_consent (owner_id, runtime, granted_at) VALUES (%s, %s, %s)",
                    (str(owner_id), runtime, int(time.time())))


def revoke(owner_id: str, runtime: str) -> bool:
    _check(runtime)
    with _db() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM harness_consent WHERE owner_id=%s AND runtime=%s", (str(owner_id), runtime))
        return (cur.rowcount or 0) > 0


def credential(owner_id: str, runtime: str) -> str | None:
    import provider_keys
    record = provider_keys.get_key(str(owner_id), policy.CREDENTIAL_KEY[_check(runtime)])
    return record.get_api_key() if record else None


def save_credential(owner_id: str, runtime: str, api_key: str) -> None:
    import provider_keys
    key = (api_key or "").strip()
    expected = "sk-ant-" if runtime == "claude-code" else "sk-"
    if not key.startswith(expected) or len(key) < 20:
        raise ValueError(f"that doesn't look like an {policy.PROVIDER[_check(runtime)].title()} API key (it should start with {expected})")
    provider_keys.upsert_key(str(owner_id), policy.CREDENTIAL_KEY[runtime], key, label=f"{runtime} harness")


def delete_credential(owner_id: str, runtime: str) -> bool:
    import provider_keys
    return bool(provider_keys.delete_key(str(owner_id), policy.CREDENTIAL_KEY[_check(runtime)]))


def status(owner_id: str) -> dict:
    out = {}
    for rt in policy.EXTERNAL:
        try:
            has_key = credential(owner_id, rt) is not None
        except Exception:
            has_key = False
        out[rt] = {"consent": granted(owner_id, rt), "credential": has_key, "provider": policy.PROVIDER[rt],
                   "notice": TEXT[rt], "version": policy.PINNED[rt][1]}
    return out
