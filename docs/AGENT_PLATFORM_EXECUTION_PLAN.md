# Agent Platform Execution Plan

*2026-11-17, rebased on **0.1.205** (`143e7234`), then updated on 2026-11-19 for **0.1.206–0.1.213** (through `76c686f3`). This is the task-level plan that turns [OPENRIG_ALIGNMENT_PLAN.md](OPENRIG_ALIGNMENT_PLAN.md) and [AGENT_BEHAVIOR_GAP_ANALYSIS.md](AGENT_BEHAVIOR_GAP_ANALYSIS.md) into concrete work. Background is in [OPENRIG_GAP_ANALYSIS.md](OPENRIG_GAP_ANALYSIS.md). It is written so many worker agents can execute it in parallel.*


## Status (2026-11-20, 0.1.214, branch `agentplat/wave2`)

Every task in §4 is built and committed. Nothing is pushed yet.

| M | State |
|---|---|
| M0–M8 | Done. J1 workflows also run from the orchestrator (`coordination/workflow_driver.py`); D4 specs and lessons are in global search. |
| M9 | Built (H1–H3) against the approved guardrails ([EXTERNAL_HARNESS_GUARDRAILS.md](specs/EXTERNAL_HARNESS_GUARDRAILS.md) §13). The containment suite `runtime/tests/test_harness_integration.py` has **not** run: it needs the harness image (Settings > External agents > Build the harness image). Until it is built, a member set to Claude Code or Codex fails at start with a clear error. |

Still open:
- Build the harness image and run the integration suite.
- No workflow has run end to end with a real model; the driver is covered by unit tests with a fake worker.
- Module enable/disable has no UI ([MODULES.md](specs/MODULES.md)).
- Known test failures outside this plan: 11 Python failures and 2 collection errors (missing `app` module for the MemPalace service tests), unchanged through the plan.

---

## 0. Goal

Make Memex agents **defined, accountable, continuous and consultable**:
- **Defined:** every agent and team is a spec edited in Agent Builder. Built-in modes are specs too.
- **Accountable:** work is tracked as durable work items with handoffs, and done means *judged evidence*, not "a todo was ticked".
- **Continuous:** agents survive compaction, handover and restarts without losing intent, and they learn per member through mempalace and graphify.
- **Consultable:** read-only domain experts can be woken to give guidance.
- **Well-behaved:** role contracts, structured returns, honest gaps, correct approval relay.
- **Scriptable:** a CLI and MCP bridge that attach to a running Memex and never launch it.

**Non-goals:** tmux transport. Writing into the user's global `~/.claude*` or `AGENTS.md`. Running external harnesses before the guardrail review (WS-H) is approved.

---

## 0.5 Baseline: what 0.1.205 already provides

Each item below was checked in the working tree. The tasks are adjusted to **build on these pieces, not duplicate them**.

| 0.1.205 change | Where | Effect on this plan |
|---|---|---|
| **Process verifier.** Bounded solver/verifier/corrector judgments over the recorded tool evidence (last 8 records). Returns `ProcessVerdict{decision, reason, next_action, evidence_ids}` and hashes the evidence facts to spot repeated output. | `runtime/agents/dev_harness/process_verifier.py`, wired in `dev_harness/router.py:109`, used in `loop.py:457,653` | **E2 refocus** extends this verdict instead of adding a parallel trigger. Its `correct` decision is already a drift signal. **B2/B3** use the `evidence_ids` format (real tool-call IDs) as the citation standard. |
| **Decision-model judge.** A `/v1/systemone` decision model (Nimble, Tev1, …) answers typed questions (`progress` / `correct` / `blocked`) with probabilities, so a verdict can never be malformed. It cites evidence by picking among real tool-call IDs. Opt-in through `MEMEX_JUDGE_URL` and `MEMEX_JUDGE_MODEL`; it currently runs in **shadow** mode next to the LLM verifier. | `dev_harness/decision_judge.py`, `router.py:92-104` | **F3 `judge_agent`** can use a decision model with typed accept/reject questions. **B4**: the `blocked` verdict ("needs the user") is the code-side counterpart of `BLOCKED: needs <decision>`. |
| **Judge benchmark.** Rebuilds logged verifier reviews from `harness.log` plus checkpoints in `%APPDATA%/memex-desktop/harness-data/harness.sqlite`, and measures how often candidate judge models agree. | `runtime/tools/judge_bench.py` | The evaluation harness for **F3** and for **B2** validator thresholds. It also confirms that the harness DB is local SQLite (S2). |
| **Automated-message labels.** Harness messages travel in the user role but carry a prefix: `[Automated progress review from Memex's verifier, not from the user…]` or `[Automated reminder from Memex, not from the user.]`. The main prompt tells the model they never override the user's instructions. | `dev_harness/loop.py:36-42`, `prompts/hivecode.py` | Partly closes **B8** ("messages are context, not orders") for harness messages. **B4**'s origin check can key off these labels. **B6/E2** refocus messages **must** use `_REMINDER_NOTE`. |
| **Delegation rule.** When the user assigns work to workers, the main agent launches a `Task` for each assignment, stays coordinator, owns the shared files, and doesn't quietly absorb assigned work. The `Task` tool text was rewritten to match, and approvals are requested for the agent automatically. | `prompts/hivecode.py`, `dev_harness/tool_defs.py` | **B1** contracts must keep this rule (the coordinator "Never" list includes absorbing assigned work). **B5** light path applies only when the user hasn't assigned workers. |
| **SessionSummary popover.** A header popover that shows the plan, file changes, uploads, sources and outputs, derived from events. It never reads or changes agent-panel state. Has tests. | `src/components/chat/SessionSummary.tsx` (+ `.test.tsx`) | **B3** adds a NOT CHECKED section to it. **F3** puts Accept/Reject there, but as a separate component, because the popover is read-only by design. |
| **Code tracing boundary.** `TraceSink` with a `NullTrace` default. The Langfuse exporter is opt-in through `MEMEX_TRACE_EXPORTER=langfuse`; credentials alone don't turn it on. | `dev_harness/tracing.py`, `dev_harness/telemetry/` | **B11** layer/token logging, **J4** status transitions and **G2** consults record through `TraceSink`. No new exporter. |
| **Data lives in `MEMEX_DATA_DIR`.** `memory_system.py` moved `skills_memory.json` there because the installed agents folder can be read-only. | `runtime/agents/memory_system.py` | **A0.5**: installed module folders are **read-only**. Enabled state, overlays, lessons and work items go under `MEMEX_DATA_DIR`, never into a module folder. |
| **PocketPal mobile bridge.** A narrow bridge on port 8765 with its own encrypted pairing secret. It never forwards the harness launch secret, relays approval signals to the phone, and is gated by a new `mobile_bridge` permission feature that is off by default once permissions are configured. | `electron/mobile-bridge.ts`, `user_permissions.py`, `main.py` `mobile_mode` | **I1–I3** copy this pattern: own secret, attach to the app-managed harness, never forward the launch secret. **B4**: an approval from the paired phone counts as a **user channel**. |
| **OpenAI-compatible providers for Collective roles.** `supports_provider()` replaces the hard-coded `{ollama, openrouter}` list. | `coordination/session.py`, `providers/coordination_client.py` | The **A0** `model` field accepts any provider `supports_provider` allows. Validate through that function, not a fixed list. |
| **`dev_android` removed.** | `runtime/agents/dev_android/` (deleted) | Nothing to migrate. |

### Added in 0.1.206–0.1.213

| Change (commit) | Where | Effect on this plan |
|---|---|---|
| **Parallel `Task` calls with distinct personas** (`e24a1ebb`). Task calls from one turn run concurrently, capped at `_MAX_PARALLEL_TASKS = 3`, in call order. `claim_pioneer()` hands concurrent workers of the same role different personas and `release()`s them at the end. The matching plan item advances as each task starts and finishes. | `dev_harness/loop.py`, `coordination/pioneers.py`, `dev_harness/report_summary.py` | **A0/A1**: the persona pool and the concurrency cap become spec fields (`TeamSpec.max_parallel`, AgentSpec `persona` pool), defaulting to today's values. **C2**: work items attach to this task-to-todo mapping (`_match_todo`, `_advance_plan_for_task`) instead of adding another. **G2**: an expert consult never takes one of the 3 slots, because experts do no work. |
| **Answer check reads `progress` as accept-with-evidence** (`e24a1ebb`). A final answer judged `progress` is treated as accepted with evidence; anything else is corrected. Streamed `Error:` text no longer fails a run. | `dev_harness/process_verifier.py`, `loop.py` | **F2**: this "accepted" is the verifier's internal check, not acceptance by the user. It must produce a **candidate** proof and never mark the work as judged (S3). Test for that explicitly. |
| **Steer / Queue next / Interrupt** in the composer while a run works (`5b7fd48d`). Queue next sends the message when the run ends. | composer, `src/lib/dev-steer-api.ts` | **E2/B6**: refocus goes through the same steering path, labelled as automated. **C2**: "Queue next" is a user follow-up, not a work item, so keep them apart. **I2**: `memex runs steer` maps onto these three verbs (`--queue`, `--interrupt`). |
| **Approvals docked in the composer; the wait is now 30 minutes** (`7b5b08e2`). `MEMEX_APPROVAL_TIMEOUT_S`, default 1800 s, minimum 30. | `main.py` (`_approval_timeout_s`), IPC | **B4**: a timed-out approval counts as **denied**. The worker returns `BLOCKED: needs <decision>`, never a guessed answer. **H0** guardrails reuse this timeout for external harness prompts. |
| **Pioneers keep their thinking on their own worker; a live status badge you can move** (`4944dda8`, `c94c2240`). | Pioneers UI | **G4**: expert consult threads reuse the per-worker binding, so expert reasoning never shows up on a worker's card. |
| **Local-only Ollama policy** (`0de43e8c`). A non-local Ollama is refused unless its engine sets `allowRemote: true`. Enforced on both sides. | `electron/ollama-host-policy.ts`, `runtime/agents/ollama_policy.py` | **A1** spec validation: a pinned model on a remote engine without `allowRemote` is **rejected**, through `ollama_policy.py`, not a copy of the rule. **G3**: expert knowledge models follow the same policy. |
| **Engine discovery drives health, routing fallback and quick start** (`6793f37e`). | `electron/engine-monitor.ts`, `engine-status.ts`, `health.ts`, `routing-config.ts` | **A1/A4**: Agent Builder lists models only from discovered, healthy engines (matching the "built for any machine" rule), and a spec whose model's engine is down falls back via the existing routing fallback and says so. **J4**: worker status `unknown` covers "engine unreachable" from `engine-status.ts`. |
| **Plain-language errors, health panel, global search, undo, confirm-before-destroy** (`4f36c8fd`, `60d866e7`, `7773d568`, `14ed8293`). | renderer | **A4/D4**: deleting a spec or retiring a lesson uses the shared undo toast and the destructive-action confirm. Spec validation errors use the plain-language error style. Specs and lessons appear in global search. |
| **Conversations saved per session in IndexedDB** (`b9ef8a47`). | renderer persistence | No change: work items stay in the runtime store (S2). The UI reads them from there, never from IndexedDB. |

---

## 1. Rules for every worker agent

Every task brief must include these. Copy them in.

1. **Repo:** `C:\Users\panca\Documents\Github\memex-desktop`.
   - Read `AGENTS.md`, `runtime/agents/AGENTS.md` and `FEATURES.md` first.
   - Use `graphify query "<question>"` before raw grep, and run `graphify update .` after code changes.
2. **Skills:** `.agents/skills` is the canonical copy. Never edit the `.claude` mirror directly.
3. **Windows shell:** use Write/Edit for any file containing backslashes. No heredocs for paths or regexes.
4. **Never launch the Memex app** from an agent session. The MSIX sandbox gives it a different encryption identity, which breaks saved keys. Test against the dev build or unit tests only.
5. **Branch per task:** `agentplat/<task-id>-<slug>`.
   - Don't touch files owned by another in-flight task. The ownership column in §4 is authoritative.
   - Commit only your task's files.
6. **Return block.** Every worker ends its report with:
   ```
   CHANGED: files + one-line why
   EVIDENCE: test commands + results (pass counts), file:line
   NOT CHECKED: what you did not verify
   UNCERTAINTY: open questions / risks
   NEXT/BLOCKED: follow-ups, or "BLOCKED: needs <exact decision>"
   ```
7. **Tests:**
   - Python: `pytest runtime/tests/<file> -q`
   - TS: `npx vitest run <path>`
   - `npm run typecheck` must pass for any TS change.
   - New behavior needs new tests. Snapshot tests for prompts are required where noted.
8. **Don't expand scope.** Record extra findings under NEXT; don't fix them.

---

## 2. Workstreams and milestones

| WS | Name | Lead artifacts | Depends on |
|---|---|---|---|
| **A** | Spec model and Agent Builder | `runtime/agents/specs/`, `src/lib/deck-format.ts`, `LoadoutView`/`AgentsView` | — |
| **B** | Agent behavior and guidance | `prompts/`, `devharness_worker.py`, `executor.py` | — (B1–B4); A for B11 |
| **C** | Work items | `swarm_run_*` stores, `executor.py`, Tasks UI | C0 exploration |
| **D** | Memory and lessons (mempalace, graphify) | `coordination/palace.py`, `memex_memory/`, graphify integration | A, C |
| **E** | Continuity (compaction, handover, refocus) | `conversation_compaction.py`, `steering.py`, `progress.py` | B6 content, C |
| **F** | Proof and judge | proofs store, Gauntlet, SessionSummary | C |
| **G** | Domain experts | expert kind, `consult_expert` tool, tool allowlist | A, B2, D |
| **H** | Guardrail review → external harnesses | review doc, then adapters | B4, A, C |
| **I** | CLI and MCP bridge | `bin/memex`, runtime lock file, MCP bridge | C (queue commands) |
| **J** | Composition (workflows, watchdogs, peer policy, status, bundles) | spec `workflow:`, watchdog service | A, C, E |
| **K** | Cleanup and hygiene | dead code, mirror test, guidance lint | B, C0 |

**Milestones (exit gates):**

| M | Name | Exit criteria |
|---|---|---|
| **M0** | Decisions locked | ~~0.1.205 committed~~ done (`143e7234`). Worker branches start from the latest release commit (currently `76c686f3`, 0.1.213). C0 work-item design approved. A0 spec schema approved. H0 guardrail review approved (gates H only). |
| **M1** | Behaving agents | B1–B4 merged. Every worker returns a validated block. Prompt snapshot tests green. Existing coordination tests green. |
| **M2** | Specs live | Code, Collective and Gauntlet run from built-in TeamSpecs with no behavior regression (golden-run comparison). Agent Builder edits an AgentSpec that the runtime then uses. |
| **M3** | Durable work | Workers claim and hand off work items. A restart re-claims open items. Gauntlet handoffs and checkpoints mapped. Dead trackers removed. |
| **M4** | Continuity and learning | Restore-map compaction, refocus and handover work. Member lessons are written and recalled. Graphify context is injected. |
| **M5** | Accountable done | Proof and judge flow is live. Gauntlet produces candidates, and acceptance requires a judge. |
| **M6** | Experts | Domain experts are buildable, consultable and read-only, enforced in code. |
| **M7** | Scriptable | `memex` CLI and MCP bridge attach to a running runtime. `~/.claude.json` is fixed. |
| **M8** | Composition | Workflows, watchdogs, peer policy, honest status, bundles. |
| **M9** | External harnesses | Only after H0 approval. Claude Code and Codex run as sandboxed members. |

**Critical path:** A0 → A2 → A4 → G, together with C0 → C2 → C3 → F/E. B1–B4 runs in parallel from day one.

---

## 3. Parallelization lanes

These can run at the same time without touching the same files:
- **Lane 1 (behavior):** B1, B2, B3, B4, B9, B10, B13. Files: `prompts/hivecode.py`, `coordination/devharness_worker.py`, `coordination/executor.py`. Serialize *within* the lane: each B task edits overlapping files.
- **Lane 2 (spec design):** A0 → A1 (schema and loader in the new `runtime/agents/specs/`).
- **Lane 3 (work-item exploration):** C0 (document plus a throwaway prototype branch only).
- **Lane 4 (cleanup):** K1 dead-code removal, K2 mirror test. Coordinate with C0 on `workflow_engine.py` (mine it before deleting).
- **Lane 5 (guardrail review):** H0 (document only).
- **Lane 6 (MCP finding):** I0 (inspect `mcp/server.py`, document only).

After M0/M1, lanes re-form per milestone. See the per-task dependencies in §4.

---

## 4. Tasks

Format: **ID — Title** · *Owner files* · *Depends* · **Actions** · **Done when / Tests** · **Known inputs** (verified facts the worker can rely on).

### WS-A — Spec model and Agent Builder

**A0 — Spec schema design doc**
- *Files:* `docs/specs/AGENT_TEAM_SPEC.md` (new) · *Depends:* —
- **Actions:**
  1. Inventory the current fields: `AgentBuild` (`src/lib/deck-format.ts:~21`), `team_builder.py` `VALID_ROLES`, `_ROLE_SYSTEM` (`devharness_worker.py:88`), `WORKER_PIONEERS` (`pioneers.py`), `routing-config.ts` slots, and the `resolve_mode()` flags (`plan_rules.py`).
  2. Define **AgentSpec**: `id, version, name, kind (worker|coordinator|critic|verifier|expert), role, persona, intent, guidance{contract{owns,done_means,returns,never}, notes}, skills[], model{routing_slot|pinned}, permission_policy, tools{allow[],deny[]}, memory{namespace}, context{graphify_scope}, expert{domain,charter,knowledge_sources} (kind=expert only)`.
  3. Define **TeamSpec**: `id, version, name, members[{id, agent_ref, overrides}], edges[{from,to,kind: delegates_to|reviewed_by|consults|observes|escalates_to}], loop{kind: single|collective|gauntlet|workflow, params}, culture, permission_policy, review_boundary (step|wave)`.
  4. **Specs belong to modules.** Memex is moving to a modular install: a **core** install, with features added as **modules** (in the same way a DeepSeek harness would be added). Specs therefore have no single home. They ship inside the module that provides them, and the core only discovers them. The A0 doc must define:
     - **Module manifest section:** each module declares what it contributes, e.g. `provides: {agent_specs: [specs/agents/*.yaml], team_specs: [specs/teams/*.yaml], skills: [...], experts: [...]}`, with paths relative to the module root.
     - **Core ships core specs only:** the base roles (coordinator, coder, verifier) and the Code TeamSpec. Collective, Gauntlet and future harness teams ship with *their* modules.
     - **Discovery:** the core spec registry asks every installed and enabled module for its specs. A disabled module's specs vanish from Agent Builder, and any team that references them reports the missing module by name.
     - **Namespacing:** `agent_ref` is `<module_id>:<spec_id>` (e.g. `core:coder`, `gauntlet:critic`), so specs from different modules can't collide.
     - **User and project edits never modify a module's files.** Agent Builder saves an edit as an **overlay** (a derived spec with `extends: gauntlet:critic`) in user or project storage. Module updates therefore don't wipe user changes, and an overlay that no longer fits the updated base is flagged.
     - **Dependencies:** a TeamSpec that uses another module's agents declares it (`requires_modules: [core>=1, gauntlet>=1]`).
     - **No module system exists yet**, so this plan defines the minimal one it needs (task **A0.5**) rather than waiting.
  5. Decide how unknown keys are handled (**reject**, because OpenRig is inconsistent here) and how specs are versioned and migrated.
  6. Map today's Code, Collective and Gauntlet onto TeamSpecs field by field.
- **Done when:** the doc is reviewed and approved (M0). It includes an example YAML for every built-in mode and for an expert.
- **Known inputs:** "C2" is deploying a build into a roster seat (`src/components/views/AgentsView.tsx:6`, explicitly unbuilt). All existing `AgentBuild` fields are kept and extended, so existing builds migrate without loss.

**A0.5 — Minimal module manifest and registry**
- *Files:* `modules/<id>/module.yaml`, `runtime/agents/modules/{manifest,registry}.py`, `runtime/tests/test_modules_*.py`, `docs/specs/MODULES.md` · *Depends:* —
- **Actions:**
  1. Define `module.yaml`: `id, version, name, requires_core, requires_modules[], enabled_by_default, provides{agent_specs[], team_specs[], skills[], experts[]}`. Keep it small, so the future installer extends it rather than replacing it.
  2. Write the registry: discover `modules/*/module.yaml`, keep the enabled/disabled state per user **under `MEMEX_DATA_DIR`** (module folders are treated as read-only, as `memory_system.py` already does for the agents folder), and answer "what does each enabled module provide".
  3. Create `core`, `collective` and `gauntlet` modules in-repo to hold their specs (A2).
  4. Write `MODULES.md` explaining how a future installed module (e.g. a DeepSeek harness) drops in.
- **Tests:** discovery, enable/disable, a missing required module is reported by name, and an invalid manifest is rejected.

**A1 — Spec registry, loader and validator (runtime)**
- *Files:* `runtime/agents/specs/{__init__,schema,registry,loader,resolve}.py`, `runtime/tests/test_specs_*.py` · *Depends:* A0
- **Actions:**
  1. Write Pydantic models from A0.
  2. Implement the module-aware registry: collect specs from each enabled module's manifest, resolve `<module_id>:<spec_id>` refs, apply user and project overlays (`extends:`), and check `requires_modules`.
  3. Write the validator: unknown keys rejected, edge endpoints exist, expert-kind tool allowlist (only read tools allowed), and routing slot exists (validated against `routing-config` slot names, passed in).
  4. Add `resolve_team(spec_id, overrides) -> ResolvedTeam`, which returns the final per-member config including composed guidance layers (B11 hooks).
- **Tests:**
  - Valid and invalid fixtures for each rule.
  - Overlay test: a user overlay changes one field and keeps the rest from the module's spec.
  - Disabling a module removes its specs, and a team that depends on it reports the missing module by name.
  - Two modules defining the same `spec_id` don't collide.
  - An expert spec that requests `write_file` is rejected.
  - 100% of the A0 examples load.

**A2 — Module-shipped specs reproducing today's behavior**
- *Files:* `modules/core/specs/**`, `modules/collective/specs/**`, `modules/gauntlet/specs/**` (interim in-repo layout from A0) · *Depends:* A1, B1 (contracts become the default guidance)
- **Actions:**
  1. Write one AgentSpec per role (coordinator, coder, architect, devops, researcher, analyst, verifier, critic), with personas taken from `WORKER_PIONEERS`.
  2. Write TeamSpecs `code`, `collective`, `gauntlet`, `plan`.
- **Tests:** a golden test showing that the resolved prompt and model for each role equals today's composed output (before B1 lands), or equals the B1 contracts (after).

**A3 — Runtime consumes specs**
- *Files:* `coordination/orchestrator.py`, `executor.py` (`_get_agent_for_role`), `devharness_worker.py` (role selection ~515), `plan_rules.py` (`resolve_mode`), `team_builder.py`, `role_model_resolver.py` · *Depends:* A2. Coordinate with Lane 1 on `devharness_worker.py`/`executor.py`: A3 runs after B1–B4 merge.
- **Actions:**
  1. `resolve_mode()` returns a TeamSpec id.
  2. The orchestrator builds its workers from `ResolvedTeam`.
  3. `_ROLE_SYSTEM` and `WORKER_PIONEERS` become fallbacks only.
  4. `team_builder.py` reads and writes AgentSpec `model` fields through a compatibility shim. Migrate the existing `team_config.json` once.
- **Tests:**
  - Existing coordination tests green (`runtime/tests/test_coordination_*`).
  - New test: a user AgentSpec override of the coder model is honored.
  - Golden-run: a fixed mocked-LLM run of each mode produces the same phase and event sequence as before.

**A4 — Agent Builder edits specs (UI + Electron)**
- *Files:* `src/lib/deck-format.ts`, `electron/deck-store.ts`, `ipc-handlers.ts`, `preload-memex.ts`, `src/components/views/{LoadoutView,LoadoutApply,AgentsView}.tsx`, new `src/components/views/TeamBuilderView.tsx` · *Depends:* A1 (schema), A3
- **Actions:**
  1. Bump the `AgentBuild` format so it carries the AgentSpec fields (guidance contract, skills per agent, tools, memory, expert).
  2. The deck store writes YAML specs into the user specs directory (or the runtime reads the deck directory; decide in A0). Migrate existing builds.
  3. Add a guidance editor (contract fields), per-agent skill attach (instead of installing globally), and a model slot picker.
  4. Add a team editor: members, edges, loop, culture. Preview the resolved team graph in an AgentGraph-style view.
  5. **Deploy (C2):** bind an AgentSpec to a member slot of a TeamSpec.
  6. `LoadoutApply` only changes global routing when the user explicitly confirms.
- **Tests:**
  - vitest for format migration (v1 deck → v2), the store round-trip, and the validate-on-save errors shown in the UI.
  - Integration: save a spec in the UI, run mocked, and the runtime uses it (event shows the spec id).
- **UX:** keep the Loadout paper-doll for gear, and add "Guidance", "Lessons" and "Team" tabs.

**A5 — Spec bundles (`.memexteam`)** (G12)
- *Files:* `runtime/agents/specs/bundle.py`, UI import/export · *Depends:* A4
- **Actions:**
  1. A zip containing the TeamSpec, the AgentSpecs it references, the skills, a culture file and a manifest with hashes.
  2. Import goes through the existing `skill-approval-store.ts` approval.
- **Tests:** round-trip, a tampered hash is rejected, and import of an unapproved skill is blocked.

### WS-B — Agent behavior and guidance

All B tasks need **prompt snapshot tests**: `runtime/tests/test_prompt_snapshots.py` with golden files under `runtime/tests/golden/prompts/`. Changes to snapshots must appear in the PR diff.

**B1 — Role working contracts**
- *Files:* `coordination/devharness_worker.py` (`_ROLE_SYSTEM`), new `runtime/agents/prompts/role_contracts.py` · *Depends:* —
- **Actions:**
  1. Give each role **Owns / Done means / Returns / Never**. Starting points: OpenRig role.md phrasing ("prove it by effect", "record what was not checked", "a clean review need not manufacture findings").
  2. Put the persona line *after* the contract and label it as style.
- **Tests:** a snapshot per role, and a lint that every contract has all four fields.

**B2 — Required return block and validator**
- *Files:* `prompts/role_contracts.py`, `coordination/executor.py` (`_run_worker`), `coordination/synthesizer.py` · *Depends:* B1
- **Actions:**
  1. Append the return-block spec (§1.6 format) to every worker prompt.
  2. Write `parse_return_block()`. If the block is missing or malformed, re-prompt once, then mark the result `unstructured` and lower confidence.
  3. The synthesizer reads `NOT CHECKED` and `UNCERTAINTY` into its confidence score.
  4. Emit the parsed block as an event.
- **Tests:** the parser on good, partial and missing blocks; the re-prompt fires exactly once; a synthesizer confidence test with `NOT CHECKED` present vs absent.

**B3 — Evidence and "unchecked" norm everywhere**
- *Files:* `prompts/hivecode.py`, shared worker clause (`devharness_worker.py:~355`), `src/components/chat/SessionSummary.tsx` · *Depends:* B2
- **Actions:**
  1. Add the rule: claims need a citation, and a citation is a tool-call ID (the same format `process_verifier` and `decision_judge` use) or a file:line. List what wasn't verified.
  2. Add a "Not checked" section to the existing `SessionSummary.tsx` popover, derived from return-block events the same way its plan and changes sections are. It stays read-only.
- **Tests:** snapshot; a vitest that SessionSummary renders NOT CHECKED from events.

**B4 — Approval relay and delegated authority**
- *Files:* `prompts/hivecode.py`, worker clause, coordinator prompt, `dev_harness/approval_service.py` · *Depends:* B2
- **Actions:**
  1. Write the guidance rules:
     - Never answer an approval on the user's behalf.
     - A yes covers one prompt only.
     - Never choose "don't ask again".
     - Label any decision taken under delegation.
  2. A worker that hits a gate returns `BLOCKED: needs <exact decision>`, and the coordinator relays it verbatim.
  3. **Code assertion:** approvals are accepted only from user channels: the desktop UI and the paired PocketPal bridge (`electron/mobile-bridge.ts` approval signal). Reject approvals whose origin is worker output, tool output, or a harness-labelled message (`_REVIEW_NOTE` / `_REMINDER_NOTE`), and log the attempt.
  4. Align with the judge: a process-verifier or decision-judge `blocked` verdict surfaces the same `BLOCKED: needs <exact decision>` text to the user.
- **Tests:**
  - A unit test that an approval originating from a worker, a tool result or a labelled harness message is rejected.
  - An approval from the mobile bridge is accepted.
  - A coordinator relay test (mocked) where the BLOCKED text reaches the user event unchanged.

**B5 — Light path, no invented work, review boundaries**
- *Files:* `coordination/orchestrator.py`, `decomposer.py`, critic/verifier prompts · *Depends:* B1, A3 (to read `review_boundary`)
- **Actions:**
  1. The decomposer classifies the task size. Small tasks skip the Research fan-out and run a single Verify, and the coordinator says so in narration. **Exception:** when the user explicitly assigned work to workers, the 0.1.205 delegation rule wins and every assignment gets its own `Task`.
  2. Critic and verifier prompts state that "no defects" is a valid verdict.
  3. Review runs at the `review_boundary` set in the TeamSpec.
- **Tests:**
  - A trivial task produces fewer than N worker spawns (mocked).
  - A critic is allowed to return a clean verdict, and Gauntlet terminates on it.
  - Wave mode reviews once over 3 steps.

**B6 — Refocus content and restore-map template**
- *Files:* `runtime/agents/prompts/refocus.md`, `prompts/restore_map.md` (new) · *Depends:* —
- **Actions:**
  1. Refocus: the three questions (the outcome the person wants, whether the current action moves it, what has been concluded without checking).
  2. Restore map:
     - goal in the user's words
     - active work item(s)
     - decisions with reasons
     - open questions
     - files *read* vs *only referenced*
     - next step
  3. Both are delivered prefixed with `_REMINDER_NOTE` (`loop.py:42`), so they can never be mistaken for the user.
- **Tests:** template lint (all sections present); content snapshot; the delivered text starts with the automated label.

**B7 — Orientation and re-entry preamble**
- *Files:* `coordination/devharness_worker.py` (prompt assembly), uses `swarm_run_event_store` · *Depends:* C2 (work items), D2 (lessons), B1
- **Actions:** the preamble contains the work item, the parent goal, prior attempts and their outcomes, and member lessons. Add the rule: check existing state; never redo finished work.
- **Tests:** a retried work item's preamble includes the prior attempt summary; a snapshot.

**B8 — Objection channel and verifier veto**
- *Files:* `executor.py`, `orchestrator.py`, `synthesizer.py` · *Depends:* B2
- **Actions:**
  1. The return block gets an optional `OBJECTION:`. The coordinator must either adjust the plan or escalate to the user, and it narrates which. (Harness-to-agent messages are already labelled as non-user in 0.1.205. This task adds the worker-to-coordinator direction.)
  2. A verifier or critic FAIL can't be overridden by synthesis confidence.
- **Tests:**
  - An objection triggers a replan or escalation event.
  - FAIL plus high confidence still produces a failed run state.

**B9 — Ask-vs-act procedure** · *Files:* `prompts/hivecode.py` · *Depends:* B3
- Replace "ask only when genuinely ambiguous" with: inspect first; ask the one decision that changes the outcome; if the goal is a question, answer it.
- Snapshot test.

**B10 — Quality-over-speed counterweight** · *Files:* worker clause · *Depends:* B3
- One line. Adopt the calibration test ("does this help the agent make a better decision faster?") as the PR checklist item in `AGENTS.md`.

**B11 — Layered guidance composer**
- *Files:* `runtime/agents/specs/resolve.py` (compose), `devharness_worker.py` · *Depends:* A3, D2, D3
- **Actions:**
  1. Compose in order, each layer appending: built-in contract → AgentSpec guidance → TeamSpec culture → project `AGENTS.md`/`CLAUDE.md` → member lessons → graphify context → work item.
  2. Log the layer names and token counts per worker as an event, shown in RunInspector, and record them through `dev_harness/tracing.py`'s `TraceSink` (no new exporter).
- **Tests:** composition order, token budget truncation per layer (lessons and graphify are truncated first), and the event emitted.

**B13 — Tool and command hygiene** · *Files:* `dev_harness/tool_defs.py` descriptions, `hivecode.py` · *Depends:* —
- Prefer the file tools over shell writes; one command per call; no heredocs for Windows paths.
- Snapshot test.

### WS-C — Work items

**C0 — Work-item design exploration (decision doc)**
- *Files:* `docs/specs/WORK_ITEMS.md`, optional throwaway prototype branch · *Depends:* —
- **Actions:**
  1. Confirm the inventory (plan §2). Read `swarm_run_store.py`, `_event_store`, `checkpoint_store.py`, `gauntlet-handoff-store.ts`, `tool_defs.py` TodoWrite/Task, `workflow_engine.py`, and `task_queue.py`.
  2. **Decisions (verified against the code on 2026-11-17):**
     - **D-1: Work items are stored in the runtime's existing local database, beside `swarm_run_store`.** On the desktop that database is SQLite, not Postgres: the stores import `from memex_db import pg as psycopg2`, and `runtime/agents/memex_db/pg.py` is a psycopg2-shaped layer over SQLite ("so the harness's stores run without a Postgres server"), located by `MEMEX_DATA_DIR`. It's always available locally, so there is no "database down" fallback to design. SQLite's write lock (`busy_timeout`) also handles atomic claims, so only one worker can win a claim.
     - **D-2: Every run's worktree gets generated, read-only `SPEC.md` / `PROGRESS.md` / `PROOF.md`.** Agents read files more reliably than API output, graphify indexes them, and they travel with the branch. A header says edits to them are ignored.
     - **D-3: `TodoWrite` stays turn-local, with a `promote_todo` action.** It is already wired into the loop (`dev_harness/loop.py` todo events, the `checkpoints.py` pause on open todos). Making every scratch todo durable would flood the work-item store.
     - **D-4: What happens to the other trackers:**
       - Gauntlet handoff JSONL becomes `handed_off` transitions; old files are read once for migration.
       - `checkpoint_store` is kept for crash recovery, with each checkpoint linked to its work-item ids.
       - `task_queue.py` is renamed `live_repo_lock.py` (done).
       - `workflow_engine.py` (whose only caller just lists workflows) is mined for J1, then deleted.
       - `inject_task.py` is **kept**: it has no importers because it is a cross-process CLI, run by `tests/test_redis_callers_on_local_store.py`.
  3. Specify the schema: `work_items(id, run_id, parent_id, title, body, destination_member, state: open|claimed|blocked|handed_off|done|denied|canceled|superseded|escalated, claimed_by, blocked_on, wake_after, closure_reason, created/updated)` and `work_item_transitions(id, item_id, from, to, actor, reason, at)`.
  4. Write the recovery algorithm: on runtime start, any item in `claimed` whose worker no longer exists returns to `open` with transition reason `owner_lost`, and is re-claimed by its destination member.
- **Done when:** the doc gives the schema, the transitions and the recovery algorithm consistent with D-1…D-4 (M0).

**C1 — Work-item store**
- *Files:* `runtime/agents/work_items/{store,models}.py`, migration, `runtime/tests/test_work_items_*.py` · *Depends:* C0
- **Actions:** CRUD and transition API with closure-reason enforcement (closing an item without a reason raises). Owner-scoped. Emits events into `swarm_run_event_store`.
- **Tests:**
  - every valid and invalid transition
  - a missing closure reason is rejected
  - owner isolation
  - concurrent claim (only one wins)

**C2 — Executor claims and hands off**
- *Files:* `coordination/executor.py`, `orchestrator.py`, `devharness_worker.py`, `recovery.py`, `failure_ladder.py` · *Depends:* C1, B2 (return block feeds closure)
- **Actions:**
  1. The decomposer output becomes work items.
  2. Workers claim → work → close (done, with the return block attached) or hand off to another member.
  3. BLOCKED → `blocked` state.
  4. Recovery re-claims instead of replaying.
- **Tests:**
  - Mocked run: items created, claimed and closed with reasons.
  - Kill the worker mid-run → the item is re-claimed after recovery.
  - Existing recovery tests are still green.

**C3 — Fold existing trackers**
- *Files:* `electron/gauntlet-handoff-store.ts`, `checkpoint_store.py`, `tool_defs.py` (TodoWrite promote) · *Depends:* C2
- **Actions:** Gauntlet handoff packets are written as transitions (keep reading the old JSONL for migration). Checkpoints reference item ids. Add a `promote_todo` path.
- **Tests:** an old JSONL handoff migrates; resume from a migrated handoff works.

**C4 — Tasks UI and Markdown projection**
- *Files:* `src/components/tasks/*`, `RunInspectorPanel.tsx`, projection writer `work_items/projection.py` · *Depends:* C2
- **Actions:**
  1. A work-item list with transitions in RunInspector and the Tasks board.
  2. Per D-2, write `SPEC.md`/`PROGRESS.md`/`PROOF.md` into the run worktree, each with a "generated copy, edits are ignored" header, and trigger `graphify update`.
- **Tests:** vitest rendering; the projection is regenerated on transition; it is idempotent.

### WS-D — Memory and lessons

**D1 — Member namespace in mempalace**
- *Files:* `coordination/palace.py`, `runtime/mempalace` (only if an API change is needed) · *Depends:* A1
- **Actions:** add `agent/<agent_spec_id>[/project/<id>]` scope functions `_member_store`, `_member_recall` and `_member_forget`, with a token budget.
- **Tests:** scope isolation (team vs member vs project); budget truncation.

**D2 — Lesson capture and recall**
- *Files:* `orchestrator.py`, `dev_harness/progress.py`, `executor.py`, `memex_memory/distill.py` · *Depends:* D1, C2, B2
- **Actions:**
  1. Write a lesson at these triggers: run end, a MarsRL stuck detection, a verifier or critic FAIL with its reason, a user correction, an objection that was resolved.
  2. Lesson shape: `{trigger, situation, lesson, evidence_ref, confidence, created}`. Deduplicate via embedding similarity.
  3. Recall at worker start, feeding B7 and B11.
- **Tests:** each trigger writes exactly one lesson; dedup; recall ranking returns the relevant lesson first (fixtures).

**D3 — Graphify scoped context for agents**
- *Files:* new `runtime/agents/context/graphify_context.py`, worker prompt assembly · *Depends:* A1
- **Actions:**
  1. Given the work item's files or concepts, run `graphify query` / `explain` (via CLI or by reading `graph.json`) and return a bounded subgraph summary.
  2. Respect the AgentSpec `context.graphify_scope`.
  3. Run `graphify update` after a run modifies code, in the background.
- **Tests:** a fixture graph produces the expected subgraph; budget cap; a missing `graphify-out` degrades gracefully with an explicit note.
- **Known inputs:** per S4, the runtime image already has graphify (`runtime/execution_plane/Dockerfile`), so queries run in the runtime and the per-run sandbox is untouched.

**D4 — Lesson curation in Agent Builder and promotion**
- *Files:* `AgentsView.tsx` (Lessons tab), IPC + runtime endpoints · *Depends:* D2, A4
- **Actions:** view, edit, pin and retire lessons. Promote member → team culture → project guidance (`.memex/guidance.md`), with a review step.
- **Tests:** a promoted lesson appears in the B11 culture or project layer; a retired lesson is no longer recalled.

### WS-E — Continuity

**E1 — Restore-map compaction**
- *Files:* `conversation_compaction.py`, `context_manager.py`, `dev_harness/loop.py` · *Depends:* B6
- **Actions:** before compacting at the threshold, ask the agent to fill in the restore map. Compact, then re-inject the map. If the map is invalid, fall back to the current compaction and flag it.
- **Tests:** a mocked long history triggers the map request, compaction and re-injection; invalid-map fallback.

**E2 — Refocus injection**
- *Files:* `dev_harness/steering.py`, `progress.py`, `router.py` (process-verifier path), `loop.py` · *Depends:* B6, E1
- **Actions:**
  1. Inject the refocus after compaction and past a token threshold.
  2. **Reuse the 0.1.205 process verifier for drift.** On its first `correct` verdict, inject the refocus questions together with the verifier's `reason` and `next_action`, in one `_REVIEW_NOTE` message, not two. A flat reward triggers the refocus before verifier escalation.
  3. Make it configurable per AgentSpec.
- **Tests:** each trigger injects once; a `correct` verdict yields one combined message; on a flat reward, refocus comes before verifier escalation.

**E3 — Handover**
- *Files:* `executor.py`, `orchestrator.py` · *Depends:* C2, E1
- **Actions:** the outgoing worker writes a recap (restore-map format). A fresh worker, possibly on a different model slot, claims the same item with the recap and lessons.
- **Tests:** after a handover, the item history shows both workers; the new worker's preamble contains the recap.

### WS-F — Proof and judge

**F1 — Proof store**
- *Files:* `runtime/agents/work_items/proofs.py` · *Depends:* C1
- **Actions:** `proofs(id, item_id|run_id, artifact_type: test|qa|review|screenshot|diff, verdict, candidate_sha, evidence_path, created_by)` and `judgments(proof_id, verdict: accept|reject, judged_by: user|judge_agent, evidence, at)`.
- **Tests:** CRUD; a judgment requires an existing proof; the author can't judge their own proof (same `agent_spec_id`).

**F2 — Gauntlet and Verify emit candidates**
- *Files:* `orchestrator.py` (`_gauntlet_passed`), verifier path · *Depends:* F1, B2
- **Actions:** a Gauntlet pass or a verifier PASS creates a proof with state *candidate*. The run ends in `awaiting_judgment` unless a judge policy auto-accepts.
- **Tests:** a pass leads to a candidate proof and the awaiting state; no "accepted" state without a judgment.

**F3 — Judge UI and policy**
- *Files:* new `src/components/chat/JudgmentCard.tsx` (shown beside `SessionSummary`, which stays read-only by design), `GauntletHandoffCard.tsx`, settings, `dev_harness/decision_judge.py` · *Depends:* F2
- **Actions:**
  1. Accept/Reject buttons with evidence links (tool-call IDs, proof files).
  2. Per-TeamSpec judge policy: `user` (default) or `judge_agent`. There is **no auto-accept** (S3).
  3. `judge_agent` uses the decision-model API from `decision_judge.py`: typed `accept` / `reject` / `needs_user` questions with evidence chosen from real tool-call IDs. `needs_user` falls back to the user.
  4. Write `PROOF.md` into the worktree (C4 copy).
- **Tests:**
  - vitest for the buttons → judgment event.
  - The policy is honored in a mocked run.
  - A judge agent can't produce a malformed verdict.
  - Extend `runtime/tools/judge_bench.py` with an acceptance-case mode, so candidate judge models are measured on real runs before one is chosen.

### WS-G — Domain experts

**G1 — Expert kind and enforced tool allowlist**
- *Files:* `runtime/agents/specs/schema.py`, `dev_harness/permissions.py` / `tool_executor`, `executor.py` · *Depends:* A1, A3
- **Actions:**
  1. `kind: expert` agents get a hard allowlist: read_file, grep/glob, graphify query, mempalace recall (own namespace), research/web, docs/context.
  2. Deny: edit, write, exec, install, git, work-item claim, approvals. Enforce in the tool executor, independent of the prompt.
- **Tests:**
  - An expert attempting `write_file`/`bash` is refused at the executor and the attempt logged.
  - An expert can't claim a work item.
  - An expert can't submit an approval.

**G2 — `consult_expert` tool and protocol**
- *Files:* `dev_harness/tool_defs.py`, new `coordination/experts.py` · *Depends:* G1, B2
- **Actions:**
  1. Tool: `consult_expert(domain|expert_id, question, context_refs[])`.
  2. The expert is woken (or reused if warm for the run). It may ask up to 2 clarifying questions back to the caller.
  3. It returns `ASSESSMENT / GUIDANCE / REFERENCES / RISKS / CONFIDENCE / OUTSIDE MY DOMAIN`, parsed and validated.
  4. Per-run consult cap from the TeamSpec. The caller must cite the consult in its `EVIDENCE`.
- **Tests:**
  - The round trip returns a parsed block.
  - The clarifying-question loop is capped at 2.
  - The consult cap is enforced.
  - A caller's EVIDENCE that references a consult id is validated.

**G3 — Expert knowledge and memory**
- *Files:* `coordination/experts.py`, `palace.py` · *Depends:* G2, D1, D3
- **Actions:** each expert uses its own mempalace namespace, its own graphify scope and its `knowledge_sources` (docs paths, URLs, context packs). Lessons about which advice worked go through D2.
- **Tests:** the expert's recall is isolated; knowledge sources are loaded within budget.

**G4 — Experts in discussions and UI**
- *Files:* `debate.py` (participant, no work), `AgentGraph.tsx`, `RunInspectorPanel.tsx`, Agent Builder expert template · *Depends:* G2, A4
- **Actions:** experts can join Collective debate rounds as advisors. Consult threads are visible. Agent Builder gets a "New domain expert" template with charter and sources.
- **Tests:** an expert in debate never gets a work assignment; the UI renders consult threads.

### WS-H — External harnesses (gated)

**H0 — Guardrail review (decision doc)**
- *Files:* `docs/specs/EXTERNAL_HARNESS_GUARDRAILS.md` · *Depends:* B4
- **Actions:** cover each topic:
  - Sandbox containment of `claude -p --output-format stream-json` / `codex exec --json` inside the Podman container (`sandbox-pure.ts`, `session_sandbox.py`).
  - Credential flow: token files at mode 0600, mounted read-only, explicit consent, never on the command line.
  - Network egress rules.
  - Mapping of their permission modes to Memex `permission_policy`.
  - Approval relay (B4): Memex must never answer their prompts.
  - Cost and turn caps.
  - No writes to the host's `~/.claude*`/`AGENTS.md`.
  - Kill and timeout behavior.
  - The threat model: prompt injection via repo content.
- **Done when:** the user approves. **Nothing in H1+ starts before then.**

**H1 — Harness adapter interface** · *Depends:* H0, C2. A `runtime: memex|claude-code|codex` member field; an adapter that turns their stream-json into Memex progress events; a PTY fallback via `terminal-session.ts`.
- Tests: a recorded-stream fixture produces the expected events; timeout kills the process.

**H2 — Claude Code adapter**, **H3 — Codex adapter** · *Depends:* H1. Each runs inside the container with the H0 rules.
- Tests: a containment test (a write outside the worktree fails); credentials are not visible in the process args.

### WS-I — CLI and MCP bridge

**I0 — MCP status finding** · *Files:* `docs/specs/MCP_BRIDGE.md` · *Depends:* —
- Confirmed: the `~/.claude.json` `memex` entry points to the missing `C:\Users\panca\.codex\memex_mcp.js`.
- To do: inspect `runtime/agents/mcp/server.py` and `stdio.py` (in-process Python server) to see whether the tools call a running runtime over HTTP.
- Document how the running runtime can be discovered (port, auth token, lock file).

**I1 — Runtime lock file and local auth** · *Files:* `runtime/agents/main.py` startup, `electron/harness-service.ts` · *Depends:* I0
- **Actions:** follow the 0.1.205 PocketPal bridge pattern (`electron/mobile-bridge.ts`): a **separate** CLI/MCP client secret, encrypted at rest, and the harness launch secret is never handed out. On start, write a lock file under `MEMEX_DATA_DIR` with `{pid, port, version}` and a reference to the client secret, readable only by the user. Gate access behind a `cli_bridge` feature in `user_permissions.py`, off by default once permissions are configured, the same way as `mobile_bridge`.
- **Tests:** the lock is written and removed; a stale-pid lock is detected.

**I2 — `memex` CLI** · *Files:* `bin/memex.js` (package.json `bin`), `cli/` · *Depends:* I1, C1
- **Commands:** `memex status`, `run --team <spec> "<goal>" --json`, `runs ls|show|steer|abort`, `queue ls|show`, `specs ls|validate <file>`, `proof ls|judge`.
- **Never spawns the app.** If no live runtime is found, exit 2 with "Memex is not running".
- **Tests:** a mock runtime server for each command; no-runtime → exit 2; `--json` schema snapshot.

**I3 — MCP bridge** · *Files:* `bin/memex.js mcp` · *Depends:* I2
- **Actions:** a stdio MCP server proxying to the running runtime. Reuse the `mobile_mode` request handling in `main.py`, which already exposes configured MCP tools to a remote client, rather than building a second exposure path. Tools: `memex_run_start/status`, `memex_steer`, `memex_queue_*`, `memex_consult_expert`, plus the existing memex_* tools via proxy.
- **Tests:** the MCP handshake; tools/list; a proxied call against the mock runtime.

**I4 — Fix the Claude Code config** · *Depends:* I3. **Needs the user's go-ahead** (it edits `~/.claude.json`). Point `memex` at `node <repo>/bin/memex.js mcp`.

### WS-J — Composition

- **J1 — Workflow specs:** the TeamSpec `workflow:` section (steps, member, transitions on pass/fail/handoff/blocked). A state machine over work items. `validate/trace/resume`. Mine `workflow_engine.py` first. *Depends:* A3, C2. Tests: re-express Gauntlet as a workflow → golden-run equivalence.
- **J2 — Watchdogs:** a runtime service for intervals, `context_bytes > N`, and "item has had no progress for N minutes" → refocus, a steer, or a ping to the coordinator. Survives restart. Shown in `ops_dashboard.py`. *Depends:* C2, E2. Tests: each trigger fires once; persistence across restart.
- **J3 — Peer policy:** per-member `peer_policy` (`no-intervention|advise|full`), enforced in the executor. *Depends:* A3. Tests: an advise-level peer can't modify another member's item.
- **J4 — Honest status:** worker states gain `unknown` and `partial`; every run-state transition carries a `reason` and is recorded through `TraceSink`; LiveActivity never infers idle. *Files:* `coordination/session.py`, `LiveActivity.tsx`. Tests: a missing heartbeat → unknown; a transition without a reason raises.

### WS-K — Cleanup and hygiene

- **K1 — Rename and remove trackers:** ~~rename `task_queue.py` → `live_repo_lock.py`~~ done (`70286714`). `inject_task.py` is kept (a cross-process CLI used by a test, not dead code). Delete `workflow_engine.py` after J1 has mined it.
- **K2 — Skill mirror test:** fail CI when `.claude/skills` drifts from `.agents/skills`.
- **K3 — Guidance lint:** every role contract has all four fields and the return-block spec; experts have a charter. Runs in `npm test` / pytest.
- **K4 — Docs freshness:** add a "Last validated against code: <sha/date>" header to the specs docs. A doc check warns when the files a doc references change.

---

## 5. Testing strategy (cross-cutting)

| Layer | What | Where |
|---|---|---|
| Unit | Schemas, stores, transitions, parsers, allowlist | `runtime/tests/`, vitest beside the TS files |
| Prompt snapshots | Every composed prompt per role, mode and expert | `runtime/tests/golden/prompts/` |
| Golden runs | Mocked-LLM runs of Code, Collective, Gauntlet and Plan; compare the phase and event sequence before and after | new `runtime/tests/golden/runs/` + a scripted fake model client (reuse `test_model_client.py` patterns) |
| Recovery | Kill worker or runtime mid-run → re-claim, no duplicate work | `runtime/tests/test_work_items_recovery.py` |
| Security | Expert write refused; approval from a non-user origin rejected; harness containment (H); CLI never spawns | dedicated `test_guardrails_*.py` |
| UI | Agent Builder spec editing, Tasks/RunInspector, SessionSummary judge | vitest + React Testing Library |
| Manual acceptance | Each milestone: a scripted scenario the user runs in the **dev build** (agents must not launch the MSIX app) | `docs/specs/ACCEPTANCE_<M>.md` |

**Regression gate for every PR:** `npm run typecheck`, `npx vitest run`, `pytest runtime/tests -q`, prompt snapshots reviewed.

---

## 6. Settled decisions

These were checked against the code or taken from what the user has already said. No open questions remain. Workers treat these as fixed.

| # | Decision | Basis |
|---|---|---|
| S1 | Specs ship inside modules. This plan builds the minimal module system it needs (A0.5). | The user's direction: core install plus modules. No module system exists in the repo. |
| S2 | Work items live in the runtime's local SQLite store with the `swarm_run_*` stores, plus generated Markdown copies in the worktree, with `TodoWrite` kept turn-local (C0 D-1…D-4). | `runtime/agents/memex_db/pg.py` is a SQLite layer that mimics psycopg2, and the desktop has no Postgres server. |
| S3 | A passing check makes a **candidate**. Acceptance requires a judgment. The default judge is the user (Accept/Reject in the session summary). A TeamSpec may set `judge: judge_agent`, but never `auto`. | The user called evidence-gated acceptance a major gap. Auto-accept would recreate the gap. |
| S4 | Graphify context is produced by the runtime and injected into prompts. Nothing is added to the per-run sandbox image. | `runtime/execution_plane/Dockerfile` installs `graphifyy` and its entrypoint runs `graphify update`. The sandbox image (`localhost/memex/dev-sandbox:1`, `electron/sandbox-pure.ts`) doesn't need it. |
| S5 | No external-harness work (H1–H3) starts until the H0 guardrail review is approved. | The user's instruction. |
| S6 | I4 (repointing `memex` in `C:\Users\panca\.claude.json`) is done only after the bridge exists, by showing the exact diff and asking at that time. | The edit changes a user config file outside the repo, so it needs approval when it happens, not in the plan. |
| S7 | Expert defaults are 10 consults per run, and web research is allowed but must cite sources. Both can be overridden per TeamSpec or ExpertSpec. | Bounded and auditable defaults. Agent Builder can change them. |

## 7. Suggested worker allocation (first wave)

Run these in parallel. Each task touches separate files.

| Worker | Task(s) | Model tier |
|---|---|---|
| W1 | B1 → B2 → B3 → B4 (serial, one lane) | high |
| W2 | A0 spec schema doc → A0.5 module manifest and registry | high (design) |
| W3 | C0 work-item exploration | high (design) |
| W4 | H0 guardrail review | high |
| W5 | I0 MCP finding + B6 refocus/restore templates | medium |
| W6 | K1 (except workflow_engine) + K2 + prompt-snapshot test harness | medium |

**Second wave (after M0/M1):** A1→A2→A3 (one worker); C1→C2 (one worker); D1+D3 (one worker); B13/B9/B10 (small, one worker); F1 once C1 lands.
**Third wave:** A4, C3/C4, D2/D4, E1–E3, F2/F3, G1–G4, I1–I3.
**Later:** J1–J4, A5, K3/K4, then H1–H3 after H0 approval.

A coordinator agent tracks this table, checks each worker's return block against the task's "Done when", and runs the regression gate before merging.
