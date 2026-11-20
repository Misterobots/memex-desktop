# Architecture

Memex Desktop is three cooperating pieces in one repository.

```
┌──────────────── Electron app (electron/) ────────────────┐
│  main process: windows, IPC, secrets, sandbox setup,     │
│  CLI bridge, runtime supervisor                          │
│  ┌──────────── renderer (src/, React) ───────────┐       │
│  │ Chat, Code, Agents, Settings, Help …          │       │
│  └───────────────────────────────────────────────┘       │
└──────────┬────────────────────────────┬──────────────────┘
           │ HTTP on 127.0.0.1           │ podman API over mutual TLS
┌──────────▼───────────┐      ┌─────────▼──────────────────────┐
│ Python runtime        │      │ Sandbox (WSL 2 + podman)       │
│ (runtime/agents/)     │─────▶│ one container per Code session │
│ FastAPI, coordinator, │      │ harness containers for Claude  │
│ work items, specs,    │      │ Code / Codex members           │
│ lessons, experts      │      └────────────────────────────────┘
└──────────┬───────────┘
           │
   models: Ollama (local / LAN), cloud providers
```

## The Electron app

- `electron/main.ts` starts the app; `ipc-handlers.ts` is the bridge to the renderer, which never holds a general credential.
- `electron/sandbox-*.ts` sets up WSL 2, the container engine and the sandbox images; `sandbox-pure.ts` holds the pinned image definitions.
- `electron/cli-bridge.ts` serves the `memex` CLI on a loopback port with its own key.
- `electron/managed-harness.ts` and `harness-supervisor*.ts` launch and supervise the Python runtime.

## The renderer

React + Zustand in `src/`. Views are in `src/components/views/`, shared state in `src/lib/store.ts`, and calls to the runtime go through small clients in `src/lib/*-api.ts`.

## The Python runtime

`runtime/agents/main.py` is a FastAPI app. The main areas:

| Folder | What it does |
|---|---|
| `coordination/` | The coordinator (`orchestrator.py`), worker execution, workflows, watchdogs, peer policy, lessons, experts, judgment. |
| `dev_harness/` | The single-agent coding loop, its tools and permission gate. |
| `specs/` | Loading, validating and resolving agent and team specs. |
| `modules/` | Discovering the modules that ship specs. |
| `work_items/` | The durable work-item store and its projections. |
| `harness/` | Running Claude Code and Codex members in hardened containers. |
| `prompts/` | Role contracts and shared prompt text. |
| `memex_memory/` | The memory service (lessons, memories). |

## How a run flows

1. You send a message; the renderer posts it to the runtime with the mode's flags.
2. The coordinator resolves the mode and its **team** from the specs.
3. If the team has a [workflow](workflows.md), it runs the steps. Otherwise it decomposes the task, runs research and implementation workers, synthesises, and verifies.
4. Workers run in the session's sandbox container. Each piece of work is a **work item**; each worker ends with a return block.
5. A passing verification becomes a **proof candidate** that you (or a judge agent) accept or reject.
6. Lessons are written at the end and at notable moments.

## Design documents

The detailed specs live next to this wiki in `docs/specs/`:

- `AGENT_TEAM_SPEC.md`: the agent and team file format.
- `MODULES.md`: modules.
- `WORK_ITEMS.md`: the work-item model.
- `MCP_BRIDGE.md`: the CLI and MCP bridge.
- `EXTERNAL_HARNESS_GUARDRAILS.md`: running Claude Code and Codex safely.

The overall plan is `docs/AGENT_PLATFORM_EXECUTION_PLAN.md`.
