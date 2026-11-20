"""The numbers and lists the harness guardrails depend on (H0 sections 3-9), in one place."""
from __future__ import annotations

RUNTIMES = ("memex", "claude-code", "codex")
EXTERNAL = ("claude-code", "codex")

# C1: exact CLI versions in the harness image layer (checked against npm on 2026-11-20).
PINNED = {"claude-code": ("@anthropic-ai/claude-code", "2.1.329"), "codex": ("@openai/codex", "0.171.0")}
HARNESS_IMAGE = "localhost/memex/harness:claude-2.1.329-codex-0.171.0"   # built by electron/sandbox-setup.ts

PROVIDER = {"claude-code": "anthropic", "codex": "openai"}
CREDENTIAL_KEY = {"claude-code": "harness:claude-code", "codex": "harness:codex"}

# Decision 4 (approved): caps per run.
DEFAULT_MAX_TURNS = 30
DEFAULT_BUDGET_USD = 2.0
DEFAULT_WALL_CLOCK_S = 30 * 60
SILENCE_TIMEOUT_S = 10 * 60          # no stream output; an approval wait doesn't count
KILL_GRACE_S = 10

# Rough USD per million tokens (input, output), for the running estimate. The provider's own cap is the hard stop.
PRICES = {
    "anthropic": (3.0, 15.0),
    "openai": (2.5, 10.0),
}

# C8: default-deny egress. Telemetry hosts are not allowed; telemetry is switched off by env instead.
EGRESS_ALLOW = {
    "claude-code": ("api.anthropic.com",),
    "codex": ("api.openai.com",),
}
TELEMETRY_OFF_ENV = {
    "claude-code": {"DISABLE_TELEMETRY": "1", "DISABLE_ERROR_REPORTING": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                    "DISABLE_AUTOUPDATER": "1"},
    "codex": {"CODEX_DISABLE_TELEMETRY": "1"},
}

# C4/§7: paths inside the workspace that are mounted read-only and flagged in review when changed.
READ_ONLY_PATHS = (".git", ".claude", ".codex", "CLAUDE.md", "AGENTS.md", ".mcp.json")
SENSITIVE_PREFIXES = ("AGENTS.md", "CLAUDE.md", ".claude/", ".codex/", ".github/workflows/", ".git/", ".mcp.json")

# C2: container limits.
PIDS_LIMIT = 512
MEM_LIMIT = "4g"
NANO_CPUS = 2_000_000_000

HARNESS_LABEL = "memex.harness"
HARNESS_NETWORK = "memex-harness"        # internal: no route out except the egress proxy
EGRESS_PROXY_NAME = "memex-harness-egress"
EGRESS_PROXY_PORT = 3128
SECRET_MOUNT = "/run/memex-secret"
