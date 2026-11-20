# Claude Code and Codex members

A team member can run on **Claude Code** (Anthropic) or **Codex** (OpenAI) instead of Memex's own agent. Memex still runs the team: it hands that member its step, and the external agent does the work inside Memex's sandbox.

> **Status:** this is new. It needs a one-time image build (below), and Memex's containment tests for it haven't been run on a real container yet.

## Before you start

1. **Settings > External agents.**
2. Save an **API key** for the provider you want. The field is write-only: once saved, the key can't be shown again, only deleted. Usage is billed to that key.
3. **Build the harness image** (once). It adds pinned versions of both CLIs to the sandbox image and checks each download's checksum. This needs the sandbox to be set up.

Until the image is built, a member set to Claude Code or Codex doesn't start, and its run says why.

## Choosing it for a member

In **Agents > Teams**, set the member's **Runs on** to Claude Code or Codex. The first time, Memex asks for your consent and tells you what the provider will see (the code it works on). **Don't allow** keeps the member on Memex. You can **Revoke consent** in Settings > External agents at any time; the next pick asks again.

## How it's contained

- It works in a **git worktree of your project** inside a container, never in your project folder directly, and can't see your home folder.
- Files that steer agents (`.git`, `.claude`, `.codex`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`) are **read-only** to it.
- **Network** is limited to its provider's API (`api.anthropic.com` or `api.openai.com`). Everything else is blocked. Telemetry is switched off.
- **Caps per run:** 30 turns, US$2 and 30 minutes by default. To change them for one member, set `harness:` on that member in the team's YAML file (`max_turns`, `budget_usd`, `wall_clock_min`, and optionally `model`); the team editor doesn't show these yet. A run that hits a cap stops and is never marked completed.
- It doesn't ask you for permission per edit; instead its changes come back as a **diff for you to review**. Changes to sensitive paths (agent instructions, CI workflows) are flagged.
- If a run is stopped, the container is stopped and removed. Leftovers are cleaned up when Memex starts.

The full design, and the decisions behind it, are in `docs/specs/EXTERNAL_HARNESS_GUARDRAILS.md`.
