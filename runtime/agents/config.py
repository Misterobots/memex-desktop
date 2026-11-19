"""
Centralized Network Configuration for the Agentic Hive.

All IP addresses and derived connection strings are loaded from
the project-root `network.env` file. This module is the ONLY place
Python agents should read network topology from.

Usage:
    from config import HOPPER_IP, AGNO_DB_URL, LANGFUSE_HOST
"""

import os
from pathlib import Path

# ---------------------------------------------------------------------------
# Locate and load network.env
# ---------------------------------------------------------------------------
# network.env lives at the repo root.  In Docker the repo is mounted at
# /workspace, and agents live at /app/agents.  We try both locations.

_CANDIDATES = [
    Path(__file__).resolve().parent.parent / "network.env",   # repo-relative
    Path("/workspace/network.env"),                            # Docker mount
]

def _load_network_env():
    """Parse network.env into os.environ (won't overwrite existing vars)."""
    for candidate in _CANDIDATES:
        if candidate.is_file():
            with open(candidate, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    if "=" in line:
                        key, _, value = line.partition("=")
                        k = key.strip()
                        v = value.strip()
                        # Overwrite if missing or empty string (e.g. injected blank by compose)
                        if not os.environ.get(k):
                            os.environ[k] = v
            return
    # If network.env doesn't exist, rely on environment variables already set

_load_network_env()

# ---------------------------------------------------------------------------
# Other machines (optional)
#
# The harness runs on one machine and talks to services on it. Everything below is for people who also run
# services on other machines. Nothing is assumed: with no address configured these are empty, and every feature
# that needs one is skipped (the fleet views are empty, there is no peer GPU lock, no second Ollama node).
# Addresses come from the environment, which the app fills from its own settings (config.json); the old
# network.env still works as a source. Never put an address or a credential in a default here.
# ---------------------------------------------------------------------------
HOME_ASSISTANT_IP = os.getenv("HOME_ASSISTANT_IP") or ""
LOVELACE_IP  = os.getenv("LOVELACE_IP") or ""
HOPPER_IP    = os.getenv("HOPPER_IP") or ""
TURING_IP    = os.getenv("TURING_IP") or ""
BMO_IP       = os.getenv("BMO_IP") or ""
IDRAC_IP     = os.getenv("IDRAC_IP") or ""


def node_url(host: str, port: int, path: str = "", scheme: str = "http") -> str:
    """http://host:port/path, or "" when the machine is not configured (so callers can skip it)."""
    return f"{scheme}://{host}:{port}{path}" if host else ""


# ---------------------------------------------------------------------------
# Connection strings
# ---------------------------------------------------------------------------
# The harness's own storage (conversations, runs, goals, preferences, saved keys, agent sessions) is SQLite files under
# MEMEX_DATA_DIR (agents/memex_db); it no longer needs a database server, so these two are not connection strings the
# stores use. AGNO_DB_URL is kept for ONE optional thing: an external Postgres with pgvector for the knowledge-base
# search (kb_search). Empty means that search is off. No default: a default would have to carry a password.
AGNO_DB_URL          = os.getenv("AGNO_DB_URL") or ""
LANGFUSE_HOST        = os.getenv("LANGFUSE_HOST") or node_url(HOPPER_IP, 3000)
HOME_ASSISTANT_URL   = os.getenv("HOME_ASSISTANT_URL") or node_url(HOME_ASSISTANT_IP, 8123)
from ollama_policy import local_or_fallback as _ollama_local_or_fallback  # noqa: E402
# Memex's Ollama is this machine's; another machine's only when explicitly allowed (see ollama_policy.py).
OLLAMA_HOST          = _ollama_local_or_fallback(os.getenv("OLLAMA_HOST") or "http://127.0.0.1:11434", "OLLAMA_HOST")
# A second Ollama machine, if there is one. With none, the "secondary" IS the primary, which every router already
# treats as single-machine mode (it compares the two before using both).
SECONDARY_OLLAMA_HOST = (_ollama_local_or_fallback(os.getenv("SECONDARY_OLLAMA_HOST") or "", "SECONDARY_OLLAMA_HOST")
                         or OLLAMA_HOST)
# Memory. By default it is the memory service mounted in this very process (agents/memex_memory, under /memory),
# reached over loopback on the port this harness listens on. MEMPALACE_API_URL points it somewhere else.
HARNESS_PORT         = os.getenv("MEMEX_HARNESS_PORT") or os.getenv("PORT") or "8000"
MEMPALACE_URL        = (os.getenv("MEMPALACE_API_URL") or os.getenv("MEMPALACE_URL") or f"http://127.0.0.1:{HARNESS_PORT}/memory").rstrip("/")


def memory_headers() -> dict:
    """Authorization for a request to the memory service: the local secret when the service is this harness's own
    (built in), nothing when it is an external one. Use as `headers=memory_headers()`."""
    from security.local_secret import internal_authorization
    return internal_authorization(MEMPALACE_URL)


# Peer GPU lock, only meaningful with a second machine: the machine that hosts the lock server.
GPU_LOCK_HOST        = os.getenv("GPU_LOCK_HOST") or node_url(LOVELACE_IP, 8008)
# ---------------------------------------------------------------------------
# Model Specialization Map
#
# Hardware — Lovelace: 2× RTX 5060 Ti (16 GB each, 32 GB combined)
#            Turing:   RTX 3070 Ti (8 GB)
#
# Role → default model: SUPERSEDED 2026-10-06. The assignments below this line are
# history — they are what the roles were pointed at before the owner ruled that no
# model may be assigned unless it is confirmed working. Read the ROLE → MODEL
# ASSIGNMENTS block further down for the live values, and the REMOVED list there for
# what still needs re-adding by hand. Do not treat this table as current; it is how
# gemma4:26b survived a month of 404s.
#   COORDINATOR  gemma4:31b        (19 GB) — SUPERSEDED: proven broken (500 / 300 s hang)
#   CODER        qwen3-coder:30b   (18 GB) — SUPERSEDED: never verified
#   ARCHITECT    qwen3-coder:30b   (18 GB) — SUPERSEDED: never verified
#                                    (handlers/architect.py resolves coder→ARCHITECT_MODEL;
#                                    NOT the swarm architect — see SWARM_ARCHITECT_MODEL.)
#   DEVOPS       qwen3-coder:30b   (18 GB) — SUPERSEDED: never verified
#   PRIMARY /    qwen3.6:27b       (17 GB) — SUPERSEDED: never verified
#   LIBRARIAN /
#   RESEARCHER / gemma4:26b        — SUPERSEDED: PROVEN ABSENT (404 "model not found");
#   ANALYST                           every researcher and analyst worker in every
#                                     Collective run died on it until 2026-10-06
#   ROUTER       qwen3:8b          (5 GB)  — confirmed; the standard small Qwen
#   VERIFIER     qwen3:14b         (9 GB)  — confirmed
#
# All defaults can be overridden per-user via Team Builder or env vars.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# ROLE → MODEL ASSIGNMENTS — reduced to confirmed-working models, 2026-10-06
#
# Owner ruling: "all model assignments other than Qwen3:14b and other previously
# confirmed working models should be removed from assignments and required to be
# re-added by the user. We can no longer infer what models should be assigned or
# used. Unless it's the current 'standard' smaller Qwen model."
#
# So only two values are assigned here, and both are earned:
#   qwen3:14b — owner-named; already the VERIFIER in past runs that produced output.
#   qwen3:8b  — the standard small Qwen; answered the decomposition call in 6.4 s on
#               2026-10-06 and is hot in VRAM on Turing.
#
# REMOVED assignments — each needs the owner to re-add it deliberately. The value is
# recorded so re-adding is one line, not an archaeology task:
#   PRIMARY_MODEL      was qwen3.6:27b        (present on host, never verified)
#   COORDINATOR_MODEL  was gemma4:31b         PROVEN BROKEN: 500 "llama-server process
#                                             has terminated: signal: killed", then a
#                                             call that consumed a full 300 s timeout.
#                                             Note: env currently sets this to
#                                             qwen3:14b, so the default was latent.
#   CODER_MODEL        was qwen3-coder:30b    (present on host, never verified)
#   ARCHITECT_MODEL    was qwen3-coder:30b    (present on host, never verified)
#   DEVOPS_MODEL       was qwen3-coder:30b    (present on host, never verified)
#   RESEARCHER_MODEL   was gemma4:26b         PROVEN ABSENT: 404 "model not found" —
#   ANALYST_MODEL      was gemma4:26b         every researcher/analyst worker in every
#                                             Collective run died on this until today.
# LIBRARIAN_MODEL and SWARM_ARCHITECT_MODEL are unchanged in shape: they follow
# PRIMARY_MODEL and COORDINATOR_MODEL respectively, so they now inherit a confirmed
# model too.
# ---------------------------------------------------------------------------
PRIMARY_MODEL        = os.getenv("PRIMARY_MODEL",        "qwen3:14b")
ROUTER_MODEL         = os.getenv("ROUTER_MODEL",         "qwen3:8b")
# COORDINATOR_MODEL re-added 2026-10-29 as gemma4:26b (MoE, 25.2B total / ~4B active,
# Q4_K_M, 17.4 GB on disk) after qualification on Lovelace (Ollama 0.34.0), through the
# harness's own code paths (_decompose_task external + codebase, _synthesize_findings,
# write_coordinator_closing, and the orchestrator's image-description payload): 5/5 pass.
# Measured: ~20.5 GB VRAM split across both 5060 Ti at num_ctx 16384, 60.5 tok/s decode,
# 20 s cold load. qwen3:14b on the same checks: 4/5 — it 400s on the image gate, which
# reads COORDINATOR_MODEL. Do not raise its CONTEXT_WINDOWS entry without re-measuring;
# gemma4:31b (dense) died at 32k. Evidence: qualify_gemma4_26b_16384.json (scratch).
COORDINATOR_MODEL    = os.getenv("COORDINATOR_MODEL",    "gemma4:26b")
CODER_MODEL          = os.getenv("CODER_MODEL",          "qwen3:14b")
ARCHITECT_MODEL      = os.getenv("ARCHITECT_MODEL",      "qwen3:14b")
DEVOPS_MODEL         = os.getenv("DEVOPS_MODEL",         "qwen3:14b")
LIBRARIAN_MODEL      = os.getenv("LIBRARIAN_MODEL",      PRIMARY_MODEL)
RESEARCHER_MODEL     = os.getenv("RESEARCHER_MODEL",     "qwen3:14b")
ANALYST_MODEL        = os.getenv("ANALYST_MODEL",        "qwen3:14b")
VERIFIER_MODEL       = os.getenv("VERIFIER_MODEL",       "qwen3:14b")

# Swarm architect runs a *reasoning* model (design/planning), decoupled from
# ARCHITECT_MODEL which is the MarsRL code-solver default.  Defaults to the
# coordinator's model so the planning phase (coordinator + architect) shares a
# single resident model load — no GPU swap between decompose and design.
SWARM_ARCHITECT_MODEL = os.getenv("SWARM_ARCHITECT_MODEL", COORDINATOR_MODEL)

# ---------------------------------------------------------------------------
# ExpertiseTemplate Database (swarm schema in langfuse DB)
# ---------------------------------------------------------------------------
# Historical: the stores that used this now open their SQLite file (the value is ignored). Kept so call sites need no change.
TEMPLATE_DB_URL      = os.getenv("TEMPLATE_DB_URL") or ""


# ---------------------------------------------------------------------------
# Swarm Planning & Solving Limits
# ---------------------------------------------------------------------------
# These control the maximum iterations and/or time (in seconds) for planning and solving phases.
# Set to 0 for unlimited. Both can be set; the phase will stop at whichever comes first.
PLANNING_MAX_ITER = int(os.getenv("PLANNING_MAX_ITER", "0"))  # 0 = unlimited
PLANNING_MAX_TIME = int(os.getenv("PLANNING_MAX_TIME", "0"))  # seconds, 0 = unlimited
SOLVING_MAX_ITER = int(os.getenv("SOLVING_MAX_ITER", "2"))    # default 2 for MarsRL
SOLVING_MAX_TIME = int(os.getenv("SOLVING_MAX_TIME", "0"))    # seconds, 0 = unlimited

# ---------------------------------------------------------------------------
# Training Pipeline Configuration
# ---------------------------------------------------------------------------
TRAINING_OUTPUT_DIR          = os.getenv("TRAINING_OUTPUT_DIR",          "/workspace/training_output")
TRAINING_DATASET_DIR         = os.getenv("TRAINING_DATASET_DIR",         "/workspace/training_data")
TRAINING_BASE_SOLVER         = os.getenv("TRAINING_BASE_SOLVER",         "Qwen/Qwen2.5-Coder-7B-Instruct")
TRAINING_BASE_ROUTER         = os.getenv("TRAINING_BASE_ROUTER",         "nvidia/Nemotron-Mini-4B-Instruct")
TRAINING_LORA_RANK           = int(os.getenv("TRAINING_LORA_RANK",       "64"))
TRAINING_LORA_ALPHA          = int(os.getenv("TRAINING_LORA_ALPHA",      "128"))
TRAINING_BATCH_SIZE          = int(os.getenv("TRAINING_BATCH_SIZE",      "2"))
TRAINING_GRADIENT_ACCUMULATION = int(os.getenv("TRAINING_GRADIENT_ACCUMULATION", "4"))
# TRAINING_NUM_EPOCHS, TRAINING_LEARNING_RATE, TRAINING_MAX_SEQ_LEN defined below (near TRAINING_WINDOW_*)

# Maps archetype name → grpo_trainer config.
# "target" must match grpo_trainer.py --target choices: "solver" | "router".
ARCHETYPE_TRAINING_CONFIGS: dict[str, dict] = {
    "coder": {
        "base_model": TRAINING_BASE_SOLVER,
        "target": "solver",
        "description": "Code quality and reasoning specialist (Qwen2.5-Coder)",
    },
    "coordinator": {
        "base_model": TRAINING_BASE_SOLVER,
        "target": "solver",
        "description": "Multi-agent coordination and planning",
    },
    "researcher": {
        "base_model": TRAINING_BASE_SOLVER,
        "target": "solver",
        "description": "Deep research and document analysis",
    },
    "router": {
        "base_model": TRAINING_BASE_ROUTER,
        "target": "router",
        "description": "Semantic routing and intent classification (Nemotron-Mini)",
    },
}

# ---------------------------------------------------------------------------
# Context Window Management
# ---------------------------------------------------------------------------
CONTEXT_WINDOWS: dict[str, int] = {
    # Gemma
    "gemma4:31b": 32768,
    "gemma4:26b": 16384,  # measured fit on Lovelace 2x16 GB, 2026-10-29
    # Qwen3 family
    "qwen3-coder:30b": 32768,
    "qwen3.6:27b": 32768,
    "qwen3.8:27b": 32768,
    "qwen3.5:9b": 16384,
    "qwen3:14b": 16384,
    "qwen3:8b": 16384,
    # Qwen2.5 family
    "qwen2.5-coder:14b": 16384,
    "qwen2.5-coder:14b-instruct-q4_k_m": 16384,
    "qwen2.5-coder:7b": 8192,
    # Reasoning / other
    "phi4-reasoning:14b": 16384,
    "deepseek-r1:32b": 32768,
    "minicpm-v:latest": 8192,
    "llama3.2:3b": 8192,
    "default": 8192,
}
COMPACT_AUTO_THRESHOLD = 0.95


def get_ollama_options(model_name: str, **extra) -> dict:
    """Return Ollama API options with the per-model context window from CONTEXT_WINDOWS."""
    ctx = CONTEXT_WINDOWS.get(model_name, CONTEXT_WINDOWS["default"])
    return {"num_ctx": ctx, **extra}

# ---------------------------------------------------------------------------
# LLM Provider Configuration (multi-provider BYOK support)
# Local Ollama models are free for all users. External providers
# (Anthropic, GitHub Models, Gemini) require per-user connected keys.
# ---------------------------------------------------------------------------
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "ollama")          # default local provider
ANTHROPIC_API_KEY  = os.getenv("ANTHROPIC_API_KEY", "")
ANTHROPIC_MODEL    = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-6-20250514")
MCP_BRIDGE_ENABLED = os.getenv("MCP_BRIDGE_ENABLED", "false")
MCP_SERVER_NAME    = os.getenv("MCP_SERVER_NAME", "home-ai-lab")
MCP_BASE_URL       = os.getenv("MCP_BASE_URL", f"http://{HOPPER_IP}:8000")

# ---------------------------------------------------------------------------
# Skills & Tools Configuration (Phase 4)
# ---------------------------------------------------------------------------
SKILLS_ENABLED         = os.getenv("SKILLS_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BROWSER_MAX_CONTENT_BYTES = int(os.getenv("BROWSER_MAX_CONTENT_BYTES", str(512 * 1024)))
BROWSER_TIMEOUT        = int(os.getenv("BROWSER_TIMEOUT", "15"))
BROWSER_DOMAIN_ALLOWLIST = os.getenv("BROWSER_DOMAIN_ALLOWLIST", "")
BASH_CLASSIFIER_ENABLED = os.getenv("BASH_CLASSIFIER_ENABLED", "true").lower() in {"1", "true", "yes", "on"}

# ---------------------------------------------------------------------------
# GitHub OAuth — Device Flow (Phase 1C)
# ---------------------------------------------------------------------------
GITHUB_OAUTH_CLIENT_ID = os.getenv("GITHUB_OAUTH_CLIENT_ID", "")
# 32-byte Fernet key (base64url). Generate: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
TOKEN_ENCRYPTION_KEY   = os.getenv("TOKEN_ENCRYPTION_KEY", "")

# ---------------------------------------------------------------------------
# Remote & Multi-Node Configuration (Phase 5)
# ---------------------------------------------------------------------------
SSH_DEFAULT_TIMEOUT    = int(os.getenv("SSH_DEFAULT_TIMEOUT", "60"))
SSH_CONNECT_TIMEOUT    = int(os.getenv("SSH_CONNECT_TIMEOUT", "10"))
SSH_KEY_PATH           = os.getenv("SSH_KEY_PATH", os.path.expanduser("~/.ssh/id_ed25519"))
SSH_USER               = os.getenv("SSH_USER", "misterobots")
BRIDGE_ENABLED         = os.getenv("BRIDGE_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BRIDGE_TIMEOUT         = int(os.getenv("BRIDGE_TIMEOUT", "30"))
DAEMON_MAX_WORKERS     = int(os.getenv("DAEMON_MAX_WORKERS", "20"))
DAEMON_ENABLED         = os.getenv("DAEMON_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
TRIGGER_ENABLED        = os.getenv("TRIGGER_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
TRIGGER_TICK_INTERVAL  = int(os.getenv("TRIGGER_TICK_INTERVAL", "15"))
WORKFLOW_STATE_DIR     = os.getenv("WORKFLOW_STATE_DIR", "/workspace/workflow_state")

# ---------------------------------------------------------------------------
# OpenClaude gRPC Configuration (Phase 6)
# ---------------------------------------------------------------------------
GRPC_SERVER_HOST       = os.getenv("GRPC_SERVER_HOST", TURING_IP)
GRPC_SERVER_PORT       = int(os.getenv("GRPC_SERVER_PORT", "50051"))
GRPC_GATEWAY_ENABLED   = os.getenv("GRPC_GATEWAY_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
GRPC_TIMEOUT           = int(os.getenv("GRPC_TIMEOUT", "120"))
GRPC_MAX_WORKERS       = int(os.getenv("GRPC_MAX_WORKERS", "4"))
GRPC_AUTH_ENABLED      = os.getenv("GRPC_AUTH_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
GRPC_AUTH_CACHE_TTL    = int(os.getenv("GRPC_AUTH_CACHE_TTL", "300"))

# Subscription-required models — users must connect their own API key to use these.
# Admin fallback: if ANTHROPIC_API_KEY env var is set, admins can still use it.
ADMIN_ONLY_MODELS: set[str] = {
    "claude-opus-4-20250514",
    "claude-sonnet-4-6-20250514",
    "claude-haiku-3-5-20241022",
}

# Models that any user can access if they have a connected provider key
SUBSCRIPTION_MODELS: dict[str, str] = {
    # model_id -> provider name (matches provider_keys.PROVIDERS)
    "claude-opus-4-20250514":      "anthropic",
    "claude-sonnet-4-6-20250514":   "anthropic",
    "claude-haiku-3-5-20241022":    "anthropic",
    "gemini-2.0-flash":             "google",
    "gemini-2.0-pro":               "google",
}

TRAINING_LEARNING_RATE       = float(os.getenv("TRAINING_LEARNING_RATE", "2e-5"))
TRAINING_NUM_EPOCHS          = int(os.getenv("TRAINING_NUM_EPOCHS",      "3"))
TRAINING_MAX_SEQ_LEN         = int(os.getenv("TRAINING_MAX_SEQ_LEN",    "8192"))
TRAINING_WINDOW_START        = int(os.getenv("TRAINING_WINDOW_START",    "2"))   # hour
TRAINING_WINDOW_END          = int(os.getenv("TRAINING_WINDOW_END",      "6"))   # hour
