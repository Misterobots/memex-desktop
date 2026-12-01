# Memex Code recovery: coordinator context and implementation contract

Date: 2026-11-09. Owner: user. Execution surface: Memex Desktop, Code mode, this repository mounted at `/workspace`.

## Objective

Recover a coherent agentic Code execution path: solver/verifier/corrector behavior, Pioneers, JWT-ACE authorization, Langfuse observability, smooth streaming, and efficient resource use. Preserve capability and existing user work. Establish what actually executes, not merely which modules exist. Use ChatGPT and Claude Code desktop as behavioral references for streaming, not pixel-copy targets. Evaluate application platforms after measuring the improved Electron app; migration is not authorized by this plan.

This is a coordinator assignment using real `Task` Pioneer calls. Read the companion starter and existing `MEMEX_CODE_QOL_PLAN.md` first. Retain original milestone IDs C05, Q11, Q14, and Q15. The work packages below are subdivisions, not newly completed milestones.

## Repository and release identity

- Host checkout: `C:\Users\panca\Documents\Github\memex-desktop`.
- Branch at handoff: `ccr-a4a24fed-5k553t`; committed checkpoint `f7345bff8b991aec84656f1044c4ad7fb6842524`.
- Significant later working changes exist. Inspect `git status` and diffs before acting; preserve them. Local `runtime/agents/context_sessions/**` files are user conversation data, not source; leave out of commits and packages.
- 0.1.198 was packaged from that checkpoint. 0.1.199 includes later telemetry/attempt/scroll changes. 0.1.200 was packaged from a later working diff with the new process verifier and stream changes. Do not assume the running app uses 0.1.200: establish executable identity and installed bundle hashes.
- 0.1.200 artifact: `release/package-0.1.200/Memex Desktop Setup 0.1.200.exe`; SHA256 `04CBE0DEBE0DE681948486DCA4269D6BE2F58F2620FDB4F48A5757A618DCF86D`. Its `build-evidence.json` records checks and limits.
- Pioneer completion enforcement added for this handoff is later than that artifact. A matching runtime/build is needed before claiming that enforcement was tested.
- User will install releases. Do not push, publish, install, restart their active app, or take screen control as part of this assignment. Ask for the specific native acceptance capability only if required; continue independent work. Native acceptance stays pending without evidence.

## User-reported failures and corrections

1. Qwen repeatedly returned rejected FModel instructions. Repeated submissions were the user stopping the model and correcting it, not an automatic resubmission bug.
2. Live text arrives in large visual bursts; thinking/tools reorganize and collapse; auto-scroll fails.
3. The reported “max tries” text was actually “I'm stuck. How would you like to continue?” with a traceback heading. It is the heuristic progress guard, not proof of reaching the hard iteration cap.
4. Another run kept inspecting the same binary facts while changing commands/report labels, receiving positive progress scores. The user stopped it.
5. UI sizing appeared inconsistent. Assistant markdown/composer used 1.071rem versus 1rem user text; source now uses a shared configured font variable. This explains a 7.1% discrepancy, not every possible scaling issue.
6. EmbeddingGemma 2 is the intended embedder. Image embedding capability does not make a text answering model vision-capable. Preserve the embedder and existing vector store; no migration/re-embedding is authorized.
7. User expects the RL loop, JWT-ACE, intelligence/performance work, and Langfuse visibility to operate together. Earlier reports overstated recovery; tests and packaging have not established installed parity.

## Findings established from owning source

### Execution routing and RL

- `runtime/agents/main.py`: `_routes_to_dev_harness` and `_dev_harness_stream` handle Code before the old `church.py`/Architect route.
- `runtime/agents/mars_loop.py`: original `MarsRLLoop` remains. `handlers/architect.py` and `handlers/devops.py` still invoke it.
- Original loop exposes draft count, verifier runs, correction passes, time budgets, trace/reward metadata. Its `LogicVerifier` uses substantial heuristic alignment/coherence/AST checking with optional safety model. Do not describe this as evidence of online learning or trained semantic progress judgment.
- DevHarness had cheap progress rewards and final checks rather than full old-path parity. Text-level novelty and identical-call signatures did not reliably identify circular investigation.
- New, not yet live-qualified `dev_harness/process_verifier.py` performs an isolated no-tool judgment using the current model provider. Router `review_progress` exposes it. Loop calls it every six turns or on a stall signal and for final candidates, supplies up to eight tool results, validates cited tool IDs, requests corrections, and surfaces unavailable/invalid judgments. It is inference-time verification; no weight updates occur. Same-model correlated-error risk remains.
- A failed reviewer currently fails the run explicitly rather than silently passing. Timeout is 60 seconds. Review cost, failure UX, escalation, cancellation and configuration need qualification.

### JWT-ACE

- `security/authorization_middleware.py`, token issuer/validator modules, agent cards, capability checks remain.
- `_run_mcp_tool` in `main.py` mints an ephemeral agent card and token for mounted MCP execution.
- Observed runtime logs show parse-only authorization allowing missing bearer tokens. This does not establish enforced protection. Do not blindly switch enforcement and lock the desktop out; first inventory identity/token transport and local versus hosted policy.
- DevHarness approval/permission gates and ACE enforcement are distinct. Preserve both, including owner scoping, replay policies, plan mode, protected paths and install approval.

### Observability

- Old MarsRL creates Langfuse observations and reward scores; DevHarness did not show equivalent coverage in the inspected path.
- Local logs recently added are not Langfuse integration. Confirm actual trace arrival and score linkage on the configured Langfuse instance before claiming observability restored.
- Local log: `%APPDATA%\memex-desktop\logs\harness.log` (rotating). Desktop journals: `runs.jsonl`, `run-events.jsonl` (bounded/compacted). Do not copy their full user content into handoff evidence.
- Added telemetry: runtime `[dev_turn]`, `[dev_tool]`, `[dev_verifier]`, `[dev_stop]` correlated with runtime run ID; desktop `generation_timing`, `renderer_batch_timing`, `stream_summary`. Includes counts/gaps/first delta/store-apply timing. These do not measure React commit, layout, paint, GPU load or prove provider buffering. Add those missing measurements proportionally.

### Streaming and resource work

- OpenRouter live deltas now have attempt IDs; coalescing respects attempts. Rejected drafts should not erase prior accepted turns.
- Markdown renderer component definitions moved to module scope; unchanged content is memoized. DOM test preserves existing code block and scroll state while later prose updates.
- Live timeline remains chronological and is retained at completion once presented live; thinking disclosure/terminal DOM tests pass. Historical reload presentation still needs review against this contract.
- Multiline terminal commands now have bounded scrollable height; outputs remain accessible. Check keyboard access, copy and large input/output cases.
- ConversationPane follows content resize and data updates, preserves manual reader position, updates before paint, disables browser overflow anchoring, and keeps Jump to latest after completion. Check wheel, scrollbar, keyboard, nested terminal scrolling, window resize and post-completion.
- SSE decoder now yields cooperatively after ~4ms while preserving frame/approval order; composer batches at 32ms. These are candidate implementation changes, not proven smooth native behavior.
- Local persistence now delays serialization as well as disk writes, with pending-state reads/removal/unload flush. Validate quota failure, crash/recovery, retained data references, cleanup and cross-window behavior.
- Synthetic 200-update / 1.63MB snapshot benchmark: repeated serialization 203–234ms vs one deferred serialization 0.9–1.7ms. No whole-app speedup claim.
- Old-build snapshot ~654MB resident across four Memex processes; a five-second sample ~0.62% of one CPU core. Not matched before/after and excludes attributable runtime/model costs.

### Vision

- Composer checks `/api/v1/vision/route`; runtime `providers/vision_bridge.py` selects direct, local bridge or unavailable. User can assign a local vision assistant; default installed fallback candidates are capability checked.
- Bridge labels observations and keeps selected main model. Unknown capability is not native vision support. Runtime rechecks before inference.
- OpenRouter catalogue and Ollama capabilities are supported in the candidate helper; broader hosted provider support is incomplete.
- Original-image follow-up retention is unresolved. Current direct non-Code path and bridge need capability/memory/history/ownership/cancellation/cost review. Do not silently drop images or bypass existing features under the guise of routing.
- Structured image content formerly hit a string-only `/plan` check; candidate source fixes text extraction. Verify `/plan` retains image parts and read-only behavior.

## Reproducible live evidence

- Run `c721be59-281b-4d2e-b37b-c656d0c5922e` (13:12–13:14 local): repeated parsing/offset errors, then stuck clarification. Heading-only exception message was unhelpful; candidate failure-summary code extracts actual exception.
- Run `4ed85f99-a805-40a3-b5c9-22b4ebee3d5a`, trace `dev-894553068a3640b6adcfad6e95cd968e` (started 13:43:08 local): user stopped it at 13:51:01. First delta 2,117ms. By turn 18 >2,100 fragments / ~7,100 chars; renderer batch reached 588 events; synchronous store apply <=2.3ms. Long gaps span tool work and subsequent model calls and cannot isolate provider buffering. Several successive unchanged binary dumps still earned +0.35. Preserve as a replay case, not as a pass.

## Required implementation sequence and Pioneer ownership

The coordinator owns shared integration in `runtime/agents/main.py`, final merge, plan ledger, acceptance decisions and release. Workers must state ownership, know they share a workspace, never revert others, and avoid editing coordinator-owned files. Child Pioneers cannot spawn children. Current Task execution is awaited/sequential; do not claim concurrent execution merely because several tasks were requested. Any parallel scheduler is a separately reviewed enhancement, not assumed capability.

1. **C05 routing/parity inventory — Architect Pioneer (first_principles), read-only.** Trace Code, Chat, Collective, Gauntlet and child-agent routes. Build a matrix for solver, drafts, verifier, corrector, routing/escalation, memory, ACE, approvals, tracing, rewards, cancellation and recovery. Evidence: concrete call sites plus bounded executable checks. Deliver missing/bypassed/active/unknown classifications and proposed integration seams; no code edits.
2. **C05 security — Security/Verifier Pioneer (falsification).** Own `runtime/agents/security/` and security-specific tests. Inventory token issuers/consumers and identity translation. Propose local/hosted enforcement policy before changing it. Test expired/invalid/wrong-audience/wrong-owner/capability-denied requests, middleware-to-tool propagation and safe local bootstrap. Coordinator integrates desktop transport/main routing. Never log tokens or change live deployment policy without current authority.
3. **C05 observability — Analyst Pioneer (evidence_ladder).** Own a new scoped runtime observability module and its tests; coordinator wires shared call sites. Establish trace/run/session/worker/attempt/turn/tool hierarchy. Export solver, verifier, correction, retry, approval, cancellation, failure, usage and latency events to configured Langfuse. Tie reward scores and evidence references to the correct observation; flush/shutdown safely. Redact content by default, bound queues and retries, and prevent telemetry outages from hanging tools. Prove actual receipt or label the external capability unavailable.
4. **C05 intelligence/process loop — Researcher/Coder Pioneer (presumption_of_error).** Own `dev_harness/process_verifier.py`, `progress.py` and their focused tests; coordinator owns loop/router integrations. Compare old MarsRL capabilities, decide supported restoration/replacement explicitly, and add semantic progress/correction with bounded costs and evidence references. Catch relabelled/reordered/repeated evidence, circular hypothesis switching, failed corrections and unsupported success. Preserve genuinely useful investigation. Define same-model versus dedicated-verifier policy, fallback/error handling and reward-export semantics. No claims of learned RL without a real training/reward-model path and evidence.
5. **Q11/Q14/Q15 stream presentation — UI Coder Pioneer (evidence_ladder).** Own chat presentation components, ConversationPane and tests; coordinate InputBar/SSE integration with coordinator. Meet the streaming contract below. Add transport timing, render/paint/long-task measurements and an ordered synthetic SSE replay fixture. Avoid fake progress, artificial text rewriting, per-token disk writes, forced auto-collapse and large layout jumps.
6. **C05 efficiency — Performance/DevOps Pioneer (premortem).** Own `deferred-storage.ts`, store/persistence tests and resource measurement scripts. Measure matched idle, streaming, long-history and background workloads; separate renderer/main/GPU/runtime/model. Preserve drafts/history/recovery, terminals, native integrations and embeddings. Inspect polling, sync serialization, listener lifetime, event growth and repeated renders. Produce before/after data and explain tradeoffs; don't disable capability to hit a memory target.
7. **C05 vision — Coder Pioneer (first_principles).** Own `providers/vision_bridge.py` and vision tests; coordinator handles shared composer/request hooks. Complete trustworthy capability metadata and default/per-model assistant assignment, direct and bridge paths, identity disclosure, image retention/follow-ups, ownership, invalid data, unavailable models, cancellation and model-memory cost. Preserve main model, embedder, memory and mode behavior. No hidden cloud transmission or silent model substitution.
8. **C05 independent acceptance — Verifier Pioneer (falsification), after integration.** Own acceptance reports and regression fixtures, not implementation files. Review original contract; replay the failed cases, challenge evidence claims, exercise refusal/cancel/reconnect paths, return failures to owners. Distinguish mocked tests, real helpers, packaged checks and installed native acceptance. A worker saying “passed” is not a pass without artifacts.
9. **Release — coordinator with DevOps Pioneer (evidence_ladder).** Run proportional suites, review actual diff and acceptance ledger, commit only authorized source, package once behavior is qualified. Exclude sessions/secrets; record exact commit/working diff, version, executable/bundle identity, hashes and check results. User installs. No push/publish by default. Open native acceptance remains open.
10. **Platform assessment — Architect Pioneer (inversion), after measurements.** Compare improved Electron against Tauri/WebView2 and at least one suitable alternative using actual PTY, filesystem, browser surface, sandbox, update, accessibility and packaging requirements. Use current primary documentation. Replacing the shell does not remove model/runtime cost or renderer bugs. Recommend retain/prototype/migrate with measured benefit, migration cost, portability risks and a reversible prototype scope. Do not begin migration.

## Streaming behavior contract (Q11/Q14/Q15)

- Show incremental text as received; no waiting for whole answers, duplicate replay or giant replacement flashes.
- Stable prior prose/code/tool DOM and disclosure state during updates and completion.
- Follow live edge only while pinned. Preserve reading position after user navigation; retain explicit Jump to latest after completion.
- Keep published thinking distinct from answers; do not expose private reasoning that the provider did not publish.
- Tools retain chronological identity, status, attribution and usable bounded inputs/outputs; no moving/collapsing panels while read.
- Accepted response once; corrected/rejected drafts explicitly replaced without erasing earlier accepted material.
- Test partial UTF-8/SSE frames, bursts, async approvals, disconnect, stop, resume, long output, resized windows, scaling and panel combinations.
- Measure native Electron behavior; browser/DOM fixtures alone are not installed acceptance. User screen control stays released.

## Coordinator execution and acceptance rules

Before edits, record dependencies and expected user behavior in the existing plan/linked ledger. Start with at least two real Task calls for the routing audit and independent security/observability audit. Use a separate independent verifier after implementation. Hand each worker the original contract, exact files, bounded output format and failure cases. Tell every worker it is not alone and must preserve unrelated work. Require returned files, checks, artifacts, unresolved findings and next action. Track planned/running/blocked/implemented/verified/packaged/installed separately. Prevent conflicting writes by sequencing owners; do not call sequential dispatch “parallel”.

For each claimed restored integration, require: owning source; actual route; configuration identity (no secrets); passing and failing behavioral checks; captured runtime/trace evidence; version/commit; packaging identity; installed acceptance status. A clean tree or build is not sufficient. Record inability to reach Langfuse or native UI specifically, without certifying a pass. Never silently redefine acceptance to match the implementation.

## Evidence deliverables

Create `evidence/<date>/agentic-recovery/` containing sanitized routing/parity matrix, Pioneer execution manifest, test/replay results, trace correlation report, JWT-ACE allow/deny matrix, bounded resource measurements, native acceptance ledger and release manifest. No credentials, raw tokens, user prompts, image payloads or unrelated conversation data. Keep raw sensitive logs in their existing local owners; reference narrowly by run/trace ID when needed.

A Pioneer execution manifest records task call ID, actual worker ID, parent run, persona/framework, assigned files, status, results and verification evidence. If only the coordinator model ran, mark delegation failed.

## Known checks, not final acceptance

Before this handoff: 0.1.200 full desktop suite 136 files / 1,140 tests passed; 31 focused runtime checks passed; typecheck and packaging passed; verifier runtime files matched packaged hashes. Later Pioneer-enforcement changes need their own checks/build. Live recovery, Langfuse receipt, enforced ACE parity, smooth native streaming and matched performance remain open. Do not inherit a green result across changed behavior without rerunning relevant checks.

## Running this handoff

Install the matching 0.1.201 candidate before testing the opt-in completion guard (user performs installation). Open this repository in Memex Code, start a fresh Code conversation with implementation permissions, then paste the full contents of `MEMEX_AGENTIC_RECOVERY_STARTER.txt`, including its first marker line. That marker is recognized only on the current coordinator request, after the composer's recovered-evidence envelope. Ordinary Code prompts are unaffected. The guard requires two successful Task returns and allows one reminder before failing an unsupported completion claim. It does not bypass approvals, create concurrency, prove every work package completed, or enforce persisted delegation counts across recovery requests. The coordinator must independently reconcile the Pioneer manifest on resume. Treat this as a tested source contract until actual worker events are observed in the matching installed build.

## Additional authorized product work: session details panel

The user supplied Codex and Claude desktop screenshots as references for a panel collecting Progress, Outputs, Changes and Sources/Used in this session. Treat `docs/handoffs/MEMEX_SESSION_DETAILS_PANEL_SPEC.md` as part of this coordinator contract (C01/C05/Q07/Q09/Q11/Q14/Q15/Q16). Assign a UI Pioneer and a data-contract Pioneer with non-overlapping ownership, reuse existing plans/outputs/diffs/worker roster/inspector, and verify the supplied reference interactions. This is a planned implementation item, not already implemented. Keep backend/provenance gaps explicit and native acceptance distinct.

Panel clarification supersedes earlier docking language: the requested default is a compact anchored session-summary popover, with no conversation resizing or detached window. Existing full detail surfaces can be explicitly opened from it. Preserve agent panel behavior exactly; do not couple panel state. See corrected MEMEX_SESSION_DETAILS_PANEL_SPEC.md.

Latest user command-history/task-projection contract is in MEMEX_SESSION_DETAILS_PANEL_SPEC.md: completed command bodies collapse in place by default, with stable call identity, status/error summary and expandable details; respect explicit user disclosure choice. Earlier blanket keep-expanded instruction is superseded. Command proposal/attempt/exit success is not task completion or artifact verification. Plan counts derive from structured plan states; reported completion remains distinguishable from verified acceptance. Coordinator must update earlier candidate UI expectations while preserving chronology/accessibility coverage. Agent panel remains independent.
