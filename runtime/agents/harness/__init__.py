"""External agent harnesses (plans H1–H3): team members run by Claude Code or Codex inside a hardened container.

Every rule here comes from docs/specs/EXTERNAL_HARNESS_GUARDRAILS.md (H0, approved 2026-11-20). Module map:

  policy     pinned versions, caps, egress allowlists, sensitive paths (one place for the numbers)
  argv       the fixed command line per runtime and Memex permission mode (C5)
  container  hardened run arguments, worktree and read-only mounts, the secret file, egress network (C2-C4, C6, C8, C15)
  egress     the default-deny CONNECT proxy the harness network goes through (C8)
  stream     stream-json -> Memex progress events, redaction, automated label, turn/spend counting (C7, C10, C13)
  runner     the process lifecycle: deadline, silence, caps, SIGTERM -> SIGKILL -> container removal (C9, C10)
  approval   the permission-prompt relay: only the user answers; timeout or error is deny (C11)
  review     flags diffs that touch instruction, config or CI files (C13)
  consent    per-provider consent before first use (C14)
"""
