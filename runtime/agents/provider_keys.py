"""
Per-User Provider API Key Storage — Connected Accounts

Allows each user to store their own API keys for external LLM providers
(Anthropic, Google/Gemini, etc.). Keys are Fernet-encrypted at rest.

GitHub tokens are handled separately by github_oauth.py (OAuth device flow).

Schema (auto-created on first use):
  swarm.provider_api_keys
    user_id      TEXT NOT NULL   -- Authentik UID
    provider     TEXT NOT NULL   -- 'anthropic' | 'google' | ...
    api_key      BYTEA NOT NULL  -- Fernet-encrypted
    label        TEXT             -- user-chosen display label
    created_at   TIMESTAMPTZ DEFAULT NOW()
    updated_at   TIMESTAMPTZ DEFAULT NOW()
    PRIMARY KEY (user_id, provider)
"""

from __future__ import annotations

import logging
import re
import os
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

logger = logging.getLogger("provider_keys")

# ---------------------------------------------------------------------------
# Supported providers (extend this as new providers are added)
# ---------------------------------------------------------------------------

PROVIDERS: dict[str, dict] = {
    "anthropic": {
        "label": "Anthropic (Claude)",
        "models": [
            {"id": "claude-opus-4-20250514",      "label": "Claude Opus 4",   "context": 200_000},
            {"id": "claude-sonnet-4-6-20250514",   "label": "Claude Sonnet 4.6", "context": 200_000},
            {"id": "claude-haiku-3-5-20241022",    "label": "Claude Haiku 3.5",  "context": 200_000},
        ],
        "validate_url": "https://api.anthropic.com/v1/messages",
        "key_prefix": "sk-ant-",
    },
    "google": {
        "label": "Google (Gemini)",
        "models": [
            {"id": "gemini-3.1-pro-preview",    "label": "Gemini 3.1 Pro Preview",    "context": 1_048_576},
            {"id": "gemini-3-pro-preview",       "label": "Gemini 3 Pro Preview",       "context": 1_048_576},
            {"id": "gemini-3-flash-preview",     "label": "Gemini 3 Flash Preview",     "context": 1_048_576},
            {"id": "gemini-3.1-flash-lite",      "label": "Gemini 3.1 Flash Lite",      "context": 1_048_576},
            {"id": "gemini-2.5-pro",             "label": "Gemini 2.5 Pro",             "context": 1_048_576},
            {"id": "gemini-2.5-flash",           "label": "Gemini 2.5 Flash",           "context": 1_048_576},
            {"id": "gemini-2.5-flash-lite",      "label": "Gemini 2.5 Flash-Lite",      "context": 1_048_576},
            {"id": "gemini-2.0-flash",           "label": "Gemini 2.0 Flash",           "context": 1_048_576},
        ],
        "validate_url": "https://generativelanguage.googleapis.com/v1beta/models",
        "key_prefix": "AI",
    },
    "nvidia": {
        "label": "NVIDIA NIM",
        "models": [
            {"id": "nvidia/llama-3.1-nemotron-70b-instruct",   "label": "Nemotron 70B",         "context": 131_072},
            {"id": "nvidia/llama-3.3-nemotron-super-49b-v1",   "label": "Nemotron Super 49B",   "context": 131_072},
            {"id": "nvidia/llama-3.1-nemotron-nano-8b-v1",     "label": "Nemotron Nano 8B",     "context": 131_072},
            {"id": "nvidia/llama-3.1-nemotron-ultra-253b-v1",  "label": "Nemotron Ultra 253B",  "context": 131_072},
            {"id": "mistralai/mistral-nemotron",               "label": "Mistral Nemotron",     "context": 128_000},
            {"id": "deepseek-ai/deepseek-v4-pro",              "label": "DeepSeek V4 Pro",      "context": 128_000},
        ],
        "validate_url": "https://integrate.api.nvidia.com/v1/models",
        "key_prefix": "nvapi-",
    },
    "openrouter": {
        "label": "OpenRouter",
        # Empty on purpose, and `live_models` is what makes that readable rather
        # than a bug: the list comes from providers/openrouter_catalogue.py, which
        # fetches it from upstream. Transcribing a gateway's catalogue would hide
        # every model it adds after the commit that wrote the copy.
        #
        # Ordering matters: this entry is last so a curated id above it is never
        # claimed by the gateway list. `mistralai/mistral-nemotron` and
        # `deepseek-ai/deepseek-v4-pro` are NVIDIA-catalogued and OpenRouter carries
        # same-publisher ids, so `providers/registry.py` keeps the first binding.
        "models": [],
        "live_models": True,
        "validate_url": "https://openrouter.ai/api/v1/models",
        "key_prefix": "sk-or-",
    },
}


# ---------------------------------------------------------------------------
# Endpoints: how a stored key is spoken to
# ---------------------------------------------------------------------------
#
# A key row names its wire protocol (`adapter`) and API root (`base_url`). Catalogue
# providers have defaults, so their rows may leave both empty; any other provider id
# (OpenAI, a custom gateway, a local vLLM) must supply both when it connects — the
# desktop importer does, from its own source table. model_client dispatches on the
# adapter, never on the provider's name.

ADAPTERS = frozenset({"chat_completions", "anthropic_messages", "responses"})

DEFAULT_ENDPOINTS: dict[str, tuple[str, str]] = {
    "openrouter": ("chat_completions", "https://openrouter.ai/api/v1"),
    "nvidia": ("chat_completions", "https://integrate.api.nvidia.com/v1"),
    # Google's OpenAI-compatible surface, the same one providers/google_provider.py uses.
    "google": ("chat_completions", "https://generativelanguage.googleapis.com/v1beta/openai"),
    "anthropic": ("anthropic_messages", "https://api.anthropic.com"),
}

_PROVIDER_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")


def resolve_endpoint(provider: str, adapter: Optional[str] = None, base_url: Optional[str] = None) -> tuple[str, str]:
    """The (adapter, base_url) a key for `provider` is used with. Raises ValueError when
    neither the request nor the catalogue says how to reach it."""
    if not _PROVIDER_ID.match(provider or ""):
        raise ValueError(f"Invalid provider id: {provider!r}")
    default = DEFAULT_ENDPOINTS.get(provider)
    chosen_adapter = (adapter or "").strip() or (default[0] if default else "")
    chosen_base = (base_url or "").strip().rstrip("/") or (default[1] if default else "")
    if chosen_adapter not in ADAPTERS:
        raise ValueError(
            f"{provider} needs an adapter ({', '.join(sorted(ADAPTERS))}); got {chosen_adapter or 'none'}."
        )
    if not re.match(r"^https?://[^\s/]+", chosen_base):
        raise ValueError(f"{provider} needs an http(s) base_url; got {chosen_base or 'none'}.")
    return chosen_adapter, chosen_base


# ---------------------------------------------------------------------------
# Encryption (reuses the same Fernet key as github_oauth)
# ---------------------------------------------------------------------------

def _get_fernet():
    try:
        from cryptography.fernet import Fernet
    except ImportError:
        raise RuntimeError("The 'cryptography' package is required. Install: pip install cryptography")
    from memex_db.secrets import token_key
    return Fernet(token_key())


def _encrypt(plaintext: str) -> bytes:
    return _get_fernet().encrypt(plaintext.encode())


def _decrypt(ciphertext: bytes) -> str:
    return _get_fernet().decrypt(ciphertext).decode()


# ---------------------------------------------------------------------------
# DB
# ---------------------------------------------------------------------------

_DDL_TABLE = """
CREATE TABLE IF NOT EXISTS swarm.provider_api_keys (
    user_id     TEXT NOT NULL,
    provider    TEXT NOT NULL,
    api_key     BYTEA NOT NULL,
    label       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
"""

# Remove duplicate (user_id, provider) rows, keeping the most recently inserted. Must run before the unique index
# is created. (SQLite rowid; the Postgres version of this used ctid. There is no legacy key_id column to migrate:
# the old `DO $$ ... ALTER COLUMN key_id ...` block only existed for rows made before this schema.)
_DDL_DEDUP = """
DELETE FROM swarm.provider_api_keys
WHERE rowid < (SELECT MAX(b.rowid) FROM swarm.provider_api_keys b
               WHERE b.user_id = swarm.provider_api_keys.user_id AND b.provider = swarm.provider_api_keys.provider);
"""

# Idempotent unique index — safe to run on tables created before the PRIMARY KEY
# clause was added and on freshly-created tables alike.
_DDL_UNIQUE = """
CREATE UNIQUE INDEX IF NOT EXISTS provider_api_keys_user_provider_idx
    ON swarm.provider_api_keys(user_id, provider);
"""

# D7: which of a provider's models this user has opted into. Stored on the key row
# deliberately — the selection is meaningless without the credential and this makes
# disconnecting clear both together, so the two can never drift apart.
#
# Empty means "nothing chosen", which is NOT the same state as "no column": for a
# live-catalogue provider (a gateway with hundreds of models) an empty selection
# offers zero models. Curated providers ignore the column entirely and keep the
# all-or-nothing behaviour they shipped with.
_DDL_SELECTED = """
ALTER TABLE swarm.provider_api_keys
    ADD COLUMN IF NOT EXISTS selected_models TEXT[] NOT NULL DEFAULT ARRAY[]::text[];
"""


# Where a key is spoken to. Empty on rows for catalogue providers, which resolve to
# DEFAULT_ENDPOINTS; required (and validated on connect) for every other provider id.
_DDL_ENDPOINT = (
    "ALTER TABLE swarm.provider_api_keys ADD COLUMN IF NOT EXISTS adapter TEXT",
    "ALTER TABLE swarm.provider_api_keys ADD COLUMN IF NOT EXISTS base_url TEXT",
)


def _get_conn():
    from memex_db import pg as psycopg2
    from config import TEMPLATE_DB_URL
    conn = psycopg2.connect(TEMPLATE_DB_URL)
    cur = conn.cursor()
    cur.execute(_DDL_TABLE)
    cur.execute(_DDL_DEDUP)
    cur.execute(_DDL_UNIQUE)
    cur.execute(_DDL_SELECTED)
    for ddl in _DDL_ENDPOINT:
        cur.execute(ddl)
    conn.commit()
    cur.close()
    return conn


# ---------------------------------------------------------------------------
# Data class
# ---------------------------------------------------------------------------

@dataclass
class ProviderKey:
    user_id: str
    provider: str
    label: str
    created_at: datetime
    updated_at: datetime
    _encrypted: bytes = b""
    # D7: the models this user opted into. `None` and `[]` both mean "nothing chosen";
    # the column has a non-null default, so None only appears for a record built
    # without it (an older row read before the migration, or a test fixture).
    selected_models: Optional[list] = None
    adapter: str = ""
    base_url: str = ""

    def endpoint(self) -> tuple[str, str]:
        """(adapter, base_url), with catalogue defaults filling an older or empty row."""
        return resolve_endpoint(self.provider, self.adapter, self.base_url)

    def get_api_key(self) -> str:
        return _decrypt(self._encrypted)

    def get_selection(self) -> list[str]:
        return [str(m) for m in (self.selected_models or [])]


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------

def upsert_key(user_id: str, provider: str, api_key: str, label: str = "",
               adapter: Optional[str] = None, base_url: Optional[str] = None) -> None:
    """Store or update an API key for a provider.

    A catalogue provider needs nothing more; any other id must say how it is reached
    (`adapter` + `base_url`), which is checked here so a row that cannot be dispatched is
    never written.
    """
    resolved_adapter, resolved_base = resolve_endpoint(provider, adapter, base_url)
    # Store only what differs from the catalogue default, so a default that moves later
    # (a provider changing its API root) is picked up by rows that never chose one.
    default = DEFAULT_ENDPOINTS.get(provider)
    stored = ("", "") if default == (resolved_adapter, resolved_base) else (resolved_adapter, resolved_base)
    encrypted = _encrypt(api_key)
    conn = _get_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO swarm.provider_api_keys
                (user_id, provider, api_key, label, adapter, base_url, created_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, NOW(), NOW())
            ON CONFLICT (user_id, provider) DO UPDATE SET
                api_key    = EXCLUDED.api_key,
                label      = EXCLUDED.label,
                adapter    = EXCLUDED.adapter,
                base_url   = EXCLUDED.base_url,
                updated_at = NOW()
            """,
            (user_id, provider, encrypted, label, stored[0], stored[1]),
        )
        conn.commit()
        cur.close()
        logger.info(f"provider_keys: upserted {provider} key for user_id={user_id}")
    except Exception as e:
        conn.rollback()
        logger.error(f"provider_keys: upsert failed for user_id={user_id} provider={provider}: {e}", exc_info=True)
        raise
    finally:
        conn.close()


def get_key(user_id: str, provider: str) -> Optional[ProviderKey]:
    """Retrieve the stored key for a user+provider, or None."""
    try:
        conn = _get_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT user_id, provider, api_key, label, created_at, updated_at, selected_models, adapter, base_url "
            "FROM swarm.provider_api_keys WHERE user_id = %s AND provider = %s",
            (user_id, provider),
        )
        row = cur.fetchone()
        cur.close()
        conn.close()
        if not row:
            return None
        return ProviderKey(
            user_id=row[0],
            provider=row[1],
            label=row[3] or "",
            created_at=row[4],
            updated_at=row[5],
            _encrypted=bytes(row[2]),
            selected_models=list(row[6]) if row[6] else [],
            adapter=row[7] or "",
            base_url=row[8] or "",
        )
    except Exception as e:
        logger.error(f"provider_keys: get_key failed for user_id={user_id} provider={provider}: {e}", exc_info=True)
        return None


def list_connected(user_id: str) -> list[dict]:
    """Return a list of providers the user has connected (without exposing keys)."""
    try:
        conn = _get_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT provider, label, created_at, selected_models, adapter FROM swarm.provider_api_keys WHERE user_id = %s",
            (user_id,),
        )
        rows = cur.fetchall()
        cur.close()
        conn.close()
        return [
            {"provider": r[0], "label": r[1] or PROVIDERS.get(r[0], {}).get("label", r[0]), "connected_at": r[2].isoformat() if r[2] else None,
             # D7: the client needs the current selection to render checkboxes as
             # already-checked rather than as an empty offer it did not choose.
             "selected_models": list(r[3]) if r[3] else [],
             "adapter": r[4] or DEFAULT_ENDPOINTS.get(r[0], ("",))[0]}
            for r in rows
            # Harness credentials (plan H2/H3) live here encrypted, but are not chat providers.
            if not str(r[0]).startswith("harness:")
        ]
    except Exception as e:
        logger.error(f"provider_keys: list_connected failed for user_id={user_id}: {e}", exc_info=True)
        return []


def delete_key(user_id: str, provider: str) -> bool:
    """Remove a stored key. Returns True if a row was deleted."""
    try:
        conn = _get_conn()
        cur = conn.cursor()
        cur.execute(
            "DELETE FROM swarm.provider_api_keys WHERE user_id = %s AND provider = %s",
            (user_id, provider),
        )
        deleted = cur.rowcount
        conn.commit()
        cur.close()
        conn.close()
        logger.info(f"provider_keys: deleted {provider} for user_id={user_id} (rows={deleted})")
        return deleted > 0
    except Exception as e:
        logger.error(f"provider_keys: delete failed for user_id={user_id} provider={provider}: {e}", exc_info=True)
        return False


def get_user_anthropic_key(user_id: str) -> Optional[str]:
    """Convenience: return the user's Anthropic API key plaintext, or None."""
    record = get_key(user_id, "anthropic")
    return record.get_api_key() if record else None


def normalize_selection(models) -> list[str]:
    """Trim, drop blanks, de-duplicate and sort a selection.

    Extracted because it is the part with observable behaviour: two different orders
    or a repeated id must produce identical stored state, and the route and the
    setter have to agree on what "the same selection" means.

    Non-strings are dropped rather than stringified. A test pointed at this: `str(None)`
    is `"None"`, which is truthy, so a null in the request body would otherwise have
    been stored as a model id called None and offered back to the user as a choice.
    """
    kept = set()
    for entry in (models or []):
        if isinstance(entry, str) and entry.strip():
            kept.add(entry.strip())
    return sorted(kept)


def set_selection(user_id: str, provider: str, models: list) -> bool:
    """Replace the models this user opted into for a provider.

    Returns True only when a row was updated: a selection with no key is meaningless,
    so this refuses to create one rather than leaving an orphan the UI cannot explain.

    An empty list is a valid answer and means *offer nothing* — which is the D7 default
    for a live-catalogue provider, so connecting a gateway changes the user's model list
    by zero rows until they choose.
    """
    # Not limited to the catalogue: a provider connected with its own endpoint has a
    # selection like any gateway. The UPDATE below still refuses a provider with no key.
    if not _PROVIDER_ID.match(provider or ""):
        raise ValueError(f"Invalid provider id: {provider!r}")
    cleaned = normalize_selection(models)
    conn = _get_conn()
    try:
        cur = conn.cursor()
        cur.execute(
            "UPDATE swarm.provider_api_keys SET selected_models = %s, updated_at = NOW() "
            "WHERE user_id = %s AND provider = %s",
            (cleaned, user_id, provider),
        )
        updated = cur.rowcount > 0
        conn.commit()
        cur.close()
        logger.info(
            f"provider_keys: selection set for {provider} user_id={user_id} "
            f"models={len(cleaned)} updated={updated}"
        )
        return updated
    except Exception as e:
        conn.rollback()
        logger.error(
            f"provider_keys: set_selection failed for user_id={user_id} provider={provider}: {e}",
            exc_info=True,
        )
        raise
    finally:
        conn.close()
