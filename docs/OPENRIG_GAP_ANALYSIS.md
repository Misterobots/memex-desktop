# OpenRig vs Memex Desktop — Gap Analysis

*2026-11-17. Sources: openrig.dev/docs (v0.7.17), github.com/mvschwarz/openrig (main), and a medium-depth survey of this repo at f7345bff. The OpenRig spec pages (/specs/*) and generated references weren't read, so spec-level detail is partial.*

## 1. OpenRig in one page

**What it is:** a TypeScript monorepo (Apache-2.0, about 8.9k stars). It has a local **daemon** (Hono on 127.0.0.1:7433, SQLite WAL at `~/.openrig/openrig.sqlite`), a **`rig` CLI** (about 87 commands, all with `--json`), a **TUI**, an **MCP server** (`rig mcp serve`, about 18 tools) and a web UI that is in maintenance mode. It doesn't run models itself. It **orchestrates existing harnesses** (Claude Code, Codex, Pi/OMP, plain terminal), running each one in its own **tmux** session.

**Core model:**
- **Rig**: a team, declared in YAML (`RigSpec v0.2`): `pods → members` (`agent_ref`, `runtime`, `cwd`, `model`, `effort`, `restore_policy`, permissions), plus `edges` (`delegates_to`, `spawned_by`, `can_observe`, `collaborates_with`, `escalates_to`), `env`, `services` (Docker Compose), `permission_policy` and `culture_file`.
- **Seat**: a durable, addressable role (`dev-impl@my-rig`) that outlives any single conversation.
- **Kernel**: a built-in operator/advisor rig that recommends and launches teams.
- **Live topology edits**: `rig grow|shrink|add|remove|launch` and `seat set-runtime|set-model`. Unmanaged tmux sessions can be brought in with `discover --draft` and `adopt --bind`.

**Coordination:**
- `rig send` / `broadcast` / `chatroom` for talk, and a **durable queue** (`queue create|claim|handoff|block --on|--wake-after|resolve`) for work. Each closure needs a reason (`handed_off_to`, `denied`, `superseded`, and so on).
- **Workflows**: Markdown specs with steps, the seat for each, and transitions. Commands are `validate|run|trace|revise|resume`.
- **Watchdogs**: scheduled wake-ups, which can also fire on a context-size threshold.
- **Streams**: intake for things worth noting before anyone acts.

**Continuity:** `down --snapshot` / `up --existing` (each seat comes back as resumed, rebuilt or fresh). Other pieces:
- **Managed compaction**: the agent writes a restore map, then `/compact` runs at a quiet moment.
- **Handover**: the outgoing agent writes a recap for its replacement.
- **Refocus**: points an agent back at its goal after compaction or about 300k tokens.
- Per-seat `LEARNED.md`, agent images and restore packets.

**Work tree:** `project → mission → slice`, each with `SPEC.md`, `PROGRESS.md` and `PROOF.md`. `rig proof add` / `judge`: **a passing test isn't acceptance; a judgment is**.

**Safety:**
- Named permission policies (`locked`, `standard`, `open`, `yolo`, `auto`, or a custom Markdown file).
- A typing guard and a terminal policy that limit what peer agents can do to a seat.
- A send never answers another agent's permission prompt.
- Previews before changes (`--plan`, `--dry-run`, `--confirm`).
- Status is honest: "unknown" is shown as unknown, and partial startups are reported.

**Weaknesses:** no native Windows support (it needs tmux, so WSL2 only), no model routing or local LLMs of its own, no sandbox (it relies on each harness's permissions), it overwrites `~/.claude.json` / `CLAUDE.md` without guaranteeing a rollback, and the web UI is frozen.

## 2. Philosophy contrast

| Axis | OpenRig | Memex Desktop |
|---|---|---|
| Unit of work | A long-lived **team of seats** | A **run** (a turn or a coordinated pipeline) |
| Agent engine | Delegates to external harnesses | Owns its loop (`dev_harness/loop.py`) and its providers |
| Topology | Declarative YAML, editable live | Hardcoded phases (`coordination/orchestrator.py`) and personas (`pioneers.py`) |
| Inter-agent channel | Typing into terminals plus a durable queue | In-process ThreadPool workers with session events |
| Primary UI | CLI/TUI, with `--json` everywhere | Electron GUI |
| Platform | macOS/Linux/WSL2 | Windows-first (WSL2 Podman sandbox) |
| Isolation | Harness permission modes | App-owned sandbox with mTLS, worktrees and a workspace firewall |
| Models | Whatever each harness uses | Multi-provider routing with Ollama/llama.cpp and role slots |

The two overlap less than it looks. OpenRig is a **control plane for agents**; Memex is an **agent runtime plus GUI**. The useful gaps are the control-plane ideas Memex lacks. Memex should keep its runtime strengths and not copy tmux.

## 3. Where Memex is already ahead (keep)

- **Isolation:** one disposable Podman container per run, mTLS, worktrees, `workspace-firewall.ts`, and `install_guard`. OpenRig has nothing comparable.
- **Model routing:** `routing-config.ts` slots, local engines, GPU lanes and a semantic router.
- **Built-in reasoning patterns:** Gauntlet's critic/repair loop, Collective debate, the Lamport coordinator's verify phase, and the MarsRL loop.
- **Memory depth:** mempalace, embeddings and session summaries, compared with OpenRig's flat `LEARNED.md` and transcripts.
- **Native Windows and a GUI:** AgentGraph, RunInspector, PioneersView and SteeringCard.
- **Memex as an MCP server and MCP client**, plus Langfuse tracing.

## 4. Gaps, ranked

Priority: **P0** = high leverage and fits Memex's direction; **P2** = optional.

### G1 — No declarative team or topology spec (P0)
Personas, roles and phases are Python constants (`WORKER_PIONEERS`, `teams.py`, `orchestrator.py` phases). Users can't define, share or version a team.

**How to close it:** add `TeamSpec` YAML in `.memex/teams/*.yaml` and `%APPDATA%/Memex/teams/`:
```yaml
version: 1
name: gauntlet-default
members:
  - id: builder   ; persona: brooks   ; role: coder    ; routing_slot: code
  - id: critic    ; persona: liskov   ; role: verifier ; routing_slot: collective.critic
edges: [{from: builder, to: critic, kind: reviewed_by}]
loop: {kind: gauntlet, max_rounds: 4, pass_bar: 0.8}
permission_policy: standard
```
- Load and validate it in `runtime/agents/coordination/team_spec.py`, starting from the existing `team_builder.py` `VALID_ROLES`.
- Re-express the current Code, Collective and Gauntlet modes as **built-in specs**, so behaviour doesn't change, and have `resolve_mode()` map each mode to a spec.
- Add a `--plan`-style preview in the UI that shows the resolved graph in AgentGraph before the run.

### G2 — No durable task queue or handoff semantics (P0)
Worker state lives in memory (`CoordinatorSession`). `task_queue.py` and the checkpoints don't give addressable tasks that survive a restart, compaction or a worker swap.

**How to close it:** add a `work_items` table in the runtime's existing local store (SQLite via `memex_db/pg.py`) with `id, run_id, destination_role, state, body, blocked_on, wake_after, closure_reason, transitions[]`.
- Executor workers **claim** an item and **hand it off** to the next role. They don't return values inline.
- Require a closure reason: `done | handed_off | denied | superseded | escalated`.
- Recovery then becomes "re-claim the open items", which simplifies `recovery.py` and `failure_ladder.py`.
- Show the items in RunInspectorPanel as a list with their transitions.

### G3 — Run-scoped agents instead of persistent seats (P1)
Every coordinated run rebuilds its workers from scratch, and nothing carries learned context per role.

**How to close it:** add an optional **persistent team** mode, where a spec instance stays alive across turns. Each member has its own conversation history (`dev_sessions/store.py`) and a `LEARNED.md`-style lessons record in mempalace, keyed by `team/member`. Wire this into the MarsRL reward signal: a stuck detection writes a lesson.

### G4 — No managed compaction, handover or refocus (P1)
`conversation_compaction.py` exists, but there is no restore-map protocol and no way to swap an agent mid-run.

**How to close it:**
- (a) Before compacting, ask the agent for a structured restore map: goal, open items, decisions and file pointers. Compact, then re-inject the map.
- (b) Add a **refocus** injection through `steering.py` after compaction or above a token threshold.
- (c) Add **handover**: the outgoing worker writes a recap, and a fresh worker (possibly on another model slot) continues on the same work item from G2.

### G5 — No scriptable control surface: CLI, JSON or MCP control tools (P1)
Memex can only be driven through the GUI. Agents can't run Memex, and neither can CI or other tools. Memex's MCP server exposes capabilities but not run control.

**How to close it:**
- Add a thin `memex` CLI (Node, in `package.json` `bin`) that talks to the runtime's existing local API: `memex run --team <spec> "<goal>" --json`, `memex runs ls|show|steer|abort`, and `memex queue ls`.
- Add matching MCP tools: `memex_run_start`, `memex_run_status`, `memex_steer`, `memex_queue_*`.
- Respect the existing note in memory: the CLI must not launch the MSIX app itself (encryption identity); it only connects to an already-running runtime.

### G6 — No evidence-gated acceptance (P1)
Gauntlet scores against a quality bar and Verify runs a worker, but nothing **records proof** tied to a commit, and there is no human or judge acceptance step.

**How to close it:** add a `proofs` record per work item or run with `artifact_type, verdict, candidate_sha, evidence_path, judged_by`. Gauntlet's pass becomes a *candidate*, and acceptance is a separate judge action (user click or judge agent) that appears in SessionSummary. Optionally write a `PROOF.md` into the worktree.

### G7 — No orchestration of external harnesses (P1)
OpenRig's big trick is running Claude Code and Codex as team members. Memex can only use its own loop.

**How to close it:** add a `runtime: claude-code | codex | memex` field per member in TeamSpec.
- Run external CLIs headless inside the sandbox container (`claude -p --output-format stream-json`, `codex exec --json`), with a PTY fallback through `terminal-session.ts`.
- Adapt their event streams into Memex progress events, so AgentGraph and ToolTerminal work unchanged.
- This turns Memex into a control plane *and* a runtime, keeping its sandbox advantage over OpenRig.

### G8 — Fixed pipelines, no workflow specs (P2)
Decompose → Research → Synthesize → Implement → Verify is hardwired.

**How to close it:** after G1/G2, add a `workflow:` section to TeamSpec: steps, the member for each, and transitions on `pass | fail | handoff`. Execute it as a small state machine over work items, with `validate`, `trace` and `resume` support. Express the built-in modes as workflows, as a test of the design.

### G9 — No scheduled wake-ups or watchdogs (P2)
`src/components/scheduled` exists, but nothing wakes an agent on a timer or a condition mid-run (stalled worker, context threshold).

**How to close it:** add a watchdog service in the runtime that fires steering messages or refocus on an interval, on `context_bytes > N`, or when a work item has had no progress for N minutes. Surface it in `ops_dashboard.py`.

### G10 — Peer-interaction policy (P2)
There are no explicit rules for what one worker may do to another, and no "never auto-answer an approval" guarantee across agents.

**How to close it:** add per-member `peer_policy` values (`no-intervention | advise | full`) to TeamSpec, enforced in the executor. Assert in `approval_service.py` that approvals originate only from the user's channel, never from worker output.

### G11 — Honest-status and preview discipline (P2, cheap)
**How to close it:**
- Use explicit `unknown` and `partial` states in `session.py` worker states and in LiveActivity, never an inferred "idle".
- Show a preview of any run-config change before it is applied.
- Record a `reason` on every run state transition.

### G12 — Team and context sharing (P2)
**How to close it:** use a `.memexteam` bundle (TeamSpec, personas, skills and context pack) for import and export. Reuse the skill-approval flow (`skill-approval-store.ts`) to gate imported content.

## 5. Things deliberately *not* to copy
- **tmux and terminal-typing as the transport.** Memex's typed events and node-pty are more reliable and work on Windows.
- **Writing into the user's global `~/.claude.json` / `CLAUDE.md`** without a rollback.
- **Broad default permissions on the kernel.** Memex's sandbox-first stance is better.

## 6. Roadmap

| Phase | Gaps | Outcome |
|---|---|---|
| 1 — Foundations | G1, G2, G11 | Modes become built-in TeamSpecs; durable work items; honest states. No change visible to users except the preview. |
| 2 — Continuity | G4, G3, G6 | Restore-map compaction, handover and refocus; persistent teams with per-member lessons; proof plus judge acceptance. |
| 3 — Control plane | G5, G7 | `memex` CLI and MCP run-control tools; Claude Code and Codex as sandboxed members. |
| 4 — Composition | G8, G9, G10, G12 | Workflow specs, watchdogs, peer policies, shareable team bundles. |

**Start with** G1 + G2. Almost every other gap (handover, proofs, workflows, watchdogs, external harnesses) needs addressable members and durable work items first.
