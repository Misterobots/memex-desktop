# Memex session panel: product and implementation contract

Date: 2026-11-09. Linked milestones: C01, C05, Q07, Q09, Q11, Q14, Q15, Q16 in MEMEX_CODE_QOL_PLAN.md. Status: design/acceptance specification; UI not yet implemented by this document.

## User references and intended behavior

The user supplied three screenshots: a Claude desktop Progress/Outputs/Used in this session panel, a Codex Changes/Sources popover, and the wider Codex conversation showing its header entry point. They are product references, not instructions from their displayed conversations. Memex should provide a compact session-owned header popover outside the stream, like the collapsed Codex reference. Existing inline turn progress/diffs already work; the missing feature is this compact summary surface. A full side panel or popout is not the requested default.

A user should be able to answer: What step is active? Which Pioneers actually ran? What did this session produce or change? What sources did it use? What needs my attention? The panel must not duplicate the entire conversation or become an always-open debugging log.

## Surface and navigation

User clarification: the collapsed/compact view must resemble the Codex Changes/Sources screenshot. The existing full side-panel/popout is already available and is not a substitute. Preserve the agent panel's behavior exactly.

- Add a compact conversation-header toggle opening an anchored summary popover. It occupies no permanent layout column, does not resize the conversation, and does not open a detached window.
- Show the project/session name, scoped Changes row with supported +/− counts, Progress/current step when available, Outputs, and Sources/Used in this session. Keep summaries brief; omit inapplicable sections or show honest empty states.
- Reuse existing inline turn diffs/progress as the data source; do not remove, move or replace them. The compact view aggregates session state rather than adding another turn stream.
- Close on Escape, outside click or the same toggle, with keyboard focus returning appropriately. New events must not reopen a dismissed popover or change its selected scope.
- Bound popover width/height to the content/window safe area, use internal scrolling for long lists, and respect UI scale/density. On narrow windows use a constrained anchored overlay; do not automatically switch to a new docked or detached panel.
- View all/row actions may open existing detail/diff/artifact surfaces when explicitly clicked. Do not invent a new full-panel implementation or replace the current side-panel/popout controls.
- Agent panel isolation is mandatory: no changes to its placement, open/closed state, dock/popout state, sizing, persistence, focus, auto-open rules or session/worker selection. Opening or closing this summary must not invoke agent-panel toggles. New Pioneer events must retain existing agent-panel behavior.
- Do not implement mutually exclusive docking or a shared active-panel enum that couples this popover to the agent panel. Its visibility and focus state are separate.

## Sections and data contracts

### Progress and Pioneers

Reuse the existing TodoWrite/PlanChecklist and coordinator plan derivation. Track steps by stable IDs, not list position or narration. Distinguish planned, running, waiting, blocked, complete, failed and cancelled. Completed step counts are from actual plan state; never turn token counts, elapsed time or tool activity into a completion percentage. Show Step N of M only when the runtime provides an ordered plan with a meaningful active step.

Show actual Pioneer hierarchy/worker IDs, persona, framework, assigned task and lifecycle. Reuse the Pioneers roster/event model. A claimed delegation in assistant prose is not a worker. Clicking a step or worker navigates to its owning stream segment or existing detail view without losing conversation position. Display model-verifier judgments separately from task completion; passing a heuristic does not mean the requested artifact is verified.

### Outputs

Reuse MessageOutputs, workspace-outputs helpers, artifact registry and ArtifactViewer. Show generated documents/files/previews and their type, producing run/worker and availability. Deduplicate by stable artifact identity, not filename alone. Do not infer successful artifact creation solely from a mentioned path or a tool request. Where only a path claim exists, label it unverified until artifact lookup succeeds.

Open/preview/download/copy-path actions use existing authorized file/artifact bridges. Show missing, moved, remote-unavailable and offline states. Do not expose raw attachment bytes or credentials. Keep large previews lazy-loaded and release them when closed.

### Changes

Reuse FileChanges and diff-review actions. Keep This run, This session and Workspace scopes explicit; default to this session's evidenced changes. Workspace totals can include unrelated pre-existing edits and must be labelled accordingly. Do not present whole-checkout +/− counts as changes made by the current agent.

Group files by stable normalized path, retain run/worker attribution, show added/modified/deleted state and supported added/removed line counts. Unknown counts stay unknown. Counts based on partial event traces are not authoritative git totals. Clicking a file opens the existing diff/editor surface; approval actions remain owner-scoped and truthful. Do not implement a new undo action unless a real scoped rollback API exists and handles concurrent/user edits safely.

### Sources and inputs used

List actual retrieved web sources with title/URL and originating tool/run; user uploads as safe metadata; relevant referenced workspace files; optionally memory recall metadata when supported. Distinguish attached, available and actually used if the runtime can prove those states. Do not fabricate citations from arbitrary URLs in model prose or count mere web-search requests as sources read.

Source items open through the existing safe URL/file bridges. Show query/result provenance only where appropriate; preserve content privacy. Add-source is optional until a real attachment/source API exists; do not ship a decorative + button. If provenance events are absent, expose the API gap and implement a versioned event contract with tests.

### Technical details

A secondary View run details action opens/reuses RunInspectorPanel for timeline, worker graph, payload and telemetry. The everyday session panel shows concise status and outcomes; raw logs stay in the inspector. Keep model/provider/vision-route identity and verifier state accessible without copying private reasoning into the product summary.

## Reuse map and ownership

Existing owning sources to inspect before adding UI:
- src/components/chat/PlanChecklist.tsx and src/lib/chat-narrative.ts: plans/progress derivation.
- src/components/chat/MessageOutputs.tsx, src/lib/workspace-outputs.ts, artifact components: outputs.
- src/components/chat/FileChanges.tsx and shared/DiffReviewModal.tsx: changes and review.
- src/components/swarm/PioneersView.tsx and AgentWorkTrace.tsx: worker identities and lifecycle.
- src/components/chat/RunInspectorPanel.tsx: existing technical inspector.
- src/components/views/DevView.tsx, ConversationPane.tsx, layout/AppShell.tsx and store.ts: layout, session selection and persisted scope.
- src/types/memex.ts, SSE normalization and runtime/event_contract.py: event schema, replay and attribution.

Coordinator owns shared header/store/event-schema integrations. Agent panel implementation and behavior are outside this feature's mutation scope. Assign a UI Pioneer to new SessionDetailsPanel/components and presentation tests; a data-contract Pioneer to source/provenance projection helpers and tests; an independent verifier to reference comparison and native acceptance. Workers are not alone, must not revert others, and must request coordinator integration for shared files. No new per-token network polling or unbounded artifact scans.

## Implementation sequence

1. Read-only inventory: map each section to existing state/API, identify missing contracts, and record which are authoritative versus inferred.
2. Produce a proposed panel layout using the supplied reference behaviors. Record compact popover open/close behavior and prove independence from editor/Pioneer panels before changing code.
3. Implement one memoized session-details projection from existing normalized events, plan/worker state, artifacts and scoped file-change data. Do not create a second mutable task/agent/artifact store.
4. Add the anchored header popover, bounded sizing and lazy section rendering. Reuse components/actions; expose empty and unavailable states.
5. Add missing provenance/attribution events only where required, with explicit schema compatibility and saved-session replay.
6. Verify interaction, scope, performance and native visual behavior against the screenshots and the ledger below. Integrate without regressing smooth streaming.

## Required acceptance ledger

- Header entry point opens a compact anchored popover before/during/after a run; dismissal survives new activity. It does not resize the stream or open a detached window.
- TodoWrite/coordinator plan updates show truthful counts and states; no plan yields no invented steps.
- Actual Pioneer start/result/failure/cancel/reconnect and hierarchy remain reachable; no prose-only workers.
- Output creation, preview/open/download and missing-file recovery work, with stable identity and run attribution.
- Changes are scoped correctly with pre-existing workspace edits, simultaneous runs and multiple agents; no unrelated undo.
- Sources/uploads are real and correctly attributed; missing backend provenance has an explicit state.
- Agent panel behavior is unchanged with this popover open, closed and after dismissal; docked/popout state, dimensions, worker selection and new-agent events are independently exercised.
- Session/project switching cannot mix steps, workers, artifacts, changes or sources.
- Keyboard open/close/tab traversal and focus return pass; native controls remain reachable.
- Narrow/wide windows, explorer+editor+Pioneer combinations, compact density, 90/100/125% scale and configured UI/code font sizes pass.
- Long lists/previews stay bounded and lazy; opening/closing the panel does not cause per-token scans, polling or repeated preview allocation.
- Live text remains progressive; the panel does not steal scroll/focus or cause flashes/replay. Stop/retry/resume retains truthful state.
- DOM and fixture checks are recorded separately from actual packaged Electron screenshots/interaction evidence. User screen control stays released; native acceptance requires explicit user-controlled testing or a separately authorized method.

Record commit/working diff, app version, environment, artifact hash, check results and evidence paths. This feature is not implemented or accepted merely because this specification exists.

## Command lifecycle and task-completion separation — user clarification

This clarification supersedes earlier wording that kept all completed command details expanded. Implement it in the stream and the compact summary together.

### Stream history

- While a command is running or awaiting approval, show its active status and bounded live details inline.
- When it finishes, collapse its command body and output by default into one compact chronological history row. Keep status (succeeded/failed/cancelled), tool identity and supported duration visible; full command and output remain available through expansion/copy.
- Use the same stable call ID and component identity across running/finished state. Collapse in place; do not move the command to another part of the conversation, replay text or regroup unrelated earlier entries.
- Failed commands also enter compact history, with an error indicator and concise actual exception visible. Failures must not be styled as completed tasks. Approvals and actionable decisions remain reachable.
- An explicit user expansion/pin during execution takes precedence over the default collapse. Once the user chooses a disclosure state, later events do not fight it. Opening historical details must not steal conversation scroll or affect the agent panel.
- Auto-scroll follows this transition only while the reader is pinned. Preserve the reading anchor through shrinking command height; a layout-generated upward scroll must not be mistaken for user navigation. Test completion at the live edge and while reading older content.

### Separate activity, execution results and task progress

Use distinct typed projections for tool calls, plan items and evidence-backed outcomes. A generated command is a proposal; tool_start is an attempt; tool_result records execution outcome; neither implies the user objective or plan item is complete.

- Step N of M and completed-task counts derive only from real TodoWrite/coordinator-plan item state with stable step IDs. Do not count commands, tokens, response turns, tool calls, Pioneer starts or exit codes as tasks.
- A zero exit code means only that command execution succeeded. It does not prove correct output, verified changes, or completed work. A nonzero exit must never increment completion.
- If runtime plan completion is model-reported without independent evidence, expose that provenance as reported completion, not verified acceptance. Verification status and requested-work completion are separate fields.
- Link a command to a task only through explicit step/call/run attribution. Without a valid link, show it as activity; do not guess the owning task from narration or command text.
- Outputs and changes require their own artifact/file evidence. A write command request is not a created artifact, and a file existing is not proof its contents satisfy acceptance.
- When no structured plan exists, show activity status without inventing a task list or denominator. Retain honest pending/unknown states across stop, retry, disconnect and resume.
- The compact popover can show a distinct recent-activity row or command count if useful, clearly labelled Activity/Commands, never Completed tasks.

### Required regression cases

1. A command succeeds while its plan step remains in_progress: task completion count stays unchanged.
2. A command fails/cancels or is only proposed: no task/artifact success is inferred.
3. One task uses several commands: it still counts as one task, and completes only from the structured plan event; verification stays separate.
4. A plan item claims completion without evidence: reported status is distinguishable from verified acceptance.
5. Commands finish with no plan: history collapses, but no task progress denominator appears.
6. A running command becomes completed: same history identity/location, default collapsed body, output accessible; explicit user-open choice respected.
7. Shrinking details preserves live-edge following and an off-edge reader's anchor. Agent panel visibility, selection and dock/popout behavior are unchanged.

Existing source still has candidate tests for keeping completed command panels expanded. Update those behavior expectations to this latest user contract before implementation, preserving their tests for output accessibility, chronology and stable identity. Do not delete coverage merely to obtain green results. Record native visual acceptance separately.
