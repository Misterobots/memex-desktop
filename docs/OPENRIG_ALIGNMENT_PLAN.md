# OpenRig Alignment Plan

*2026-11-17. Builds on [OPENRIG_GAP_ANALYSIS.md](OPENRIG_GAP_ANALYSIS.md); the user's decisions are folded in. The agent-behavior follow-up is in [AGENT_BEHAVIOR_GAP_ANALYSIS.md](AGENT_BEHAVIOR_GAP_ANALYSIS.md).*

## Decisions

| # | Gap | Decision | Status |
|---|---|---|---|
| 1 | Declarative team spec | **Merge it with Agent Builder.** Agent Builder becomes the editor for the team and agent spec, not a separate system. | Approved, needs design |
| 2 | Durable work items | **Explore the options first.** Memex has already tried several trackers (inventory below). | Exploration |
| 3 | Persistent members and lessons | Lessons are stored per member **through Agent Builder**, with mempalace and graphify supplying the memory, guidance and code context, so lesson quality matches the rest of Memex. | Approved |
| 4 | Managed compaction, handover, refocus | Major gap. | Approved |
| 5 | CLI, JSON and MCP run control | Attach to a running runtime only, never launch the app. See the finding below. | Approved |
| 6 | Evidence-gated acceptance (proof and judge) | Major gap. | Approved |
| 7 | External harnesses (Claude Code, Codex) as members | **Review the guardrails before building.** | Gated on review |
| 8 | Workflows, watchdogs, peer policy, honest status, bundles | Approved. | Approved |

## 1. Agent Builder ⇄ TeamSpec alignment

**What exists today. These pieces don't connect:**
- **Loadout / Deck** (renderer and Electron): `src/components/views/LoadoutView.tsx`, `src/components/views/LoadoutApply.tsx`, `src/components/views/AgentsView.tsx`, `src/lib/deck-format.ts` (`AgentBuild`), and `electron/deck-store.ts` (one JSON file per build in `userData/deck/`).
  - Its only real effects are on **global** settings: routing, Ollama pulls and skill installs.
  - `intent` and `persona` are stored but nothing reads them.
  - Deploying a build into a seat ("C2") is explicitly unbuilt.
- **Team Builder** (runtime): `runtime/agents/team_builder.py` maps roles to models in `team_config.json`. The orchestrator uses it only to choose models.
- **Hardcoded roles:** `_ROLE_SYSTEM` in `coordination/devharness_worker.py:88`, `WORKER_PIONEERS` in `coordination/pioneers.py`, and the phase list in `orchestrator.py`.

**Target:** one model shared by both sides.
- **AgentSpec** = an `AgentBuild`, extended with:
  - `role`, `guidance` (a role.md-style working contract)
  - `skills[]` (attached per agent, not installed globally)
  - `routing_slot` or a pinned model
  - `permission_policy`
  - `memory` (a mempalace namespace)
  - `context` (graphify scope)
- **TeamSpec** = members (AgentSpec references) + edges + loop/workflow + `culture`.
- **Built-in specs:** Code, Collective and Gauntlet re-expressed as shipped TeamSpecs. `_ROLE_SYSTEM` and the Pioneers become default AgentSpecs, so the factory defaults are what you edit.
- **The runtime reads the specs.** The deck store moves to (or syncs with) a location the runtime can read. `team_builder.py` becomes a reader of AgentSpec `model` fields instead of its own JSON.
- **Deploy (C2)** = bind an AgentSpec to a member slot in a TeamSpec instance.

**Cleanup:**
- Pick one store for builds. Retire the separate role→model JSON in `team_builder.py`, or fold it into the specs.
- Agent Builder edits per-agent skills and guidance, and only touches global settings when the user explicitly asks.

## 2. Work-item tracking: option exploration

**Inventory of what has been tried:**

| Mechanism | Status | Keep or retire |
|---|---|---|
| `swarm_run_store` / `_repo_` / `_local_` / `_event_store` (local SQLite via the `memex_db/pg.py` shim) | Live; backs the Tasks board and mobile | Best base: durable, owner-scoped, has events |
| `coordination/checkpoint_store.py` (JSON) | Live; recovery documents | Keep for recovery; link it to work items |
| `electron/gauntlet-handoff-store.ts` (JSONL) | Live; resume handoff packets | Fold into work items (a handoff is a transition) |
| `TodoWrite` / `Task` (`dev_harness/tool_defs.py`) | Live; in-turn todos and delegation | Keep as **turn-local** scratch; not the durable record |
| `coordination/task_queue.py` | Narrowed to a live_repo lock | Rename to what it is (a lock) |
| `workflow_engine.py` | Effectively dead | Mine for ideas for G8, then delete |
| `inject_task.py` (Redis) | Live as a cross-process CLI (used by a test) | Keep; not a work tracker |

**Options to evaluate:**
- **A. Extend swarm_run_store.** Add a `work_items` child table (claim, handoff, block, closure_reason, transitions) to the existing stores. *Pros:* the Tasks board, mobile and events already work, and the store is local SQLite, so it is always available.
- **B. Repo-local work tree** (OpenRig-style `missions/slices/*.md` in the workspace). *Pros:* human-readable, versioned with the code, and graphify can index it. *Cons:* concurrency and querying are weak.
- **C. Hybrid (recommended to prototype).** The local store is the source of truth for state and transitions. A Markdown projection (`SPEC.md`, `PROGRESS.md`, `PROOF.md`) is written into the worktree for agents and humans, and graphify indexes it. TodoWrite stays turn-local, and a todo can be "promoted" into a work item.

**Exit criteria for the exploration:**
- One design doc covering the schema, the transitions, how recovery re-claims open items, and how TodoWrite, gauntlet handoffs and checkpoints map onto it.
- Delete the dead mechanisms.

## 3. Per-member lessons via Agent Builder, mempalace and graphify

Yes, this works, and it is stronger than OpenRig's flat `LEARNED.md`:
- **mempalace:** add an `agent/<agent_spec_id>` namespace next to the existing team (`coordination_id`) and project scopes in `coordination/palace.py`.
  - Lessons are written at run end, on stuck/recovery events (the MarsRL stuck detector), and on reviewer rejections.
  - They are recalled at worker start, with a token budget.
- **graphify:** today it is only served to the UI (`main.py:4410`). It should be injected as **scoped code context** per member, for example `graphify query` around the files of the work item, and kept fresh with `graphify update`.
- **Promotion:** member lessons → team culture → project guidance, done through a review step in Agent Builder. OpenRig has no promotion mechanism, so Memex can lead here.
- **Agent Builder shows** each agent's lessons (view, edit, pin, retire), so lessons are curated rather than piling up.

## 4. Managed compaction, handover and refocus
As in gap analysis G4. Content specifics (restore map, refocus questions) are in the behavior analysis, B6.

## 5. CLI, JSON and MCP run control: finding on "was it launching the app?"

**No. The configured server can't start at all.**
- `~/.claude.json` defines `memex` as stdio: Codex's bundled `node.exe` running `C:\Users\panca\.codex\memex_mcp.js`.
- **That file doesn't exist** (checked: no `.js` files in `~/.codex`). That explains this session's `memex (CONNECTION_CLOSED)` error.
- The repo's own MCP stdio entry (`runtime/agents/mcp/stdio.py`, `python -m mcp.stdio`) starts a **fresh in-process Python MCP server**. It doesn't launch Electron, and it doesn't attach to the running runtime.
  - Not yet verified: whether the tools in `mcp/server.py` call a running runtime over HTTP.

**Plan:**
- Ship a supported bridge, for example `memex mcp` in the CLI from G5. It attaches to the already-running runtime's local API (port and token discovered from a runtime lock file) and fails clearly if Memex isn't running. Never spawn.
- Fix the `~/.claude.json` entry to point at it.

## 6. Proof and judge
As in gap analysis G6.

## 7. External harnesses: guardrail review first
Before any build, write a guardrail review that covers:
- Sandbox containment of `claude -p` / `codex exec`.
- Credential handling: no host tokens in the container without consent.
- Network egress.
- How their permission modes map onto Memex policy.
- Approval relay: a Memex worker must never answer an external harness's prompt for the user (behavior analysis B4).
- Cost caps.
- Writes to the user's `~/.claude*` and `AGENTS.md` (don't).

## 8. Remaining items
G8–G12 as in the gap analysis.

## 9. Domain-expert agents (new)

**Idea:** advisory agents that any worker or the coordinator can wake and consult. They join the discussion, ask clarifying questions, and give guidance with references. They **never do direct work**.

**Closest OpenRig equivalents:** the advisor seat (factory `orch.advisor`), `rig ask <rig> "<q>" --wake`, and `can_observe` edges. OpenRig only enforces these by prompt, though ("Edges do NOT… control permissions"). Memex should enforce them in code.

**Design:**
- **AgentSpec `kind: expert`**, built in Agent Builder:
  - `domain`, `charter` (what it knows and where its expertise ends), `knowledge_sources`, `persona`, model slot.
  - The work-item store can't assign an expert work.
- **Capability boundary, enforced by the tool allowlist rather than the prompt:**
  - Allowed, all read-only: file read, grep, graphify query, mempalace recall in its domain namespace, `memex_research` / web, and docs and context packs.
  - Never: edit, write, exec, install, git, claiming work items, or answering approvals.
- **Consult protocol:** a `consult_expert(domain, question, context_refs)` tool for workers and the coordinator.
  1. The expert can ask back once or twice to understand the need, like a human expert entering the room.
  2. It returns a fixed block: `ASSESSMENT` (its read of the issue), `GUIDANCE` (recommended path plus alternatives), `REFERENCES` (file:line, docs, URLs), `RISKS / PITFALLS`, `CONFIDENCE`, and `OUTSIDE MY DOMAIN` (what it won't speak to).
- **Lifecycle:** woken on demand and kept warm for the run, so follow-ups keep context. It can join team discussions as a participant in the Collective debate without being a worker. It is retired when the run ends.
- **Memory:** a per-expert mempalace namespace for domain knowledge, and a graphify scope for project-specific context. Lessons are promoted through Agent Builder (item 3), so experts get better per project.
- **Guardrails:**
  - Guidance is advice, not an order. The asking worker still owns the decision and must cite the consult in `EVIDENCE` (behavior analysis B2 and B8).
  - Cap consults per run.
  - An expert can't approve its own advice as proof (item 6).
- **UI:** experts show in AgentGraph as observers, with consult threads visible in RunInspector.

## Sequencing
1. Agent Builder ⇄ spec model design (1) + work-item exploration (2), in parallel.
2. Build the spec runtime and built-in specs, the work-item store, and the behavior quick wins from the behavior analysis.
3. Lessons (3), compaction, handover and refocus (4), proof and judge (6).
4. CLI and MCP bridge (5), then the guardrail review → external harnesses (7).
5. G8–G12.
