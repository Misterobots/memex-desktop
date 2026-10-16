# Memex Code: comprehensive desktop experience plan

Date: 2026-09-12 (plan origin); current checkpoint: 2026-10-15.
Status: Approved and in progress. Current inspected source is `77340fe` on `ccr-a4a24fed-5k553t`; full milestone and installed acceptance remain incomplete.
Baseline: the original audit baseline was source commit `ce1574e`. Current package version is `0.1.141`; package and installed-build evidence is recorded in “M0 current checkpoint” below. This does not imply installed acceptance.

Revision 2: expanded from the initial layout/QoL audit into the complete Code-mode experience backlog. The Q01–Q16 findings remain the evidence register, not the limit of scope. The workstreams and master delivery order below govern the comprehensive plan. All proposed additions require implementation approval; their inclusion is not a claim that they are missing or broken in every existing route.

## Mode contract fix (2026-09-22) — Code mode, Collective as perspective research, runtime gate

Reported by the user: the Code composer offered only **Collective** and **Gauntlet**, and `/research` there did not produce the Perspectives pipeline. Three defects, one per layer, the middle two invisible from the client:

1. `CODE_MODES` had been narrowed to two entries by `833d621`, whose stated purpose was to *add* Gauntlet to Code. No mode meant "just code", so the workspace's ordinary case had to pass through an orchestrator.
2. No `MemexMode` carried `swarm_mode` **and** `research_mode` together — the only combination that selects Perspective Research Mode (`agents/coordination/orchestrator.py`: `_use_perspective_mode = research_mode`, reachable only through the coordinator). `research` alone is a single librarian agent; `swarm` alone is build orchestration. Perspectives were therefore unreachable from the desktop from *any* workspace, not only from Code.
3. The runtime half differs by tree. In `Memex_Core` — the one `agent_runtime` actually mounts for this client — DevHarness is guarded by `_is_swarm_turn`, which exempts `swarm_mode`, so a Collective from Code *did* reach the coordinator; it simply never carried `research_mode`, so it took the coordinator's build path and produced no perspective matrix. In `Agent_Swarm` the gate is only `dev_mode and stream and not gauntlet_mode`, so `swarm_mode` and `research_mode` are both discarded before routing and the request never leaves DevHarness. Either way nothing in the transcript revealed the mismatch, because the desktop sends flags rather than a mode string.

Implemented (desktop commits `29990ad`, `8135d3a`, `9f80159`, `12b0eee` on `fix/pioneers`; runtime commit `9c9ce26` on `feat/code-gateway-gpu-arbitration`):

| Repo | Change |
| --- | --- |
| `memex-desktop` | `MemexMode` gains `code` with `MODE_FLAGS.code = { dev_mode: true }`; `MODE_FLAGS.swarm` becomes `{ swarm_mode, research_mode }`; `CODE_MODES = [code, swarm, gauntlet, plan, think]` with Code as the Code workspace default; picker dot and description copy; `/build` re-targeted to Code, `/collective` added, `/swarm` retained as the legacy alias, `/flow-audit` and `/flow-scaffold` re-targeted to Code, `/research` description corrected; an unoffered slash command now surfaces an inline notice instead of silently leaving the mode unchanged; scheduled "Run in Collective mode" carries `research_mode`; the CAD composer locks to Code instead of Collective. |
| `Agent_Swarm` | `_routes_to_dev_harness()` extracted from the inline condition and made to yield to `swarm_mode`/`research_mode` as it already yielded to `gauntlet_mode`; `TriggerTaskConfig.research_mode` added and forwarded to `chat_swarm()` by the trigger scheduler. |

Acceptance ledger — implementation and verification remain separate columns:

| Item | Implemented | Automated verification | Packaged build | Installed acceptance |
| --- | --- | --- | --- | --- |
| Code mode sends `dev_mode` and no orchestrator flag | yes | `collective-contract.test.ts` (flags and request body), `desktop-interactions.test.tsx` (composer default) | `0.1.108` bundle probed | **not performed** |
| Collective carries both orchestration flags, including from Code | yes | the same two files | `0.1.108` bundle probed | **not performed** |
| Code picker is no longer two entries | yes | `desktop-interactions.test.tsx` picker case | `0.1.108` bundle probed | **not performed** |
| Unoffered slash command states itself | yes | `desktop-interactions.test.tsx` `/research`-in-Code case | `0.1.108` bundle probed | **not performed** |
| Scheduled Collective carries `research_mode` | yes | `desktop-interactions.test.tsx` schedule cases | `0.1.108` bundle probed | **not performed** |
| Runtime gate yields to a coordinator request | yes | 3 source-level pytest cases; the 8 behavioural cases **skip** here because `prometheus_client` and `agno` are not installed on this machine | **n/a** — the edited tree is not the one mounted by `agent_runtime`, and it is not part of this installer | **not performed** |

**Packaged build (2026-09-22).** Installer `release/Memex Desktop Setup 0.1.108.exe`, 84,196,149 bytes, SHA-256 `d48b57500587d81def59f15cb0c941d0cdb7b2c30aa9fb1e9123f02aa9e6676b`, produced at commit `fc812af` by `npm run package` (typecheck → vite build → electron-builder; electron 31.7.7, win32/x64, `node-pty` rebuilt). `release/latest.yml` declares `version: 0.1.108` with SHA-512 `ovaJ6PXdEKFJ1zv7ooR4+Q6iebXAISCal5I7YxryxrW66M7b+hISuwL8wOLPrbWY7dIjWjQKd43BvzbHEOSKww=`, which matches the hash recomputed from the file on disk. Content probes against the bundled `app.asar` (14,807,741 bytes) found the shipped flag contract in minified form — `code:{dev_mode:!0}`, `swarm_mode:!0,research_mode:!0`, `research:{research_mode:!0}`, `gauntlet:{swarm_mode:!0,gauntlet_mode:!0}` — plus the `["code","swarm","gauntlet","plan","think"]` picker array, both new picker descriptions, both slash-notice strings, and the "Code with Memex" heading. `npm test` was green (172/172) at `2b27f7e`; the two commits since then changed only documents and the version string.

**That is a build-and-bundle check, not installed acceptance.** The installer has not been run, the app has not been launched from it, and no Code or Collective turn has been observed end to end in a packaged window. A hash that matches the manifest proves which bytes shipped, not what the running application does.

Validation at this checkpoint: `npm run typecheck` clean; `npm test` 37 files / 172 tests pass; `python -m pytest tests/test_dev_harness_routing.py` 3 passed, 8 skipped; `python -m py_compile agents/main.py` clean. One pre-existing test-hygiene defect was found while adding coverage and fixed: `desktop-interactions.test.tsx` never reset `workspaceDrafts` between cases, so an unsent draft leaked forward — the draft-isolation case only passed while no earlier case left a draft behind.

Open, and deliberately not claimed:

- **Runtime attribution, corrected after `docker inspect`:** both `agent_runtime` (`:8008`) and `agent_runtime_dev` (`:8009`) on this machine bind-mount `Memex_Core\agents` at `/app/agents`, and `uvicorn agents.main:app` runs without `--reload`. Nothing running mounts `Agent_Swarm/agents`. The `Agent_Swarm` edit is therefore correct-in-principle but **inert** for the Localhost and Home LAN profiles until that tree is deployed; the public "Memex Anywhere" profile is a separate deployment that was not inspected.
- **The desktop half did not depend on the runtime port at all.** `Memex_Core`'s DevHarness guard has always exempted `swarm_mode` (formerly via `_is_swarm_turn`, now `_routes_to_dev_harness`), so a Collective launched from Code reaches `church.py` → `COORDINATE` → `handlers/coordinate.py` → `orchestrator.py` Perspective Research Mode as soon as the client sends the second flag. The port was needed for Gauntlet, not for Perspectives.
- No perspective matrix has been watched end to end from either workspace, from either profile.
- Entitlement check on the live runtime, read-only `GET /api/v1/permissions` as `misterobots`: `research`, `code` and `chat` are all `true`, so Collective's new `research_mode` flag adds no access risk here. Note the two trees differ: `Memex_Core`'s `_enforce_chat_features` never requires a `swarm` feature and its `FEATURES` catalogue has no such key, while `Agent_Swarm` requires `swarm` and does list it. A Collective launched against a hosted profile whose policy denies `research` would 403 with `Feature access denied: research`.
- **Profile in use on this machine, read from `%APPDATA%\memex-desktop\config.json`:** `active` = `home-lan` → `http://192.168.2.101:8008`, default model `qwen3.8:27b`. `192.168.2.101` is this host, so that endpoint is the same `agent_runtime` container that bind-mounts `Memex_Core\agents` — i.e. the desktop's live pipeline decisions are made by `Memex_Core`, not `Agent_Swarm`. A fourth profile id exists in the file alongside the three seeds, so the profile list is user-extensible; none of the values printed here are secrets beyond the model name.
- The `Agent_Swarm` change was committed on 2026-09-22 as `9c9ce26` ("fix: let a coordinator request outrank the DevHarness preemption") on branch `feat/code-gateway-gpu-arbitration`, in that repo's own working tree. It is **not** what serves this client — `agent_runtime` mounts `Memex_Core` — and `Memex_Core` now carries the same helper independently (`_routes_to_dev_harness`, `_is_swarm_turn` retired), so the two trees agree on routing shape again. `9c9ce26` still matters only if `Agent_Swarm` is deployed somewhere, e.g. the un-inspected public `memex-anywhere` backend; otherwise it is correct code on the inactive side of the split.
- ~~`Memex_Core`'s guard exempts `swarm_mode` but not `research_mode`.~~ **Closed 2026-09-23:** the guard is now `_routes_to_dev_harness()` (`Memex_Core/agents/main.py:2466`, used at `:2546`) and its conditions include `and not request.research_mode` (`:2497`). Covered by a named section of `Memex_Core/tests/test_gauntlet_routing.py`.
- ~~Gauntlet is not implemented in the tree that serves this client.~~ **Closed 2026-09-23** in source: the port landed on `fix-sse-events` (latest commit `10d3c128`, arrived as a fast-forward merge of `worktree-keen-elm-b2e5f3`). `gauntlet_bar`/`gauntlet_handoff` fields and the missing-bar `422` (`main.py:2508-2522`), `_gauntlet_prompt` (`:697`), the immutable-contract block (`:2705-2720`), `chat_swarm(gauntlet_bar=...)` (`:2768`), the ctx hand-off through `church.py:491`/`:1344` into `handlers/coordinate.py:36`/`:130`, the critic verdict + repair + re-check in `coordination/orchestrator.py:1658-1797`, and the persistence in `swarm_run_store.py` (`:95` column, `:115` table, `:287` writer). **Live in the serving process as of 2026-09-23 — two notes remain:**
- **The port is live.** `agent_runtime` reports `running`, started `2026-09-23T13:10:37Z` — roughly ten hours *after* the merge that wrote the sources at `02:57:15Z` — still bind-mounted from `Memex_Core\agents`, still without `--reload`. Independent confirmation that the serving process holds the new code: its own `/openapi.json` `ChatRequest` now exposes 37 fields including `gauntlet_bar` and `gauntlet_handoff`, neither of which was declared before the port. The persistence half is real too — a read-only query through the store's own `_db()` finds `swarm_gauntlet_reviews` and `swarm_runs.gauntlet_bar`, so `record_gauntlet_review()` will not silently no-op. The verdict predicate was checked independently over 8 adversarial inputs with zero mismatches, including the trap case where a critic prompt merely *mentions* `VERDICT: PASS`: `(?:^|\n)[ \t]*VERDICT:[ \t]*PASS\b` correctly refuses it. No chat request was sent, so nothing spent GPU or wrote a run row.
- **The 43 new tests do not collect on a bare workstation, for a two-name reason.** Both `Memex_Core/tests/test_gauntlet_critic_gate.py` and `test_gauntlet_routing.py` gate their stubbing on `_ALLOWED_ABSENT`, which lists 12 of the 14 container-only modules the import chain needs; `ollama` (via `coordination/decomposer.py`) and `prometheus_client` (via `agents/metrics.py`) are absent, so collection aborts rather than silently skipping. Proven benign rather than assumed: supplying exactly those two stubs from outside the repo (a `-p` plugin; nothing written into the tree) makes both files collect and **all 43 pass in 2.86s**. The fix is the two names.
- ~~The same tests cannot be run in the container either.~~ **My claim was wrong and is corrected:** the runtime image mounts the *whole* repo at `/workspace` (`docker exec agent_runtime ls /workspace` shows `agents`, `tests`, `pytest.ini`, plus the plan docs), so the tests are reachable in-container after all — what the image lacks is the test runner (`python -m pytest` → `No module named pytest`). So this is not a mount problem and needs no compose change; it is a "does anything execute them" problem, and today nothing does: `.github/workflows/` holds only `docs.yml`. The guards run on the host (43 passed after the two-name fix) or in any environment that installs pytest; putting pytest into the production runtime image would be the wrong fix.

## 0.1.109 — residency duplicate-row fix (2026-09-23)

Reported by the user: three `nomic-embed-text` models resident on Lovelace, reloading after every unload. Verified state: `docker exec ollama_gpu ollama ps` lists **one** model — `nomic-embed-text:latest 0a109f422b47 323 MB 100% GPU 2048`, `expires_at` ~59 min out. Probing each address the client uses showed `localhost`, `127.0.0.1` and `192.168.2.101` all returning that same single load and `192.168.2.103` (Turing) returning none. So the three rows were one model seen through three addresses of the same daemon: `ollama:getLoadedModels` sweeps four addresses and deduped on `` `${m.name}@${base}` ``, a key that cannot collapse aliases. My defect, introduced with the VRAM indicator in `da9e460`.

Fixed in `7235f11` by extracting `electron/ollama-residency.ts` and keying on load identity instead (name, model digest, `expires_at`), which folds aliases of one daemon while keeping the same model genuinely resident on two daemons as two rows — the inverse failure mode of the old key. Four tests in `electron/__tests__/ollama-residency.test.ts` cover both directions. Typecheck clean, 176 tests / 38 files pass.

Packaged: `release/Memex Desktop Setup 0.1.109.exe`, 84,196,821 bytes, SHA-256 `8912531299b774f51dfffc65e619712e066358bfb34f2a61f7c125c3e5d2287a`, built at commit `14b0d6c`; `release/latest.yml` declares version 0.1.109 and its SHA-512 matches the value recomputed from the file. Bundle verification was done on `dist-electron/main.js`, the file actually packaged: the old `}@${` key form appears **0 times**, and the new key survives minification as ``` `${t.name}|${t.model??t.name}|${t.expires_at??""}` ```. Probing the whole `app.asar` for those markers is inconclusive on its own — `}|${` and `}@${` both occur in unrelated code (semver ranges) — which is why the main-process bundle is the right target. Content probes on the asar do confirm the mode contract is still shipped: `["code","swarm","gauntlet","plan","think"]`, `code:{dev_mode:!0}`, `swarm_mode:!0,research_mode:!0`, the slash-notice copy and the "Code with Memex" heading.

Still true and still unverified: **installed acceptance**. Neither build has been run from the installer, and no perspective matrix or Gauntlet critic verdict has been observed in a live stream.

Unrelated observation, recorded rather than chased: the reload-after-unload the user saw is expected behaviour while something calls `POST /api/embed` with a five-token input roughly every 30 seconds (25 calls in 40 minutes, timestamps on `:00`/`:30`) and `ollama_gpu` runs `OLLAMA_KEEP_ALIVE=1h` — each embed re-pins the model, so `keep_alive: 0` is undone within half a minute. Not the desktop: it issues only `/api/ps` and `/api/generate`. Not MemPalace `/health`, which is a bare `SELECT 1`. Attribution stopped there deliberately; the caller was not identified.

## Close-out checkpoint (2026-09-22) — branch `agent-flows-ue-discovery`

Original objective for this pass: carry the uncommitted explorer, model-picker and runtime-request work on the branch into reviewable commits, with acceptance state recorded honestly, and push the branch. No release, no merge to `master`, and no packaged qualification were authorized.

Implemented and committed on the branch:

- C09 foundation: the workspace explorer is now editable — create file or folder at root or inside a directory through inline rows, inline rename, copy path, delete behind an explicit confirm, OS-file drop into the directory under the cursor, Refresh and Collapse All, and an Add / Import menu for existing files or a folder. Expansion state is a path set restored across refresh, and a tree version counter scopes re-reads to changed directories. Commits `8cdcdac` (bridge) and `3bae259` (explorer).
- C05 foundation: the model picker reports VRAM residency — a three-state trigger indicator for resident, idle-with-others-loaded, and nothing loaded; a banner with total resident footprint; per-model Unload, Unload all, and a Pre-load action that warms the selected model. Commit `da9e460`.
- C06/C16 foundation: streamed requests resolve the completions endpoint once instead of blindly appending `/v1/chat/completions`, so a profile ending in `/v1` or the full path no longer produces a doubled URL; the per-request project context now states the sandbox mount at `/workspace` and tells the model not to search for the host absolute path. Commit `b2d16e8`.
- Dead-surface cleanup: `activityPresentation` no longer carries the `detailed` parameter that stopped being read when reasoning events were exposed; `isActivityEvent` depth filtering is unchanged. Commit `27e900f`.
- Repository hygiene: CAD scratch from an unrelated sink/faucet project and the agent runtime directory are ignored instead of cluttering `git status`; the patterns are root-anchored so tracked sources stay tracked. Commit `5150f56`.

History rewrite that was required to publish the branch (C20 release integrity):

- The branch already carried `f753e05`, which had committed two complete Electron build outputs — `release-0.1.43/` and `release-0.1.44/`, 158 tracked files, ~506 MB, including two 172 MB `win-unpacked/Memex Desktop.exe` binaries. GitHub's pre-receive hook declined the push with `GH001` at its 100 MB per-file limit, so nothing on the branch could be published. `.gitignore` covered `release/` but not the versioned siblings, which is how the output reached a commit unnoticed.
- Removing the paths in a new commit cannot fix this, because the hook inspects every object in the push rather than only the tip. The range `6efc962..HEAD` was therefore rewritten with `git filter-branch --index-filter` to drop those two paths. Nine local commits changed hash, including `f753e05` → `fbf2146`. No published history changed: the remote tip was still `6efc962`, `git branch --contains f753e05` listed only this branch, and the tagged ancestors `v0.1.94`/`v0.1.95` kept their hashes, so the push stayed a plain fast-forward with no `--force`.
- Integrity was verified by diffing the pre-rewrite branch against the rewritten one: apart from the two release trees the only differences were this plan document and `package.json`, both re-created afterwards. The pre-rewrite tip is retained on `backup-pre-closeout` as the undo path, and `release*/` is now ignored in commit `b30cc88`.
- The 723 MB of build output was copied out to `C:\Users\panca\Documents\Github\memex-desktop-release-artifacts` before the rewrite, because `--index-filter` also clears the paths from the working tree, and restored from there afterwards. Nothing was deleted from disk.

Acceptance ledger for this pass — implementation and verification are separate columns and must stay that way:

| Item | Implemented | Automated verification | Packaged build | Installed acceptance |
| --- | --- | --- | --- | --- |
| C09 explorer file operations | yes | 6 DOM tests in `src/components/sidebar/FileTree.test.tsx` | **not performed** | **not performed** |
| IPC fs delete/rename/copy, `dialog:openFiles` | yes | none directly | **not performed** | **not performed** |
| C05 VRAM residency and load/unload | yes | 2 tests in `src/components/layout/ModelPickerPopover.test.tsx` | **not performed** | **not performed** |
| Runtime endpoint shaping | yes | existing suite only; no new assertion pins the doubled-URL case | **not performed** | **not performed** |
| `activityPresentation` signature | yes | `workspace-outputs.test.tsx` thought-event assertion | n/a | n/a |

Validation at this checkpoint: `npm run typecheck` clean; `npm test` 37 files, 167 tests pass. Both were run before committing and rerun after the history rewrite; the post-rewrite pair ran while `package.json` still read `0.1.104`, because the version bump is the final commit, so the only delta from that verified tree onward is the version string plus the whitespace-only `6de158a`.

Correction to an earlier claim in this section: it first said `git diff --check` was clean. That was measured against the index of an already-staged tree, which is trivially empty, not against the pushed range. Re-measured per commit, the range is clean at every commit except four: `da9e460` carried three trailing-space lines, stripped in `6de158a`, and `28eb56d` (3), `a624f8c` (5) and `fbf2146` (11) carry 15 pre-existing findings in `UnifiedSidebar.tsx`, `DevView.tsx`, `AgentWorkTrace.tsx`, `store.ts` and `workspace-outputs.ts` that predate this pass and remain open. A cumulative `git diff --check 6efc962 HEAD` overstates this, because endpoint alignment surfaces whitespace lines that no single commit introduced — the per-commit form is the one to trust here.

Known gaps and blockers, none resolved by this pass:

- Delete and the create/rename paths use `window.confirm` and native dialogs. Neither has been exercised in a packaged Electron window, where dialog ownership and focus behaviour differ from the DOM harness. C09 therefore remains open on installed acceptance, and C12/C18 keyboard-only and focus-return checks were not run against the new controls.
- `fs:delete` removes directories recursively and returns false only when the target is absent; the firewall is the sole guard. No test covers the permission-denied branch, and no trash/undo path exists.
- Loaded-model polling enumerates fixed LAN Ollama hosts in code rather than reading them from runtime profiles, so the reported VRAM accounting is unverified against real hardware on this machine or a second host.
- The renderer duplicates the `/api/ps` read for non-Electron runs, so two code paths produce the residency list.
- Release integrity (C20): `package.json` carries `0.1.107` while the newest tag is `v0.1.95`, so `0.1.96`–`0.1.104` shipped without tags. `master` is 223 commits behind this branch with zero divergence, so it remains fast-forwardable. Reconcile tags before any further release.

Next action: run the C09 and C05 flows in a packaged build against a real workspace and a loaded Ollama model, record the artifact hash and executable version with the observed behaviour, then open the PR or fast-forward `master` as a separate, explicitly authorized step.

## Earlier checkpoints

### Current implementation checkpoint (2026-09-13)

Implemented locally in the working tree:

- Q01 foundation: explorer drag math is relative to the explorer pane and the separator supports arrow/Home/End keyboard resizing.
- Q08 foundation: explorer width is remembered per Code project scope rather than one global width.
- Q10 foundation: Projects has search and filters common generated/cache folders from suggested child projects while retaining explicit folder selection.
- Q05 foundation: unsent composer drafts persist by Code workspace/task scope and clear only after submission; switching projects does not leak a draft.
- Q13 foundation: desktop startup no longer clears the persisted working directory before Code can restore it.
- C03 foundation: older sessions can be revealed beyond the first 20, and destructive conversation deletion now requires explicit confirmation with its local/remote scope.
- C08 foundation: the Pioneer dock no longer truncates the active roster to three and respects an explicit user-hidden panel preference when new workers arrive.
- C12 foundation: after a terminal is opened, switching between bottom tools or hiding the split keeps its PTY mounted; explicit process termination is still a follow-up.
- Q02/Q06 foundation: the Code toolbar is horizontally scrollable at compact widths, and AgentDock clearance/max-height now track the measured composer height instead of a fixed viewport offset; active versus total Pioneer counts are explicit.
- C10 foundation: file and notebook buffers are retained in-memory by path while panes unmount, and closing modified content requires an explicit discard confirmation. Saved content remains filesystem-backed; large buffers are not written to persisted settings.
- Q09 foundation: the local Run Inspector overlay now has a native-titlebar-safe top inset, responsive width, modal semantics, and Escape dismissal; its close control is explicitly labelled.
- C06/C07 foundation: Electron SSE chunks are consumed serially so asynchronous approval handling cannot reorder activity or race the terminal `done` event; HTTP/stream failures now close the durable run once and report the failure path.
- C08 foundation: the full Pioneer panel now keeps coordinator/system context above a parent-aware worker tree, with nested children attached by their reported parent IDs and completed/failed workers remaining in a collapsible section.
- C12 foundation: Code now exposes an explicit `Stop process` terminal action; hiding or switching tools remains non-destructive, while the stop action kills the PTY and clears its retained mount.
- C03 foundation: the task/session list now supports scoped title search in addition to incremental older-history reveal, with a clear no-match state.
- C10 foundation: the native bridge now exposes guarded file metadata; file and notebook editors detect external changes, offer Reload, and require explicit confirmation before overwriting another process's edits.
- C10 foundation: DevView now applies one dirty-editor navigation guard to file switches, project/worktree changes, primary-pane changes, and cross-feature navigation.
- C03 foundation: the Code Tasks pane now provides scoped All, Active, Needs attention, and Completed filters with an explicit no-match state.
- C03 foundation: conversation removal is now labelled Archive and uses the backend's existing soft-archive endpoint; task archive remains explicitly backend-dependent because `/v1/tasks` exposes no archive/unarchive route.
- C17 foundation: the collapsed Pioneer affordance and full panel now use composer-aware clearance and central-workspace width constraints at compact sizes.
- C12 foundation: terminal sessions leave a persisted marker and explain whether a prior session exited or ended with the desktop app; reopening starts a fresh shell honestly rather than implying reattachment.
- C14/C15 foundation: the chronological conversation keeps its jump-to-latest control available after streaming completes, and interrupted or failed assistant turns offer a safe prefilled retry without auto-submitting or duplicating the original request.
- C05 foundation: the Gauntlet quality-bar draft now persists independently alongside the scoped composer text and clears only after the run is accepted for submission.
- C17 foundation: AgentDock clearance now accounts for the composer's actual viewport position and refreshes on Code pane/split transitions, preventing the dock from covering the prompt or lower project tools.
- C17 foundation: compact AgentDock width and height now have bounded resize handles and independent per-workspace persistence; the composer clearance remains the hard lower boundary. Automated geometry/resize checks pass; packaged visual acceptance remains pending.
- C14 foundation: the Code Tasks pane now distinguishes a valid empty board from an unavailable project/task request and offers an explicit retry without discarding previously loaded data. Detailed API results preserve status while compatibility list helpers remain unchanged; packaged acceptance remains pending.
- C18 foundation: the command palette now exposes an active accessible option with Arrow/Home/End navigation, Enter execution, dialog/listbox semantics, and focus return on dismissal.
- C07/C14 foundation: conversation AgentWorkTrace now preserves reported parent worker IDs and renders sub-agent work nested beneath its parent with cycle protection; source coverage includes a nested-worker fixture.
- Regression coverage: pane-relative width/clamping, scoped draft storage and project switching.

Validation at this checkpoint: `npm run typecheck`, `npm test` (31 files, 138 tests), `npm run build:renderer`, and `git diff --check` all pass; the focused approval-bridge, AgentDock geometry/resize, command-palette keyboard, task-board recovery, and nested-worker regressions are included. The 0.1.88 renderer/package artifact is built but has not replaced the installed executable. True terminal process reattachment after app restart, task archive/unarchive support, live packaged-app dock geometry, live stream/reconnect, and the rest of M1–M6 remain outstanding.

Packaged evidence (not installed acceptance): current Windows x64 NSIS installer `release/Memex Desktop Setup 0.1.88.exe`, SHA-256 `5475E74E9E0918D603E75F992B386CF73F5AF98F1A0EC8475DC1212B86F3D10C`, generated from the 0.1.88 source. Installed visual/functional checks have not been performed in this checkpoint.

## Objective and boundaries

Make Memex Code a dependable desktop workspace with the interaction quality illustrated by the user's Codex references: readable chronological work, discoverable controls, preserved work, useful agent inspection, and responsive, remembered panels across display configurations. Preserve Memex branding, Code/Chat separation, Collective and Gauntlet semantics, Pioneers, and existing functionality. This is not permission to redesign unrelated workspaces or rename features.

- This work precedes the separate desktop learning/Training/Mission Control plan.
- No backend, GPU, training, model-routing, deployment, authentication-policy, or SaltMedia changes.
- No live task submission, agent interruption, restart, installer, commit, or push during this review.
- A future fix must pass focused behavior tests AND installed-app visual verification. A green DOM test is not visual parity.
- Codex screenshots supplied by the user are the reference for interaction intent. This review is not an exhaustive comparison against the latest Codex release.

## Evidence collected

- Inspected the actual installed Memex Desktop window, not memex.shivelymedia.com or a substitute browser renderer.
- Initially no project was selected and sign-in was required. The user signed in; Connected was visibly confirmed afterward.
- Reviewed approximately 1644 x 1250 and 1123 x 803 captured window sizes. These are capture dimensions, not a calibrated physical-monitor/DPI matrix.
- Reproduced explorer resize and resulting clipping in the installed app. Restored the explorer width after the test.
- Opened Projects and selected the existing memex-desktop project. No new thread or inference request was submitted. The app was left in that project at the smaller review size.
- Targeted tests: `npx vitest run src/lib/__tests__/desktop-interactions.test.tsx src/components/swarm/PioneersView.test.ts src/components/chat/AgentWorkTrace.test.tsx src/lib/__tests__/store.test.ts` — 4 files, 32 tests passed. These are mocked interaction/event/store checks, not packaged end-to-end validation.
- Existing untracked work remains untouched. The source edits made since the baseline are listed in the current implementation checkpoint above.

Evidence labels below: **Live** = reproduced in installed app; **Source** = confirmed code behavior/structure, not live exercised; **Verify** = acceptance risk or missing coverage, not a claimed reproduced defect.

## Consolidated action inventory

| ID | Priority / evidence | Problem and required action | Acceptance criterion |
| --- | --- | --- | --- |
| Q01 | P1 / Live + Source | Explorer divider uses viewport `clientX` as its width, ignoring the navigation offset. A small left drag expanded it to the maximum. Use pane-relative coordinates or drag deltas, pointer cancellation handling, and usable-width limits. | Divider follows pointer in both directions without a jump, at every scale and with navigation shown/hidden. |
| Q02 | P1 / Live + Source | Enlarged explorer at the compact window pushed Browser and the composer right edge off-screen. Toolbar is one inflexible row; the shell has multiple independently fixed-width regions. Introduce a shared available-space policy, container-relative breakpoints, toolbar overflow, and a protected composer area. | No hidden Send/Stop, clipped critical toolbar controls, or page-level horizontal overflow at supported minimum sizes. |
| Q03 | P1 / Source | `TerminalPane` kills its PTY on unmount; hiding bottom tools, switching Terminal to Browser, changing session IDs, or leaving Code can unmount it. Separate terminal process lifetime from visibility. | Hiding/switching panels preserves a harmless running test process and scrollback; only an explicit terminal close/stop terminates it. |
| Q04 | P1 / Source | File/notebook edits live in component state; primary-pane switching unmounts editors, file switching reloads content, and Close has no dirty guard. Preserve buffers and add explicit save/discard/cancel handling. | Unsaved edits survive view switches and cannot silently disappear on file/project/window navigation. |
| Q05 | P1 / Source | Composer text and Gauntlet bar are local component state, not scoped draft storage. Pane unmount can lose drafts; retained InputBar instances can carry drafts across scope changes. Add project/session-scoped drafts and consistent attachment/quality-bar restoration. | Draft A stays in A, draft B stays in B; switching panes/projects and restarting restores the correct draft without sending it. |
| Q06 | P1 / Source | Pioneer full panel has fixed 330–720px bounds without central-workspace protection. Dock is viewport-fixed; composer clearance uses only height, not its position above an open bottom pane. Reserve layout space or anchor within the actual workspace; support dock resize and remembered dimensions. | Full panel/dock never obscure the composer, terminal/browser controls, or native title controls; text remains readable when detail is open. |
| Q07 | P2 / Source | Live workers are truncated using `.slice(0, 3)` before hierarchy grouping. Dock counts therefore underreport larger groups. Children are separated into a flat sub-agent list rather than attached to their parents; new arrivals can reopen a user-hidden panel. | All active agents remain reachable with truthful totals; coordinator at top, children under actual parents; explicit show/hide choice survives arrivals; completed/failed remain collapsible. |
| Q08 | P2 / Source | Global navigation is fixed at 248px and shares one visibility flag with the explorer. Explorer persistence is global, contrary to Settings' per-workspace claim. Normalize persisted layout state, distinguish user preference from temporary auto-collapse, and give navigation/explorer independent controls. | Sizes, visibility, dock mode, and pane state restore per intended scope without cross-project bleed. Auto-fit never overwrites preferred wide-screen sizes. |
| Q09 | P2 / Source | Code inspector is a full-window opaque overlay with a fixed-width inner panel; close-button clearance is a hard-coded native-control allowance. No shared resizable inspector contract or keyboard/focus handling is present. | Inspector has a usable resizable surface, close/Escape/focus return, native-control-safe placement, and a narrow-screen fallback. |
| Q10 | P2 / Live + Source | Projects lists `.claude`, `.pytest_cache`, `.venv`, deployment/output folders and duplicates with similar labels. Three columns persist despite a narrow content area because breakpoints use the viewport. | Saved/recent/pinned projects are primary; explicitly browsing arbitrary folders remains possible. Search and full-path disambiguation work; columns follow container width. |
| Q11 | P2 / Source | Appearance changes root rem sizing, but many stream details and composer text use fixed px, terminal uses fontSize 13, and widths mix units. Settings claims broader scaling/resizing support than implemented. | Separate, honest text/UI-density controls; all important status and agent text scales; editor/terminal controls are explicit; examples and descriptions match actual behavior. |
| Q12 | P2 / Source | Explorer/Pioneers resize handles lack keyboard resizing; several menus/dialogs lack complete keyboard navigation/focus management; command palette has no arrow-key selection and only a small destination list. | Keyboard-only traversal, named controls, visible focus, arrow/Home/End divider handling, Escape dismissal, and focus restoration pass. |
| Q13 | P2 / Source + Verify | New-conversation global shortcut always creates Chat; palette exposes New Chat but not New Code task. Boot initialization explicitly clears cwd. Review context-aware commands and restoration of project/session/view. | Starting a Code task remains in the owning project; startup restores context or explicitly explains why restoration failed. Preserve a separately named New Chat action. |
| Q14 | P2 / Source + Verify | Conversation is fixed to a 768px maximum, jump-to-latest is available only while streaming, and session scroll restoration is not explicit. Improve readable/wide modes and per-session navigation without regressing chronology. | Long work traces, code blocks, final outputs, and terminal panes remain navigable; new background events do not steal reading position; latest is reachable after completion. |
| Q15 | P2 / Verify | Live tool/narration ordering, reasoning availability, worker drilldown, reconnect, stop/retry/resume, outputs/attachments and diff approvals still need a complete installed-app pass. Current successful tests do not prove these paths. | Scripted fixture and bounded live checks demonstrate each flow, correct ownership, no duplicate stream text, no fabricated progress, and retained context after disconnect. |
| Q16 | P2 / Source + Verify | Diff review is a fixed-width modal without complete dialog focus semantics; long file paths and long lines need explicit overflow handling. | Long paths/code fit via wrapping or contained scrolling; approve/reject remain reachable; Escape never silently approves/discards work. |

P1 means protect work or prevent a blocked primary workflow. P2 means important usability/parity work. These priorities are internal review priorities, not claims that every source finding has been reproduced live.

### Primary source locations

- `src/components/views/DevView.tsx`: explorer drag calculation, toolbar, conditional editor/composer/terminal mounts, saved bottom height.
- `src/components/layout/TabBar.tsx`: fixed navigation width and coupled visibility.
- `src/components/dev/TerminalPane.tsx`: PTY lifecycle and terminal typography.
- `src/components/dev/FileEditor.tsx`, `NotebookEditor.tsx`: local buffers and unguarded navigation.
- `src/components/layout/InputBar.tsx`: local draft/quality-bar state and fixed-pixel input text.
- `src/components/swarm/PioneersView.tsx`, `src/index.css`: panel persistence, active-worker cap, hierarchy and floating-dock clearance.
- `src/components/chat/MessageBubble.tsx`, `RunInspectorPanel.tsx`: local Code inspector overlay and native-control clearance.
- `src/components/dev/WorkspaceProjectsPanel.tsx`: folder discovery and viewport grid breakpoints.
- `src/components/layout/AppShell.tsx`, `src/components/views/SettingsView.tsx`: scaling and advertised layout controls.
- `src/components/shared/CommandPalette.tsx`, `src/App.tsx`, `electron/windows.ts`: commands, startup and shortcut ownership.
- `src/components/chat/ConversationPane.tsx`, `src/components/shared/DiffReviewModal.tsx`: reading/inspection surfaces.

## Complete Code-mode workstreams

Every workstream includes its happy path, empty/loading/error/offline states, keyboard behavior, compact layout, persistence, and recovery. Inspect existing implementations before replacing them. Preserve working features and use one implementation for shared controls rather than building parallel menus or state stores.

Classification: **Repair** links to observed/source defects; **Verify** closes evidence gaps; **Extend** proposes an additional capability or a more complete interaction. Verify items become implementation tickets only when a gap is established. Extensions are part of the proposed scope, not silently approved changes.

### C01. Information architecture and Code shell

- Repair/extend: establish one stable project/task header that identifies workspace, task, branch/worktree, run state and relevant actions without duplicating every action across the title bar, sidebar and toolbar.
- Keep Memex Chat / Memex Code at top left. Preserve Code, Skills, Routines, Eval, Pull requests and shared Design access; keep Sites under Design. Do not rename these during this work.
- Distinguish task conversation, editor, task board, tools and inspection. The UI must explain the difference between a task-board item, its execution/run, and its conversation without forcing users to understand backend IDs.
- Provide predictable back/return navigation, independently controlled navigation/explorer, searchable projects, and context-aware commands. Maintain access to Settings and account/routing without resetting the task.
- Acceptance: users can identify where work will execute, switch views, and return to the same task in three routine navigation actions or fewer; no essential action exists only behind a hover affordance.

### C02. Projects, workspaces and startup

- Repair Q10/Q13: recent/pinned projects first, search, path disambiguation, missing-folder recovery and restoration of the last valid project. Hidden/config folders should not dominate suggested projects; explicit folder browsing remains available.
- Verify local, non-Git, Git, nested-root, worktree, Unicode, long-path and unavailable-drive cases. Normalize Windows path case/separators and select the most specific matching root.
- Show workspace trust and execution location separately. An unrecognized local project should have an actionable registration path, not a confusing empty task board.
- Extend: remove a project from recents without deleting its files; offer workspace-specific defaults without changing global defaults silently.
- Acceptance: a project can be opened, recognized, switched and restored without losing drafts or choosing a different execution directory.

### C03. Task/session library and navigation

- Repair: the current `SessionList` renders `scoped.slice(0, 20)` with no older-history control. Add complete searchable history with pagination or virtualization, selected-task reveal, and meaningful timestamps/state indicators.
- Extend/verify: rename, pin, archive/unarchive, filter active/needs-attention/completed, and search within the current project or explicitly across projects. Keep destructive deletion separate from archive.
- Repair: current delete action immediately calls local and remote deletion. Add a clear scope/confirmation and recoverable archive or undo where supported; show remote deletion failures rather than silently implying sync success.
- Verify simultaneous tasks, unread updates, ordering, duplicate titles, offline history, and reconnect reconciliation. A background task must not take focus from the user's current task.
- Acceptance: older than 20 tasks remain reachable; task switching preserves draft, scroll and selected inspection state; destructive actions cannot occur through an accidental hover click.

#### C03 pin-state consistency — pending verification (2026-10-10)

- Expected behavior: pinning or unpinning a conversation updates the one session store used by both the unified sidebar and conversation lists, timestamps the changed session, and schedules the existing remote conversation sync when the thread has messages. A local-only sidebar mutation must not be able to disappear on a later remote refresh.
- Required evidence: store action test and sidebar source contract; native/offline sync reconciliation remains part of the broader C03 acceptance work.
- Implementation and source verification (working diff, Windows): `setSessionPinned` is now the canonical state transition and `UnifiedSidebar` uses it instead of direct Zustand mutation. `src/lib/__tests__/store.test.ts` verifies the pinned state and recency timestamp. `npx vitest run src/lib/__tests__/store.test.ts src/components/sidebar/FileTree.test.tsx src/lib/composer-attachments.test.ts src/lib/__tests__/sse-stream.test.ts src/lib/__tests__/desktop-interactions.test.tsx` passed (5 files / 62 tests); `npx tsc -p electron/tsconfig.json --noEmit` and `git diff --check` passed. Native/offline reconciliation and installed-Electron acceptance remain pending.

#### C03 session-list ownership and recency — pending verification (2026-10-10)

- Expected behavior: the task list exposes pinning and inline conversation rename without changing the active task, lists pinned conversations first and otherwise orders by actual activity time, and displays a compact, truthful recency label. Empty or cancelled renames make no change. Archive remains a separately labelled, confirmed action.
- Dependencies: the canonical session store remains the only writer for title and pin transitions, so existing remote conversation sync receives changes for non-empty conversations. This slice does not add a remote unarchive API or claim offline/reconnect resolution.
- Required evidence: store and rendered list tests cover title normalization, pin-first/activity ordering, and the interaction boundaries. Native narrow-layout, sync/reconnect, and installed-Electron checks remain required for full C03 acceptance.
- Implementation and source verification (working diff, Windows): SessionList now orders scoped conversations pinned-first and then by persisted activity time, exposes compact recency labels, and provides keyboard-operable pin, rename and separately confirmed Archive controls. renameSession normalizes non-empty titles, timestamps the change, and reuses the existing remote conversation sync for non-empty threads. The store and desktop interaction tests cover canonical rename state, pinned-first ordering, explicit rename, and preserving the active task. Focused Vitest passed (3 files / 54 tests); Electron typecheck passed; diff check completed without whitespace errors (existing CRLF normalization warnings only). The broad renderer typecheck remains blocked by pre-existing unused locals in PioneersView.tsx and archive-session.test.ts. Native narrow-layout, remote reconnect and installed-Electron checks remain pending.

### C04. Composer, attachments and context selection

- Repair Q05: per-project/per-task drafts, quality bar and pending attachment metadata; explicit recovery if a referenced local file is missing. Do not encode large binaries directly into the UI settings store.
- Verify typing/paste, multiline growth, long prompts, Enter vs Shift+Enter, input method composition, file/image paste and drag/drop, removal, size/type limits, and retry after attachment errors.
- Extend/verify explicit file/folder/selection context, searchable mentions, attachment previews and visible context scope before sending. Show whether an item is attached, uploading, ready, failed or merely referenced.
- Keep model, effort, mode and run controls accessible without expanding into the response stream. Never hide Send/Stop or consume the whole conversation height with a draft.
- Acceptance: a composed request arrives with the selected context and settings exactly once; removing an attachment removes it from the outgoing request; navigation cannot lose or misroute the draft.

#### C04 text-attachment slice — pending verification (2026-10-10)

- Expected behavior: the desktop composer opens the native picker for a bounded set of text files, reads each through the existing workspace firewall, then shows a removable ready chip with a name and size. A sent turn contains each remaining text attachment exactly once as a base64 `{ name, mimeType, data, size }` payload; the user-message bubble records only safe metadata, never the local path or file contents. Removing a chip removes it from the payload.
- Scope and limits: this first slice intentionally supports text, structured-text, logs and source files only — no folders, arbitrary binary files, PDFs, images, drag/drop or paste yet. It accepts at most four files, 128 KiB each and 384 KiB total. Attachments remain in the mounted composer until sending or removal and are explicitly not persisted as drafts, so selected file contents are not silently written into the UI settings store.
- Dependencies: the existing `dialog:openFiles`, `fs:stat` and `fs:readFile` bridge calls remain workspace-firewall-gated. The runtime's existing attachment bridge base64-decodes text attachments into its selected-context path; the renderer must not create an alternate runtime route.
- Required evidence: helper limits/encoding tests and InputBar request/remove contracts; TypeScript and focused renderer tests. Native picker/firewall interaction and installed-Electron acceptance remain required before C04 can be accepted.
- Implementation and source verification (working diff, Windows): the former no-op menu item is now `Attach text files`; it reads selected files through the gated native bridge, displays removable chips, and sends only the bounded base64 attachment contract through `streamChat`. Sent user messages retain safe name/type/size metadata so the conversation can honestly show what was included without storing paths or contents. `npx vitest run src/lib/composer-attachments.test.ts src/lib/__tests__/sse-stream.test.ts src/lib/__tests__/desktop-interactions.test.tsx` passed (3 files / 33 tests); `npx tsc -p electron/tsconfig.json --noEmit` and `git diff --check` passed. The initial sandbox test attempt was blocked by a Vite temporary-cache `EPERM`; the elevated focused rerun passed. Native picker/firewall and installed-Electron acceptance are not yet performed.
- Next extension acceptance: a file already visible in the Code explorer has a distinct `Attach as text context` action. It must leave the editor selection untouched, route through the same type/size/count/firewall limits as picker attachments, and surface the same removable composer chip. It may not implicitly attach a folder, an open editor buffer, or every selected file.
- Image extension acceptance: the desktop may attach common image files through a binary read endpoint that is guarded by the same workspace firewall. Before sending, the composer shows a removable image preview and precise byte limits. It must not offer generic binary uploads, persist image data in drafts, or mislabel an image as text context.
- Context-extension implementation and source verification (working diff, Windows): Code explorer files now expose a distinct `Attach as text context` action that dispatches into the bounded composer path without opening the editor. The native bridge now exposes a separate firewall-gated `fs:readFileBase64` endpoint solely for image attachment data. The composer supports PNG, JPEG, WebP and GIF with a preview, a four-item combined cap, 5 MB per image and 10 MB total image data; it remains explicit that no attachment contents persist in drafts. `npx vitest run src/lib/composer-attachments.test.ts src/lib/__tests__/sse-stream.test.ts src/lib/__tests__/desktop-interactions.test.tsx src/components/sidebar/FileTree.test.tsx` passed (4 files / 43 tests); `npx tsc -p electron/tsconfig.json --noEmit` and `git diff --check` passed. Native file-picker/firewall and installed-Electron acceptance remain pending.

### C05. Models, modes, permissions and request preferences

- Preserve Collective/Gauntlet and the quality-bar requirement. Show the selected model and explain automatic routing or fallback when it occurs; do not promise controls unsupported by the provider.
- Separate output length/detail, reasoning effort, reasoning-summary display and activity verbosity. Store defaults by explicit scope and show per-task overrides; unsupported settings should be explained rather than ignored.
- Display model capability, context capacity, actual token usage and unavailable metrics honestly. Distinguish time waiting/loading from generation; do not label character counts as tokens.
- Verify permissions/approval presets and workspace trust presentation, keeping runtime enforcement unchanged. Settings dialogs must not silently grant permissions, change routes or interrupt work.
- Acceptance: controls match the serialized request and effective runtime settings; changing a default does not mutate a running turn retroactively.

#### C05 multi-GPU target selection — planned (2026-10-12)

- Expected behavior: the Setup flow and Settings expose a GPU-use scenario: `Automatic`, `Use all supported GPUs`, or `Choose GPU(s)` from the detected inventory. Keep this separate from the existing single/multi-model run-style choice. The device list uses stable hardware identity plus readable name and memory; status differentiates selected, active, unavailable, and unsupported.
- Scope: this controls local inference engines that Memex can configure, not remote-provider hardware or training/AssetBuilder. GPU choice applies to the local engine process/endpoint, not an individual inference request: the current Ollama API path does not provide a per-request GPU selector. Do not imply a saved preference is active until the engine confirms the effective configuration.
- Change behavior: on scenario selection, validate hardware, engine kind, host locality, process-management capability, and compatibility before writing anything. Then stage the required engine configuration and apply it through a supported setup action, with a clear impact/restart notice where needed. If the running engine is externally managed or remote, do not kill or rewrite it; explain why direct application is unsupported and offer the guided, user-approved setup path. Never silently fall back from a specifically selected device.
- Dependencies: stable GPU inventory (UUID preferred over ordinal index); an explicit app-managed local inference-engine lifecycle/configuration path; verification of effective device after setup; integration with existing GPU arbitration and workloads reserved for other services. Do not conflate this with the `single`/`multi` run style, which chooses model-routing topology.
- Acceptance evidence: contract tests for device discovery/identity and scenario compatibility; Setup and Settings interaction tests; apply tests proving unsupported/offline choices cause no partial writes; tests for setup failure and rollback; lifecycle tests showing active work is not interrupted without consent; real multi-GPU Windows verification that the selected scenario is enforced and reported by the engine; packaged-app acceptance. Until those pass, this item remains planned, not implemented or accepted.
- Foundation implementation (2026-10-12, working diff): local NVIDIA discovery now requests device index, UUID, name and memory; target identity is keyed by UUID and the numeric index is display-only. Legacy/WMI inventory without a stable UUID remains informative but is not marked targetable. `electron/__tests__/local-llm.test.ts` passed (13 tests). Setup/Settings selection, support checks, managed-engine application, rollback, effective-device confirmation, and installed acceptance remain outstanding. No engine configuration or service was changed.

### C06. Conversation, narration and tool stream

- Repair/verify Q14/Q15: one ordered timeline of assistant communication, tool actions/results, reasoning content supported for display by the provider, approvals, and lifecycle updates. No triplication between answer and activity components.
- Default presentation: readable assistant prose, concise status, compact expandable tool groups; detailed presentation exposes available extra detail without substituting raw tool output for narration.
- Include tool name, meaningful target/command, actor, running/completed/failed state, duration where known, output drilldown, truncation indication and a route to full logs. Group repetitions without hiding failures or pending approvals.
- Separate queue wait, model loading, inference, external tool execution, reconnect and completed/failed/stopped states. Connection loss is not completion; worker failure is not automatically coordinator failure.
- Preserve selection and scroll position, offer jump-to-latest after completion, retain collapsed states, support find-in-task and readable/wide code layouts. Virtualization must not break search, copying or screen-reader use.
- Acceptance: event replay produces the same chronology without duplicates; long runs remain readable; no fabricated thinking or unearned success state fills missing runtime information.

#### C06/C08 activity-attribution repair — pending verification (2026-10-08)

- Expected behavior: while a Pioneer runs, its card and the selected Task show the runtime-provided thought, tool/command start and result events in chronological order. Coordinator and System cards are independently inspectable control-plane timelines, never fabricated Pioneer rows. A task opened after its stream began replays its persisted events. Provider-private scratchpad remains absent.
- Implementation dependency: preserve worker identity, Pioneer identity, tool fields and readable text across the DevHarness SSE serializer; normalize persisted task event payloads into the same renderer event contract.
- Required evidence: focused serializer, Pioneer reducer and Task-detail replay tests; TypeScript and Python checks. A live running task and installed Electron verification remain required before C06/C08 or M3 may be accepted.
- Implementation: `runtime/agents/main.py` now preserves readable activity content and lifts worker/Pioneer/tool metadata from `StreamChunk.data`; both `tool_start` and standard-model `tool_call` normalize into the shared renderer tool contract; `TaskDetailPanel` replays durable `/v1/tasks/{id}/events` with the shared activity renderer; Coordinator and System cards open distinct control-plane timelines.
- Source verification (working diff, app version `0.1.127`, Windows): `npx vitest run src/lib/__tests__/collective-contract.test.ts src/lib/__tests__/task-events.test.ts src/components/swarm/PioneersView.test.ts src/components/chat/AgentWorkTrace.test.tsx` — 4 files / 26 tests passed; `npx tsc -p electron/tsconfig.json --noEmit` passed; `git diff --check` passed. Runtime pytest remains unperformed in this environment because the available Python launchers returned access errors before starting; full renderer typecheck remains blocked by the pre-existing unused `gate` local in `src/lib/__tests__/archive-session.test.ts`.
- Outstanding: live stream and Task replay against the active harness, plus installed-Electron acceptance, are pending. No package/installer was produced for this change.

#### C16 setup-wizard desktop and memory-engine repair — partial verification (2026-10-10)

- Expected behavior: at desktop widths, first-run setup uses a comfortable multi-column-capable card rather than a phone-width strip; short steps fit without an unnecessary nested scroll region, while genuinely tall content remains reachable by scrolling the modal layer. The Embeddings assignment communicates that Memex Memory uses bundled EmbeddingGemma 2 text (768 dimensions) and does not misrepresent it as an Ollama-pullable or role-assignable model.
- Dependencies: the managed native harness owns the EmbeddingGemma 2 runtime and the existing routing table still represents user-configured external engine lanes. The UI must not write a fictitious `ollama` target for the native embedder or silently change a user's saved route.
- Required evidence: component tests assert the expanded desktop-card contract, reachable actions, and native-embedder disclosure; a newly packaged isolated Electron run confirms the wizard's connection state and visual geometry at desktop size. Source tests alone do not close installed acceptance.
- Implementation: the wizard now uses one modal-level scrolling path rather than an inner short-step scroll container, centers a `max-w-3xl` desktop card rather than a phone-width `max-w-md` card, and preserves reachability for genuinely tall content. Its Embeddings assignment visibly identifies `Memex Memory · EmbeddingGemma 2 text` as the bundled 768-dimension native embedder and explicitly says it is neither Ollama-pulled nor assignable to a Pioneer role.
- Source verification (working diff, Windows): `npx vitest run src/components/onboarding/SetupWizard.test.tsx electron/__tests__/runtime-nodes.test.ts electron/__tests__/harness-supervisor.test.ts` — 3 files / 74 tests passed; `npx tsc -p electron/tsconfig.json --noEmit` passed; `git diff --check` passed. The first sandbox test attempt was blocked by a Vite temporary-cache `EPERM`; the elevated rerun completed normally.
- Packaged/runtime evidence: `Memex Desktop Setup 0.1.131.exe`, SHA-256 `8CB2649BB72F343A965371E7BFC3D054BF1B5552CD366E61C2BDFAB51B6379A8`, unpacked executable product version `0.1.131.0`, was built from the current renderer bundle. Its isolated native launch is responsive, creates the distinct QA profile, and records `/api/v1/health/nodes` = 200 and `/memory/health` = 200. The available desktop-inspection bridge did not enumerate its native window, so the requested visual geometry check and the wizard's clicked Test connection state remain open; this is not installed acceptance.
- Memory-status extension — pending verification: when the active memory service reports the native EmbeddingGemma identity at `/health`, the Memory view must show it as running Memex Memory infrastructure: human-readable name, vector dimensions, model revision and its non-assignable/non-Ollama role. An external or older service that does not report this identity must remain usable and simply omit the card. The presentation is read-only: it must not add a routing entry, change the selected external embedding engine, or offer Pull/Apply actions.
- Memory-status implementation and source verification: `MemoryView` now makes the optional `/health` read alongside existing stats and renders the identity card only for a positively reported EmbeddingGemma service. `MemoryView.test.tsx` proves the native card's status/copy/read-only contract and the external-service omission path. `npx vitest run src/components/views/MemoryView.test.tsx src/components/onboarding/SetupWizard.test.tsx` passed (2 files / 36 tests); `npx tsc -p electron/tsconfig.json --noEmit` and `git diff --check` passed. Packaged and installed visual acceptance remain pending.

### C07. Run lifecycle, intervention and recovery

- Verify send/queue/start, stop, follow-up during work, steering questions, retry and resume. Explain which action creates a new run, resumes an existing run, or submits a new user instruction.
- Show durable ownership and latest-update time, recovery progress, preserved brief and reconnect failure. Automatic refresh/reconnect is primary; a compact manual recovery action is secondary.
- Guard duplicate submission and retry. Disable only invalid actions with reasons; retain the user's draft while the runtime is unavailable.
- Show explicit distinctions among disconnected, waiting for input, paused, stopping, cancelled, failed and complete. Restore authoritative status after app restart without restarting a cancelled run.
- Acceptance: scripted disconnect/reconnect and stop/steer/resume preserve task ownership and context; users can tell whether work continues without repeated checking.

#### C07 explicit retry and message-action accessibility — pending verification (2026-10-10)

- Expected behavior: an assistant response can offer a deliberate retry only when the originating user request is available. Retry pre-fills that request for review and never sends it automatically. User-message copy, edit and resubmit controls are keyboard-discoverable and have accessible names; focus must reveal controls that are visually quiet at rest.
- Dependencies: this is a renderer handoff only, using the existing chat:prefill event and composer review-before-send behavior. It does not claim server-side resume, reconnect, or a new branch capability.
- Required evidence: component interaction test proves retry dispatches the preserved prompt rather than an answer, no-prompt retry is unavailable, and focusable message controls have named labels. Native focus order and actual runtime reconnect remain pending.
- Implementation and source verification (working diff, Windows): ResponseActions now sends Retry through the existing prefill event with the original user request, without automatic submission; missing request context leaves Retry disabled with an explicit reason. The unavailable Branch control is disabled and explains that capability gap instead of falsely reporting success. MessageBubble gives user-message Copy, Edit and Resubmit accessible labels and reveals the quiet action group on keyboard focus as well as hover. Focused Vitest passed (3 files / 49 tests, then the final response-action subset 2 files / 23 tests); Electron typecheck passed; diff check completed without whitespace errors (existing CRLF normalization warnings only). Native focus order, runtime disconnect/reconnect and installed-Electron acceptance remain pending.

#### C07 Collective debate continuation — planned (2026-10-11)

- Expected behavior: after a completed Collective perspective matrix, an explicit composer follow-up such as **"Debate it out"** continues that matrix into the coordinator's debate stage. It sends the completed Collective run as the parent, rather than treating the words as a new research prompt. Ordinary later Collective prompts remain independent runs.
- Dependencies: the renderer must retain or recover the prior coordinator ID for the current session; the chat request and runtime dispatch must carry an explicit debate flag, parent ID, and optional focus through to `coordinate_task`. The server remains authoritative when recovering the parent findings and refuses a missing/unrecoverable parent.
- Required evidence: unit coverage proves phrase recognition and run selection; transport coverage proves the wire contract; an interaction test proves the composer chooses continuation only when a matching Collective run exists. Runtime source checks prove the request is forwarded without relying on the transient pending-context card. Native Collective execution and installed-Electron acceptance remain required and are not implied by source tests.
- Implementation and source verification (working diff, Windows): `Debate it out` and `Let's debate this: ...` are recognized as explicit commands. The last Collective assistant turn records its coordinator ID as a rich stream event; the composer sends `debate_mode`, `parent_coordination_id` and optional `debate_focus`. Older turns can recover only a completed task-board run with the same session ID and exact originating prompt. Debate runs are tagged so they cannot become the source of another debate. The runtime verifies that the parent exists, belongs to the authenticated owner and same session, is completed, and cannot be mixed with Gauntlet; it clears stale pending clarification state and routes directly to the framework-debate stage. Focused Vitest passed (4 files / 53 tests); Electron TypeScript check and Python byte-compilation passed; `git diff --check` reported no whitespace errors (existing CRLF warnings only). Runtime pytest collection is blocked on this workstation by missing `prometheus_client`, before the new tests can run. No runtime service was restarted or package/installer built; live debate and installed-Electron acceptance remain pending.

### C08. Pioneers, coordinator and agent inspection

- Repair Q06/Q07: coordinator/system at the top, spawned agents below, sub-agents attached to actual parents. Do not fabricate hierarchy for events lacking parent information; show unassigned relationships honestly.
- Restore and retain Pioneer identity, lanyard/badge presentation and live work inspection. One canonical identity must connect badge, sidebar, activity, task and result.
- Independent visibility toggle and full-panel/dock-mode toggle; dock shows live work with truthful totals and access to overflow; full panel groups active, queued and collapsible completed/failed agents.
- Show task, model when reported, current activity, output, failure/recovery and handoff status; preserve selection and hidden state across arrivals. A failure must indicate whether coordinator continuation is known, unknown or blocked.
- Acceptance: six-plus workers and nested children remain reachable at compact sizes; agent detail is useful, resizable and recoverable without taking over the composer.

### C09. File explorer, search and file operations

- Repair Q01/Q08: independent explorer sizing and remembered state, stable selected-file reveal, reliable pointer and keyboard resizing.
- Verify tree expansion persistence, loading/error/retry, large directories, hidden-file filters, symlinks and workspace-boundary messaging. Keep exclusion defaults configurable and do not silently hide user files.
- Extend/verify quick-open and project text search with path, line and match navigation; file actions such as copy path, reveal in Explorer and open externally. Creating/renaming/deleting files needs explicit error and conflict handling.
- Show Git status/dirty buffers where supported without visually overloading every row. File selection as prompt context must be distinct from opening a file in the editor.
- Acceptance: navigate a large repository and search results without UI stalls; destructive actions are scoped; search cannot mutate files.

### C10. Editor and notebooks

- Repair Q04: durable multi-file buffers, dirty markers and save/discard/cancel handling across close, project change, task change and app exit. Detect external modification before overwriting.
- Extend/verify multiple file tabs, preview versus pinned tabs, line navigation, find/replace, line numbers, syntax rendering, wrap, font controls, diagnostics and copy-selection context. Decide whether to extend the current editor or adopt an editor component only after footprint, license, accessibility and Electron checks.
- Preserve existing Vim and language-server behavior; errors must not masquerade as an empty file. Notebook saves must preserve metadata, outputs and cell order.
- Scope: a capable task-adjacent editor, not a full debugger/IDE replacement. A debugging suite is a separate future proposal.
- Acceptance: edit two files, switch views, receive external file changes, cancel a close and recover the exact buffers; save only after conflict resolution.

### C11. Changes, diff review, Git and worktrees

- Repair Q16 and verify all entry points use coherent review behavior: changed-file list, file counts/additions/deletions, inline and side-by-side views where useful, contained long-line scrolling and next/previous file navigation.
- Distinguish proposed agent edits, actual working-tree changes, staged changes and committed changes. Show untracked/binary/renamed/deleted files rather than silently omitting them.
- Extend/verify review, selective staging, commit message, branch selection and explicit push/PR actions according to available native APIs. Preserve unrelated changes; no automatic commit/push implied by task completion.
- Review worktree creation/switch/merge/removal, dirty-worktree safeguards, branch conflict recovery and task ownership. Force removal is a separately confirmed destructive action, not a convenience next to normal navigation.
- Acceptance: multi-file changes can be inspected and approved without losing context; the UI identifies exactly which files/ref an action will affect and handles Git errors without claiming success.

### C12. Terminal and process workspace

- Repair Q03: terminal sessions belong to workspace/task identities independently of view mounts. Hiding, resizing or switching to Browser must not kill them.
- Extend/verify named terminal tabs, create/select/close, shell/cwd identity, process-running/exited state, search/copy, scrollback, font/wrap behavior and resize fitting.
- Distinguish a persistent user terminal from agent command execution logs. Allow navigation from a command event to its output without implying the user terminal ran it.
- Define reconnect/exit behavior accurately: app restart cannot promise process reattachment unless the backend actually supports it. Show ended sessions and retained output clearly.
- Acceptance: harmless long-running process survives panel transitions; explicit termination affects only its process/session; no background process is killed by a layout reset.

#### C12 terminal view-ownership repair — pending verification (2026-10-10)

- Expected behavior: opening or hiding the same Code terminal in a different panel must not spawn a replacement PTY or kill the process when one renderer view unmounts. Only an explicit Stop process action may issue the existing PTY kill command. A stopped terminal visibly reports that its process ended and can start a fresh shell on the next open.
- Dependencies: the existing workspace firewall remains the authority for PTY creation. The Electron main process remains the owner of the process map; this work does not promise cross-app-restart reattachment.
- Required evidence: renderer/component and main-process contract tests prove duplicate create is idempotent, view cleanup is non-destructive, and explicit stop calls kill exactly the named session. Native long-running-process and installed-Electron checks remain pending.
- Implementation and source verification (working diff, Windows): pty:create now returns an already-owned session PID for a repeated terminal ID rather than replacing the process. TerminalPane cleanup removes renderer listeners and its xterm view without killing the shared PTY; the new named Stop process control is the only renderer path that sends pty:kill. It shows starting, running, stopping, exited, or unavailable status honestly. Focused Vitest passed (2 files / 3 tests); Electron typecheck passed; diff check completed without whitespace errors (existing CRLF normalization warnings only). Native long-running-process and installed-Electron checks remain pending.

### C13. Browser, previews and delivered artifacts

- Verify project browser navigation, address, back/forward/reload/stop, loading/error states, safe external opening and workspace ownership. Keep browser visibility separate from server/process lifetime.
- Provide useful HTML/site preview and source access, resizable preview space, refresh and generated-output history. Do not require opening a second demonstration app/webview to access a desktop feature.
- Verify actual native file save/download, save cancellation/errors, reveal/open/copy path, missing files and unavailable preview support. A requested download is not a verified saved file.
- Cover text/code, HTML, image, audio, video, generic binary and file-only outputs. Show provenance and relation to the task; retain fallback download/open options for unsupported media.
- Acceptance: every claimed artifact has a reachable preview or honest fallback and a verifiable native file action; untrusted preview content cannot control privileged desktop APIs.

### C14. Tasks board, milestones and handoff

- Verify relation among project, task, coordinator run, child work and conversation. Make the selected task's current objective, progress, blockers and outputs navigable from the board and conversation.
- Repair/verify `ProjectTasksPane` project matching, rejected-load handling, retry, freshness and polling behavior. Current initial load lacks an error branch; initial failure must not leave a permanent unexplained spinner.
- Extend/verify filters, long lists, detail resizing, task creation/edit/cancel and handoff receipts; no action should create a task against an unintended project when project matching fails.
- For handoff, show source/destination, branch/worktree or execution location, preserved brief, pending/accepted/failed status and a return link. Backend capability gaps become explicit dependencies rather than UI-only simulated success.
- Acceptance: a task can be followed from request to worker output to reviewed deliverable; stale status and failed transfers are visible and recoverable.

#### C14 task-detail fetch recovery — pending verification (2026-10-10)

- Expected behavior: if the selected task detail cannot be read, the pane must say so and offer explicit Retry and Close actions instead of showing an indefinite loading state. If a later background refresh fails after data was loaded, retain that last known task detail and show the refresh problem without implying current status.
- Dependencies: getTask remains the authoritative detail request; this renderer change does not infer task completion or add a task mutation route.
- Required evidence: component tests cover the initial unavailable state, successful retry, and preservation of prior task content after a refresh failure. Live task polling and installed-Electron acceptance remain pending.
- Implementation and source verification (working diff, Windows): TaskDetailPanel now gives an initially unavailable task an explicit error state with Retry and Close. A later failed refresh retains the last loaded task and adds a recoverable warning; the pane also exposes a named manual refresh control. Focused Vitest passed (2 files / 4 tests); Electron typecheck passed; diff check completed without whitespace errors (existing CRLF normalization warnings only). Live task polling and installed-Electron acceptance remain pending.

### C15. Skills, MCP, Routines, Eval, Pull requests and Design integration

- Inventory existing Code entry points and return routes for every feature; preserve them while simplifying navigation. Shared Design/Sites and Print/CAD workflows stay reachable without becoming competing Code landing pages.
- Verify skill/MCP discovery, enablement/capability status, scoped settings, tool availability/errors and selected context. A disconnected integration should explain affected actions without marking unrelated capabilities failed.
- Verify project-aware Routines/Scheduled execution, Eval/model-comparison entry points and PR review/open actions. Make remote/network side effects explicit and preserve the originating Code task when returning.
- Keep training and Mission Control modernization in the separate learning plan; this work supplies consistent navigation, status and panel contracts only.
- Acceptance: no existing capability is orphaned by the shell changes; navigation returns to the same project/task/draft. New backend functionality is not smuggled into this UI scope.

### C16. Connection, account, setup and diagnostics

- Verify persistent Settings/account access at every window size. Keep Memex Anywhere and Local LLMs naming intact; show identity, authentication and service capability health separately.
- Preserve editable drafts and local work while offline; identify which actions are unavailable and why. Last-known status must include freshness rather than appearing current indefinitely.
- Verify local setup/dependency recovery entry points, actionable tool-not-found guidance, cancelled setup, invalid path correction and retry without redirect loops. Do not install software during UI review.
- Extend/verify a compact diagnostic view with app/runtime versions, routing summary, request/run identifiers and redacted support export. No secrets in screenshots, clipboard exports or logs.
- Acceptance: authentication success is not confused with runtime readiness; users can diagnose a problem without leaving or losing their Code task.

### C17. Adaptive layout and window management

- Apply Q01/Q02/Q06/Q08/Q09 to every workspace panel, including task details, file preview, browser, diff, inspector and agent detail—not only explorer and dock.
- One versioned layout contract: preferred size, rendered size, visibility, dock mode, placement, selected content and intended persistence scope. Separate view state from run/process state.
- Use actual container size and native-control insets; preserve central task/composer minimums, prioritize essential controls, and use recoverable drawers/overflow at constrained sizes.
- Support resizing, maximizing/restoring, high DPI, mixed-DPI monitor moves, taskbar/work-area changes, display removal and long/tall windows. Bring restored windows back onto available displays.
- Proposed presets: focused conversation, code review, agent monitoring; customizable panel arrangements can follow the common state contract. Arbitrary drag-anywhere layout configuration is a later extension, not a prerequisite for dependable resizing.
- Acceptance: every panel obeys the same sizing/persistence rule; adaptive collapse never destroys user preferences; actual supported minimum is documented.

### C18. Visual system, accessibility and input

- Define reusable typography, spacing/density, borders, icons, semantic colors and interaction states. Use a coherent icon set for UI chrome, not decorative emoji substitutes for tool status.
- Repair Q11/Q12: separate text scaling from density and editor/terminal font settings; avoid tiny fixed-pixel activity/agent text. Validate contrast rather than relying on dark-theme appearance alone.
- Keyboard-complete menus, command palette, dialogs, lists, resize handles, tabs and search; predictable Escape/focus return; screen-reader labels/status and reduced-motion support.
- Tooltips explain unfamiliar controls; disabled states explain unavailable actions. Ensure hover-only actions are discoverable through focus/touch. Check IME composition and non-English/long labels without assuming English string length.
- Acceptance: core task workflow is usable without a mouse; text scaling preserves legibility and access to every primary action; status is not communicated by color alone.

### C19. Performance, notifications and durability

- Measure time to usable workspace, project/task switch, input latency and scroll/resize responsiveness with large histories and agent-event bursts. Establish machine-relative budgets before optimization; do not invent universal timing claims.
- Reduce unnecessary rerenders, bound DOM growth/log payloads, batch stream presentation and avoid resize/layout feedback loops. Virtualize only with preserved selection, accessibility and scroll anchors.
- Proposed notifications: completion, approval needed, blocker, meaningful failure; no toast for each token/tool event. Keep in-app attention indicators, unread states and configurable native notifications consistent.
- Test offline recovery, renderer reload, app update migration, malformed persisted layout, missing files and interrupted saves using isolated profiles. User data and task buffers must migrate without destructive resets.
- Acceptance: long sessions remain responsive, failure/attention is visible without spam, and malformed layout state falls back safely without deleting history.

### C20. Verification, documentation and release integrity

- Maintain a feature/surface matrix and a requirement-to-test ledger. Each ticket records evidence, expected behavior, affected entry points, ownership, dependencies, migration needs, tests and packaged verification.
- Use component/state tests plus isolated Electron functional tests and visual/geometry checks. Keep live model runs bounded and separately authorized; use deterministic fixtures for large agent/disconnect histories.
- Verify shortcut help, settings descriptions, empty-state copy, release notes and upgrade onboarding against actual implemented behavior. Remove no feature merely because its test is difficult.
- Package only after acceptance gates; increment installer version, verify installed version and update metadata, provide exact installer location, and retain a rollback route. No push/release without explicit direction.
- Acceptance: each workstream is passed, explicitly deferred with reason, or blocked with a named dependency. No blanket parity claim based on partial coverage.

## Proposed whole-workspace interaction model

This is a design proposal for approval, not an implemented redesign.

- **Left navigation:** Memex Code switch, Code destinations, project/task navigation and attention indicators. Explorer is independently available; its visibility should not remove the workspace switch or all task navigation.
- **Task header:** current project/task, execution location and branch/worktree context; compact actions for task operations and opening tools/inspection. Secondary actions move into an overflow menu based on actual available width.
- **Central work area:** conversation remains the primary task surface. Editor, changes and output review can be brought alongside it when space permits or selected as a full-width view when constrained. Switching surfaces retains all underlying state.
- **Composer:** anchored within the central task area, with context attachments above input and model/mode/preferences beneath. It remains usable when tools or agents are open; it does not compete with a fixed overlay for the same pixels.
- **Right inspection area:** agent detail, run inspection, changes/output context use a consistent resizable surface. Switching an inspector remembers its prior selection. Pioneers retains its distinct badge/tree presentation; it is not reduced to a generic activity list.
- **Pioneer dock:** coordinator at top, agent hierarchy below, compact current-work summaries with an explicit path to full detail. Visibility and dock/full-panel are separate controls. Its placement is constrained by the workspace's reserved space rather than arbitrary viewport offsets.
- **Bottom tools:** terminal/browser within a remembered split. Hiding is not closing; closing is not terminating without a clear process-lifecycle action. A maximized tool view has an obvious restore action.
- **Compact configuration:** central task and composer take precedence. Secondary surfaces open in explicitly dismissible drawers/full-width views with return controls. Auto-collapse is temporary presentation state; returning to a larger window restores preferred layout.
- **Large configuration:** use extra width for optional editor/review/inspection splits, not only wider empty margins. Preserve a readable prose measure while letting code, tables and diffs use more space.

### Persistence and scope contract

| State | Proposed owner | Rule |
| --- | --- | --- |
| Global text/density/default preferences | Desktop user profile | Workspace override is explicit; no silent default changes. |
| Window bounds/display placement | Desktop window | Restore into the current display work area; handle removed monitors. |
| Panel sizes/visibility/mode | Workspace layout | Keep preferred sizes separate from transient auto-fit; version and migrate safely. |
| Task scroll/collapse/inspection selection | Task view | Switching task restores its own view without changing execution state. |
| Draft, attachments, quality bar and per-task overrides | Project + task, including an unsent-task identity | No cross-task leakage; verify referenced attachments still exist. |
| Unsaved editor buffers | Canonical file/workspace identity | Independent of mounted view; conflict-aware save and safe close. |
| Terminal process and retained output | Terminal session + workspace | View changes cannot terminate it; reconnect support must be real. |
| Run/worker state and event cursor | Authoritative run identity | Renderer caches and reconciles; it cannot infer success from losing the connection. |

## Master delivery order and dependencies

The detailed tactical gates below support this order; they do not restrict scope to Q01–Q16.

| Milestone | Workstreams | Deliverable and exit gate |
| --- | --- | --- |
| M0 — Full baseline and design agreement | All C01–C20 | Surface inventory, capability map, scoped task journeys, existing behavior screenshots and backlog classification. Approve desired navigation and state semantics before production changes. |
| M1 — Preserve work and ownership | C02–C05, C07, C10, C12, C19 | Durable drafts/buffers/process lifetimes, safe task actions and restoration. No silent loss/misrouting in navigation and recovery tests. |
| M2 — Unified shell and adaptive panels | C01, C09, C17, C18 foundation | Consistent shell/panel components, sizing/persistence, native-safe overlays and container-aware toolbars. Geometry matrix passes for essential controls. |
| M3 — Complete task and agent interaction | C03–C08, C14 | Discoverable history, composer/context controls, chronological stream, usable Pioneers, lifecycle/board/handoff states. Fixture task journeys pass. |
| M4 — Work product and developer tools | C09–C13, C15 | Explorer/search, editor, terminal, changes/review/worktree, browser/artifacts, integration return routes. End-to-end local work-product journey passes. |
| M5 — Whole-experience polish and hardening | C16, C18–C19 plus all earlier surfaces | Connectivity/setup, accessibility, notifications, performance, errors, display transitions and migrations qualified. No unresolved work-loss or inaccessible-control defect. |
| M6 — Packaged acceptance and release | C20 and all | Full ledger reviewed, actual installed behavior verified, justified deferrals listed, versioned installer/update handoff after approval. |

Dependency rules: establish ownership/persistence before visual refactors; establish panel contracts before rebuilding each panel; stabilize event/state contracts before stream/agent presentation; preserve developer-tool process/buffer lifetimes before adding tabs; test runtime-dependent UI with fixtures until the native/runtime contract is verified. Shared components require regression coverage in Chat/Design without redesigning those modes.

## Complete task journeys to qualify

1. Fresh install/open Code → choose local project → understand execution location/trust → create task → attach context → choose mode/model/preferences → send → observe work → inspect tools/agents → review result → save/open output.
2. Existing user → reopen last project/task → recover unsent draft and open buffers → find an old task beyond the first 20 → switch between concurrent tasks without moving drafts or stealing focus.
3. Change request → inspect multiple proposed/actual edits → compare files → edit/save safely → test in a persistent terminal → stage/commit deliberately → optionally push/open PR only when explicitly chosen.
4. Long Gauntlet → provide quality bar → monitor coordinator/builders/critic → inspect failure and continuation → answer steering question → stop → add context → resume preserved work without duplicate execution.
5. Runtime disconnect → preserve visible history/draft → distinguish stale from failed → reconnect automatically → reconcile authoritative state → show explicit recovery if it cannot continue.
6. Large working session → resize/maximize/restore → change text scale → open Pioneers/detail/inspector/terminal → move across displays → recover off-screen window → retain preferred layout and accessible composer.
7. Generated artifact → preview/source → download/save → cancel/save failure → retry → reveal/open actual saved file; unsupported media retains a useful fallback.
8. Permission/tool/setup problem → understand blocked action → open relevant settings/setup → correct configuration or cancel → return to unchanged task; no implicit privilege or route change.
9. Skills/Routine/Eval/PR/Design entry from Code → inspect/use supported feature → return to original task, project, draft and panel arrangement.
10. App upgrade/restart → migrate layout/drafts/history → retain recoverable work → identify processes/runs that can and cannot reattach → verify version/update source without pretending an old installed build has new code.

## Scope decisions and explicit deferrals

- Required: full Code workflow and all existing surfaces; dependable responsive layout, Pioneers, task history, context controls, outputs, safety and recovery. These are not optional cosmetic follow-ups.
- Proposed extensions to review as a bundle: richer task organization, quick-open/search, multi-file editing, expanded Git review and notification preferences. Audit existing capabilities first and reuse them.
- Later unless separately approved: arbitrary drag-anywhere workspace designer, detached cross-window panel synchronization, full debugger/IDE replacement, new provider/training engines and changes to remote execution infrastructure.
- API gaps: record the missing capability and a Core/native bridge contract request. This plan does not authorize backend changes, fake a successful action, or remove the UI capability to make a test pass.
- Do not assign dates or claim a complete implementation estimate until M0 has verified native/runtime capabilities and the extension scope. Deliver in testable milestones rather than repeated installer-sized cosmetic tweaks.

## Supporting tactical regression sequence and gates

### 1. Establish acceptance fixtures before changing UI

Cover empty project, many sessions, long project/file names, long code/output, multiline composer with attachments and Gauntlet bar, at least six live Pioneers including nested children, completed/failed agents, and active/reconnecting/completed/stopped runs. Use synthetic content and isolated test user data; do not populate the user's real history.

Add failing regression tests for Q01–Q05 first. Capture baseline layout measurements/screenshots. Record capabilities and shortcuts already offered so later work cannot quietly remove them. Finalize the supported minimum at the existing 900 x 600 logical-pixel window floor before claiming smaller split-screen support.

Gate: reproducible tests and explicit expected behavior, with no production edits yet beyond approved test infrastructure.

### 2. Protect user work and session ownership

Implement Q03–Q05 and Q13: durable terminal sessions, editor buffers and dirty guards, scoped drafts, project/session restoration, and context-aware new-task commands. Audit switching code panes, switching whole app workspaces, switching project/session, and closing/reopening windows separately.

Gate: no lost unsaved content or accidental process termination in isolated tests and packaged-app checks.

### 3. Repair adaptive layout as a coherent system

Implement Q01–Q02, Q06, Q08–Q09. Use one layout-state contract for sizes/visibility and a measured available-content rectangle. Clamp rendered dimensions without destroying stored preferences. Keep composer and primary task controls usable first; secondary panels can collapse into recoverable drawers/dock views. Do not merely add viewport-fixed offsets.

Preserve separate controls for Pioneers visibility and full-panel/dock mode. Provide explicit reset for the current workspace, with any reset-all action separately labeled. Respect native title-bar insets and window scale.

Gate: geometry assertions and screenshots show no unintended overlapping surfaces, hidden primary controls, or unreachable panel toggles.

### 4. Complete Pioneer and work-stream usability

Implement Q07 and Q14, then verify Q15. Preserve identities and parent IDs, truthful running/queued/finished totals, user-selected hiding, useful per-agent detail, and final outputs. Keep narration, tool events, and status chronological and distinguishable. Display provider-supported reasoning content according to available data and user controls; never fabricate a reasoning stream to fill missing events.

Gate: six-plus-agent fixture, nested worker drilldown, lifecycle transitions, session switching, and interrupted/replayed streams pass without duplicate identities or text.

### 5. Polish navigation, accessibility, text and review surfaces

Implement Q10–Q12 and Q16. Improve Projects discovery, narrow menus/toolbars, keyboard operation, readable scalable text, inspector/diff navigation, and clear empty/error states. Keep Memex terminology unchanged. Optional conversation width preferences should not become another competing layout system.

Gate: keyboard-only and 90/100/110/125 percent text-scale checks pass. Settings accurately describes what is resizable and persisted.

### 6. Installed-app qualification and release decision

Run the matrix below on an isolated packaged build. Only after visual and functional qualification, increment the build and provide the installer with the exact verified path. Commit/release/push only under the user's explicit release direction. A source test result is never described as an installed fix.

## Display and interaction validation matrix

| Axis | Required cases |
| --- | --- |
| Logical app window | 900x600 minimum, 1280x720, 1366x768, 1920x1080, large/ultrawide, narrow/tall window at supported minimum width |
| OS display scale | 100%, 125%, 150%, 200%; physical mixed-DPI monitor move when hardware is available |
| App text scale | 90%, 100%, 110%, 125%; comfortable and compact density |
| Panel combinations | Navigation/explorer independently shown/hidden; Pioneers hidden/full/dock; worker detail; inspector; terminal/browser; multiline composer |
| Navigation | Project and session switching, Agent/Editor/Tasks/Projects, leaving Code and returning, restored window/restart |
| Work safety | Unsaved text/notebook edit, draft with attachment/bar, running terminal process, active agent run |
| Run states | Queued/loading, streaming, awaiting approval, reconnecting, retry, stop, resume, worker failure, completed output |
| Accessibility | Keyboard-only, visible focus, Escape behavior, resize separators, long labels, accessible names, contrast and reduced motion |

Use all sizes for critical geometry; use pairwise combinations for the larger matrix and explicit worst cases (minimum size + largest text + multiple panels). Do not claim full mixed-DPI or physical-display coverage from viewport emulation. OS settings will not be changed during review without coordination.

Required automated layers: pure layout/state tests; component lifecycle and keyboard tests; Electron interaction tests against isolated data; screenshot and rectangle assertions in packaged Electron. Existing 32 tests remain baseline coverage, not the new acceptance suite.

## Unverified areas and decision boundary

The installed live review so far covers navigation, project selection, connection indication and resizing. It did not start inference, exercise active Pioneers, open/close a running terminal process, edit a user file, test approvals, restart the app, or complete a full display matrix. Those areas have explicit planned checks above; source findings are not mislabeled as live results.

The user approved implementation and requested continued execution with milestone updates. Continue the agreed sequence without requesting approval again for already authorized work. Training/Mission Control work remains separate.

## Acceptance ledger and continuation contract

Follow `AGENTS.md`. This ledger supersedes earlier conversational claims that numbered small patches were completed milestones. The delivery milestones remain M0–M6. Historical test results above are evidence of automated checks only.

| Milestone | Implementation | Acceptance verification | Evidence / next required action |
| --- | --- | --- | --- |
| M0 | Historical baseline recorded; checkpoint reconciled 2026-10-15 | Partial | See the current checkpoint below. Native capability inventory and current installed-app review remain open. |
| M1 | Partial | Pending | `3f7fdbf`; reported 129 automated tests do not close lifecycle, recovery, draft and work-loss journeys; reproduce each required journey |
| M2 | Partial | Failed / incomplete | `3f7fdbf`, `f76d3e3`; user reports unacceptable dock/stream layout after packaging; verify reserved layout space against reference and full geometry matrix |
| M3 | Partial | Pending | History/filter/agent/stream changes exist; verify identity, hierarchy, chronology, drilldown and six-agent fixtures; do not infer missing backend events solely from screenshots |
| M4 | Partial | Pending | Editor/terminal foundations exist; qualify work-product journey, native save, review and process preservation |
| M5 | Partial | Pending | Command-palette keyboard semantics and task-board recovery are covered in source tests; complete accessibility, recovery, scaling and cross-surface qualification remains |
| M6 | Local installer 0.1.138 artifact present | Pending | Artifact hash recorded above; bundled source identity, installed acceptance, full ledger review, and release qualification remain open |

### M0 current checkpoint (2026-10-15)

- Inspected source: commit `77340fe` on branch `ccr-a4a24fed-5k553t`; implementation commit `f4e34bb` sets version `0.1.141`, followed only by plan-record commits in the inspected history. Model-location/import commit `4f23c6c` is an ancestor of this source.
- Working tree was clean at inspection. The earlier uncommitted narration/provider changes are no longer dirty in this checkout; their historical evidence remains at the Code narration section below and does not establish installed behavior.
- Model location and add/import behavior: implementation is present through `4f23c6c`; typecheck and the full 793-test suite were reported passing at that commit. Real Ollama pull/import and installed Electron interaction were not performed.
- Package evidence: `release/Memex Desktop Setup 0.1.141.exe`, 230,491,470 bytes, SHA-256 `828AB36924775C090109CB2D8A3C4EB2B02E04FCA5F474EC7145521DF4D2C5E5`. `release/latest.yml` SHA-512 and size match this file. `release/win-unpacked/resources/app.asar` declares `0.1.141` (SHA-256 `58A3B3A97F96A4DF9D92C38BCDC05369D01432BCFF08BFCEC7BB05DC1A71D14E`); its renderer bundle contains the Add/import, GGUF, Modelfile and location-label strings, and the main/preload bundles contain the model import and Ollama pull channels. This verifies the unpacked package contents; the installer was not executed.
- Installed baseline **(superseded: 0.1.138 was installed over this later the same day; see "X02 installed check" below; the 0.1.134 values here are historical)**: `C:\Users\panca\AppData\Local\Programs\Memex Desktop\Memex Desktop.exe`; `resources/app.asar` declared version `0.1.134`. SHA-256: executable `CDF59A6B5B631BEF27420DAE9DA06066A18ADE4ABEFE22178E3CF5E13E2AF2E7`; app.asar `722BF0A4593C1DB73FF4818CFFD649811659EA85BDFB24C1098064BB036AC76E`. No Memex process was running during inspection. This installed build predates `4f23c6c`, so it cannot qualify the model-location/import feature.
- M0 remains partial: the current package identity and local installed version are now recorded, but no UI screenshot or interaction review was performed, and the surface/capability inventory has not been completed against the master matrix. The installed build on this workstation was 0.1.138 (verified product version `0.1.138.0`, app.asar identical to the build) before 0.1.141 was installed; do not treat package contents or an older installed build as live acceptance of 0.1.141 behavior.
- Next M0 action: launch 0.1.141 in an isolated install/profile and complete the surface/capability inventory against the existing interaction and display matrix. Mark prior visual/runtime evidence current, stale, or not performed. Until then M0 remains partial.

For each item being worked, append or link an evidence record with:

- Original criterion ID and expected user behavior.
- Implementation status: pending, partial, or implemented.
- Verification status: pending, passed, failed, blocked, or stale; include each required check and its actual result.
- Tested commit/diff, app version and environment. For packaged checks: artifact SHA-256 and verified executable/bundle identity.
- Evidence paths and commands, distinguishing automated, browser, packaged and installed checks.
- Outstanding criteria, dependencies, blocker if any, and concrete next action.

**Packaged build 0.1.133 (2026-10-13).** `release/Memex Desktop Setup 0.1.133.exe`, 230,459,463 bytes, SHA-256 `59e24a77fc0e08c1a139f01664e1eb742e4b306f4436d224bb82d2973013736e`; `latest.yml` SHA-512 matches the file recomputed on disk; unpacked executable product version `0.1.133.0`; `resources/harness/{agents,native}` present. Built by `npm run package` from the tree committed as `481a224..28c3f3d` plus the version bump (renderer and electron typecheck clean, vitest 81 files / 786 tests). Bundle probes found `Attach text files`, `Attach as text context`, `Open Agents`, `Stop process` and `debate_mode`. Two build defects were fixed on the way and are not product changes: root `tsconfig.json`/`tailwind.config.js`/`postcss.config.js`/`quick.html` had been deleted from the working tree, and `node_modules` had been converted to a pnpm layout on 2026-10-12, under which electron-builder's `node-pty` rebuild compiles its TypeScript sources and fails — restored with `npm ci` from `package-lock.json`. Version jumps from 0.1.131 to 0.1.133 because a 0.1.132 installer already existed in `release/` without a matching `package.json`. **This is a build-and-bundle check only; installed acceptance of every pending slice (C03, C04, C06/C08, C07, C12, C14, M2 layout) remains not performed.**

Do not mark a milestone accepted until its exit gate and all mandatory item checks pass. User-approved deferrals must be explicit. Preserve historical evidence but mark it stale when affected code changes.

Current handoff (reconciled 2026-10-15): source/package evidence is current through 0.1.141, while the installed app on this workstation was 0.1.138 before the 0.1.141 install (the 0.1.134 install had been replaced; see "X02 installed check"). See “M0 current checkpoint” above. The Code-mode UI plan remains unfinished. M0's next action is live review of 0.1.141 in an isolated profile and completion of the surface/capability inventory. Then continue M1–M6 against their existing acceptance gates. No live UI review was performed in this checkpoint, so source/tests/package evidence must not be reported as installed visual acceptance.

## X01. decomp.wtf integration (user-requested, 2026-10-15)

Objective: bring https://github.com/i12bp8/decomp.wtf (MIT; local Python app + web UI + `decomp mcp` stdio server; Linux toolchain, runs in WSL 2 on Windows / Docker on macOS) into Memex Desktop **as an integration with a separately installed copy**, not vendored code. Placement: Dev bottom pane beside Browser (user stated no preference).

Expected user behavior and acceptance ledger (status: implementation / verification / packaging / installed acceptance tracked separately):

| ID | Expected behavior | Acceptance checks | Evidence required |
| --- | --- | --- | --- |
| X01a | Dev toolbar has a **Decomp** pane toggle (works without a project folder). | Toggle opens/closes pane; closing hides the native view; other panes unaffected. | DOM test; packaged check |
| X01b | Pane detects the `decomp` CLI, starts the app via `decomp url`, and shows its live UI in the sandboxed native pane. | Output parser accepts only `http://127.0.0.1:<port>/?k=<secret>`; anything else is rejected. Missing CLI → "Install decomp.wtf" state, no crash. Start failure/timeout → error state with Retry. | Unit tests (parser, states); packaged check with a real install |
| X01c | Not installed state links to the official installer page and never runs an installer for the user. | Link opens in system browser; no install command executed by Memex. | DOM test |
| X01d | Settings → "decomp.wtf agents": shows `decomp connect --list`, runs `decomp connect` on click, offers copyable `claude mcp add decomp -- decomp mcp`. | Missing CLI explained; output shown verbatim; no secret persisted. | DOM test; packaged check |
| X01e | The secret URL is never logged or persisted by Memex. | grep of main/renderer for logging of URL; no config-store write. | Code review |

Dependencies / known gaps: Memex's own agent runtime lives in the backend; registering `decomp mcp` into that backend's MCP client config is a backend/service action outside this UI scope and stays an explicit gap (X01d only drives decomp's own `connect` for Claude Code/Codex/etc.). Windows (WSL) and macOS (Docker) reachability of `127.0.0.1:<port>` from the Electron process is unverified. This sandbox cannot reach decomp.wtf, Docker or WSL, so real-install and packaged-Electron acceptance is **pending** until run on a desktop build.

Status: see handoff block below (updated as work proceeds).

### X01 status / handoff (2026-10-15, branch `ccr-a4a24fed-5k553t`)

| ID | Implemented | Verified | Packaged | Installed acceptance |
| --- | --- | --- | --- | --- |
| X01a Decomp toolbar toggle | yes | typecheck only; no DevView DOM test | not performed | not performed |
| X01b detect/start/embed | yes (`electron/decomp.ts`, `decomp-pure.ts`, `DecompView`) | URL parser + view states unit/DOM-tested (jsdom, mocked bridge) | not performed | not performed (needs real `decomp` install) |
| X01c missing-install state | yes | DOM-tested (installer link, Retry) | not performed | not performed |
| X01d Settings connect | yes (`DecompConnect`) | DOM-tested with mocked bridge | not performed | not performed |
| X01e secret not logged/persisted | yes: address hidden in pane, `redactSecrets` on shown output | code review by author only | n/a | n/a |

Checks run: `tsc --noEmit` clean; `vitest run` 33 files / 156 tests pass; `vite build` succeeds (compilation only). Environment: Linux sandbox, no Electron binary, no decomp.wtf, Docker or WSL. Not performed: DevView toggle DOM test, packaged Electron run, real-install run, Windows/macOS reachability, independent review.
Next action: on a desktop build with decomp.wtf installed, open Dev → Decomp, confirm UI loads and live view works; run Settings → Connect agents.

X01 update (Windows invocation): `decomp` is now run on Windows via `wsl.exe -d decomp-wtf --cd ~ --exec /usr/local/bin/decomp …` (what decomp's own `decomp.cmd` shim does), with the distro's presence checked via `wsl -l -q`; elsewhere the plain `decomp` command. Verified: tsc clean, vitest 33 files / 159 tests (invocation + distro-list parsing unit-tested). Not performed: run against a real WSL install. Open decision: whether Memex should also drive the install itself (see chat); no installer logic duplicated.

### X01f. Memex-performed Windows setup (user decision, 2026-10-15)
Expected: in the Decomp pane, when the `decomp-wtf` WSL distro is missing on Windows, **Set up decomp.wtf** lists exactly what will happen, requires confirmation, then performs the install steps of decomp.wtf's `install.ps1` itself (`electron/decomp-setup.ts`): WSL 2 (elevated `wsl --install --no-distribution`, restart notice), Debian image from Microsoft's DistributionInfo.json with SHA-256 check → `wsl --import decomp-wtf` (fallback `wsl --install Debian --name decomp-wtf`), then decomp.wtf's `linux-base.sh` (root) and `install.sh` (user `decomp`) downloaded from decomp.wtf. Omitted on purpose: Windows shortcuts/`decomp.cmd` shim (Memex calls wsl.exe directly). macOS/Linux keep the installer-page link.
Acceptance: nothing runs before confirmation; progress visible; success auto-starts the pane; restart-required and errors are shown, not hidden; no concurrent runs. 
Status: implemented. Verified: tsc clean; vitest 33 files / 165 tests (path mapping, LF, UTF-16/8 decoding, image selection, confirmation gate, restart message, auto-start); `vite build`. **Not performed:** any execution on Windows/WSL (elevation, import, linux-base.sh/install.sh, fallback path, drive-letter temp path), macOS/Linux setup, independent review. Risk to check first on real hardware: wsl.exe quoting/`--cd` with the temp path, and `decomp stop` before first install when the user does not exist yet (result ignored by design). Scripts are fetched unpinned from decomp.wtf, same trust as its installer.

X01 packaging evidence (2026-10-15) — **WITHDRAWN, do not use**: this one-off cloud build kept version 0.1.88 (a different binary under the existing version, hash differs from the 0.1.88 recorded above), was built under wine with node-pty not rebuilt, and was delivered split into parts. Not the project's normal packaging path. That artifact was also built from a stale base (`main`, 0.1.88), missing the 154 commits on `fix/pioneers` (0.1.119). The branch now merges `origin/fix/pioneers`; the decomp.wtf integration is version 0.1.120 on top of it. *(Superseded 2026-10-15: installers 0.1.135–0.1.138 have since been built from the merged source; see "X01 build evidence" and X02 below. The branch's first merge commit `3c643ff` had a single parent and did not record `fix/pioneers` as merged; this was corrected in `285a0a1`.)* What was built: Windows x64 NSIS installer built on Linux (electron-builder 24.13.3, Electron 31.7.7, wine 9 for rcedit/NSIS, `--config.npmRebuild=false`, node-pty win32-x64 prebuild used). Source commit 9cc7cb4. Artifact `release/Memex Desktop Setup 0.1.88.exe`, sha256 739c884ec20537bb2fa0ab6e353d6fe96c67dd824288fff2883f406f2728b4f4, 83,778,943 bytes. Verified only that the packed `dist-electron/main.js` and `preload-memex.js` contain the decomp IPC (`decomp:setup`). Unsigned; version string unchanged from 0.1.88 (not bumped). Installer was not executed, installed or launched (no Windows here): installed acceptance **not performed**.

### X01 build evidence (2026-10-15, supersedes the "Packaged: not performed" cells above for build existence only)

The decomp.wtf integration is now part of every installer built on branch `ccr-a4a24fed-5k553t` from `285a0a1` onward, on top of local `fix/pioneers` 0.1.133 (merged in `285a0a1`; `origin/fix/pioneers` was recorded as merged with `-s ours`, since the earlier tree already contained it). Built on Windows with `npm run package` (node-pty rebuilt natively, Electron 31.7.7, electron-builder 24.13.3), after `npm ci`, `tsc --noEmit` and `vitest run`.

| Version | Source | Tests at build | File | SHA-256 |
| --- | --- | --- | --- | --- |
| 0.1.135 | `285a0a1` | typecheck clean, 84 files / 820 tests | `release/Memex Desktop Setup 0.1.135.exe`, 230,473,832 bytes | `2329cf0c4243489cdbec71a7521e28d95dbb850249d7739412637a8b704a852d` |
| 0.1.136 | `39a77b0` | typecheck clean, full suite passing | `release/Memex Desktop Setup 0.1.136.exe`, 230,474,718 bytes | `f447e6fbdf04dcf98b6ba89e1d00a95dac42d560e71185fe5e9a53b6f3c9e946` |
| 0.1.137 | `e33de1b` | typecheck clean, 85 files / 832 tests | `release/Memex Desktop Setup 0.1.137.exe`, 230,476,059 bytes | `648ce9f7f1d105c71f72177ed6ee18b5c51984ba6eea305e151020cddeb0bb47` |
| 0.1.138 | `dd0c606` | typecheck clean, 89 files / 861 tests | `release/Memex Desktop Setup 0.1.138.exe`, 230,482,897 bytes | `0f589055a81d1eb86720ea1c1f6f06c0cf2c3010e7794d4866a4ce7b5b971cb0` |

The earlier 84 MB `0.1.120` installer, built from the unmerged branch, is **stale** (it lacked the local `fix/pioneers` work from 0.1.120 to 0.1.133) and must not be used. None of these installers has been executed, installed or launched; bundle identity (app.asar and executable version) is unverified. X01 installed acceptance (Dev, Decomp pane; Settings, Connect agents; X01f WSL setup on real hardware) is still **not performed**.

## X02. Chat/Code separation, Studio and Review (user-requested, 2026-10-15)

Objective: a basic user who only wants to chat is not shown Code; Chat and Code are separate shells with their own menus; Design and Art are one Studio; Research is a chat mode; Code gets a project card and an AI-assisted Review pane. User decisions recorded: Code is off by default and chosen in setup ("Do you want to enable Code?") and in Settings; Studio (Design) and Routines appear in both shells; Research becomes a chat mode; Eval is the Model Arena and lives under Agents; Admin lives in Settings for administrators only; Design and Art unify into one Studio; the Code menu is project card, Agents, Studio, Review, Routines (Scheduled inside), Skills, Memory.

Menus as built: **Chat** = New chat, Studio, Routines, Memory, then Pinned and Recents (chat sessions only). **Code** = project card, Agents, Studio, Review, Routines, Skills, Memory, then Pinned and Projects with their threads. The Chat/Code toggle appears only when Code is enabled. The old "More" menu is removed; Scheduled is a tab inside Routines; Pull requests are a tab inside Review.

| ID | Expected behavior | Implemented | Verified (automated, mocked) | Packaged | Installed acceptance |
| --- | --- | --- | --- | --- | --- |
| X02a | Code is off for new installs; a setup step asks; Settings has an Enable Code switch; installs that already used Code keep it; turning it off from a Code screen returns to Chat; every route into Code (palette, file drop, menus, welcome card) lands in Chat while off. | yes (`39a77b0`) | store, sidebar and palette tests; migration rule v10; wizard Code step (default Chat only, Code on only after Finish) tested in `SetupWizard.test.tsx` (added after 0.1.138, source only) | in 0.1.136+ | not performed |
| X02b | Chat and Code sidebars show only their own tools, pinned items and recents; Code hides New chat and chat-only workspaces. | yes | `UnifiedSidebar.test.tsx`: a chat-only user sees no Code; Code hides chat-only items | in 0.1.136+ | not performed |
| X02c | Backend per-user feature flags (`/api/v1/permissions`) hide revoked workspaces everywhere and move a user off a revoked screen; Code needs both the user's switch and the backend's; unreadable permissions restrict nothing. | yes (`e33de1b`) | store and sidebar tests | in 0.1.137+ | not performed; never run against a backend that actually restricts a user |
| X02d | Settings shows and edits the desktop identity (a label, not a login) and re-reads permissions after a change; an administrator section appears only when the backend reports admin. | yes | identity tests; administrator section tested (hidden for non-admin or unreadable permissions, shown for admin, re-checked after an identity change; added after 0.1.138, source only) | in 0.1.137+ | not performed |
| X02e | Research is a composer mode, not a tab; existing research threads migrate into Chat history; research mode is hidden if the backend revokes it. | yes (`087a86d`) | store tests including the migration function | in 0.1.138 | not performed |
| X02f | Eval Bench is the Model Arena, a tab under Agents (Code only, follows the `eval` flag). The arena modes in `MODEL_ARENA_PLAN.md` remain **unimplemented**; only the rename and placement changed. | yes (`1f0a71b`) | `AgentsView.test.tsx` | in 0.1.138 | not performed |
| X02g | Studio replaces Design, Sites and Art & Print: Create (Prototype, Site, Deck, Image, 3D concept; the kind picks the conversation bucket and backend mode), Open Design (upstream UI in the sandboxed native pane at an editable http(s) address, default `http://127.0.0.1:7456`; never installed or started by Memex), and 3D & CAD and Print (desktop only). Old tab names and saved state migrate into Studio kinds. | yes (`f8cced3`) | `studio-view.test.tsx`, store tests (kinds, flags, migration function) | in 0.1.138 | not performed; Open Design never run against a real install |
| X02h | Code shows a three-line project card (name and branch; ahead/behind and changed count; last commit) from a read-only git summary, refreshed every 30 s and on window focus. | yes (`ba73eac`) | parser and card tests with fake git output | in 0.1.138 | not performed; not run on a real repository |
| X02i | Review: the open project's uncommitted changes with per-file diffs, plus "Review all changes with AI" and "Review this file". The review is a plain chat turn (mode chat, no tools), says it saw only diffs, and names files that did not fit. Pull requests are a second tab. | yes (`dd0c606`) | prompt, path-safety and view tests with a mocked stream | in 0.1.138 | not performed; **review quality never evaluated against a real model** |

Checks run on `dd0c606`: `tsc --noEmit` clean; `vitest run` 89 files / 861 tests pass. Not performed: any run of the packaged or installed app, a real backend with per-user restrictions, a real git repository through the IPC, Open Design, a real model review, independent review, and the display matrix above.

Known gaps and cautions:
- Studio "Deck" is a prompt-led kind that shares the Prototype bucket and relies on wording to select the backend's deck skill. Prototype/Deck and Image/3D share histories by design.
- The backend `design.py` still generates HTML with Ollama using Open Design's skill prompts. Open Design's own generation, design systems, plugins and exports are reachable only through the embedded Open Design tab.
- Review sends at most about 60,000 characters of diff (30 files); anything beyond is reported as partial.
- Dead code removed after 0.1.138 (source only, no behavior change): `TabBar.tsx`, the unused `layout/Sidebar.tsx`, and the unreachable `admin` route in `AppShell`. Source now has 90 test files / 867 tests passing; these changes are not in the 0.1.138 installer.
- Feature flags are enforced in the UI only. Server-side enforcement is the backend's (`_enforce_chat_features`) and is not changed here.
- Identity is a trusted header, not authentication; admin rights come only from the Authentik group assertion.

Next action: install 0.1.138 in an isolated profile, verify the bundle version, then walk X01 and X02 on the real app: new-profile setup (answer No, then Yes to Code), Chat and Code menus, Studio kinds, Open Design with and without a running instance, the project card and Review on a real repository, and an identity change against a backend with a restricted user.

### X02 installed check, first run of 0.1.138 (2026-10-15)

**Install.** With the user's agreement, and after the user closed the running 0.1.134 app, `release/Memex Desktop Setup 0.1.138.exe` was run silently (`/S`, exit code 0) over the per-user install at `C:\Users\panca\AppData\Local\Programs\Memex Desktop`. Verified: `Memex Desktop.exe` product version `0.1.138.0`, SHA-256 `D7D24674EA23BC5366F42DA484AD0CAD4872627BE229A452405C5FF89E7DDA90`; `resources/app.asar` SHA-256 `EB0488A12EDA7BC3C91B20E10D5D6A1939DEEF83212159E33B14CB5A53B307B5`, byte-identical to the asar produced by the build (`release/win-unpacked`); its `package.json` is `memex-desktop 0.1.138`; `resources/harness/agents` present. This supersedes the "0.1.138 identity unverified" caveat in the M0 checkpoint for the installer's contents.

**Method and limits.** The installed app was launched with `MEMEX_USER_DATA_DIR` set to a throwaway profile, so the user's normal profile, config and stores were not read or written. It is **not** isolated from the backend: the app still reached the user's configured runtime and showed the user's existing synced conversations (for example a Prototype thread dated Oct 13), so nothing was created in the app beyond switching views. The setup wizard was completed by the user, who chose "Chat and Code". Inspection used the app's DevTools port (read-mostly: switching tabs, opening the palette, toggling the Code switch and restoring it).

| Check | Result on 0.1.138 (installed) |
| --- | --- |
| Persisted state after setup | store version 12, `codeEnabled` true, `shellMode` code |
| Wizard | 7 steps; the Code question appears; routing for the throwaway profile written as a single pinned model |
| Code menu | Chat/Code toggle; project card ("No project open"); Agents, Studio, Review, Routines, Skills, Memory; Pinned; Projects. Matches the design. |
| Chat menu | New chat, Studio, Routines, Memory; Pinned; Recents. Code items absent. |
| Studio | tabs Create / Open Design / 3D & CAD / Print; kinds Prototype, Site, Deck, Image, 3D concept; the Prototype history lists the user's existing design thread |
| Open Design | with an Open Design instance answering on `127.0.0.1:7456`, the tab embedded its real UI in the native pane (second web contents at that address). The "not running" state was not seen. |
| Agents | tabs Builds / Model Arena; the arena shows its empty task list |
| Review | no project open: "Open a project to review its changes." Pull requests tab present. |
| Routines | Threads / Schedules |
| Command palette | Code on: Chat, Code, Studio, Routines, Agents, Memory, Scheduled work, Skills & plugins, Review, Settings, New Chat thread, Toggle sidebar. Code off: the Code items are absent. |
| Settings | Identity first (shows the name entered in setup), Memex Code switch, no administrator section for this user |
| Code switch off | `codeEnabled` false, shell chat, sidebar reduced to Chat's menu with a plain "Memex" heading and no Chat/Code toggle; switched back on and restored |

**Not performed:** the "No" answer to the Code question on a fresh profile (the user chose "Yes"); the project card and Review on a real repository (no project was opened); the AI review with a real model; Studio generation of any kind; the Open Design "not running" state and address editing; 3D & CAD and Print panels; an identity change and a restricted user against a real backend; Decomp (X01) end to end; the display matrix. A cosmetic duplicate was noticed: Chat mode shows "New chat" both in the menu and as the Recents button.

Next action: on the same install, open a real project folder and check the project card and Review (Changes and an AI review with the selected model), then run the X01 Decomp pane.

## X03. Findings from the first run of 0.1.138 and fixes in 0.1.139 (user-reported, 2026-10-15)

User findings on the installed 0.1.138: Code-off mode works and all Code panes are gone; the project card works. Open items reported: (1) Studio has no way to start or separate sessions and no library of earlier work; (2) the model picker does not show where a model is; (3) loading a model (Qwen3 14B at least) appears to do nothing; (4) the Gemma embedding model is not assignable or usable with Memex, only with MemPalace.

| ID | Expected behavior | Implemented (0.1.139) | Verified (automated) | Packaged | Installed acceptance |
| --- | --- | --- | --- | --- | --- |
| X03a | Studio's Create panel has a rail with Threads (New <kind>, search, the kind's history, rename/pin/delete) and a Library of everything Studio made (pages, images, other files) across all kinds, searchable, with Preview and Open thread; the rail can be hidden. Studio no longer repeats its threads in the left sidebar. | yes | `studio-library.test.tsx` (library collection and ordering, new thread, kind-specific threads, preview, open thread, empty state, hide) | in 0.1.139 | not performed |
| X03b | Each model row, and the picker button, says where the model runs in words: "Local Ollama" for this machine, "<Host> Ollama" for another host (hostname, or the lane's own label when only an address is known), or the provider name for a key. User decision. | yes | `model-place.test.ts` | in 0.1.139 | not performed; not seen against a real remote host |
| X03c | Pre-load asks the Ollama host the picked row came from (and only a host the app is configured to use); an unreachable machine is skipped after a short probe; the result is always shown: loaded (and where), not installed on the host, unreachable, or the host's own error, in the picker and as a notice. Picking a model now tells the user whether it is already in VRAM or will load on the first message. | yes | `ollama-load.test.ts`, `ModelPickerPopover.test.tsx` | in 0.1.139 | not performed |
| X03d | The Gemma embedding model's status is explained. | explained only; no code change | n/a | n/a | n/a |

Evidence for X03c root cause, from the installed 0.1.138 on a throwaway profile: the preload does work against the local Ollama (llama3.2:3b went from not loaded to resident in about 20 s, with a spinner throughout) but (a) the renderer ignored the result of `ollama:loadModel`, so any failure was silent, (b) the main process tried every known host in order with a 60 s timeout each, and (c) choosing a row closed the picker with no feedback, so choosing a model that was already in VRAM (qwen3:14b was) looked like nothing happened. The user's exact failing case was not reproduced; if a host was unreachable or the model missing there, 0.1.138 would have shown nothing at all, and 0.1.139 shows the reason.

X03d: EmbeddingGemma 2 is Memex Memory's bundled in-process ONNX embedder (CPU, `memex_memory/embedder.py`), by decision C16 neither Ollama-pullable nor assignable to a role, so it correctly never appears in the picker or the routing table. It is **not** used elsewhere: the semantic intent router (`semantic_router.py`) and `handlers/base.py` still embed with `nomic-embed-text` through Ollama, hardcoded and independent of `EMBED_MODEL`. So a user who sees Gemma as MemPalace-only is right; the rest of the runtime still needs the nomic model installed. **Decision (user, 2026-10-15), reversed the same day:** the user first chose to leave the split, then said they had not understood why that option was offered and want EmbeddingGemma 2 (the model tested earlier) to be the embedder. 0.1.140 acts on that for the intent router; see X03e below.

Checks run on the 0.1.139 source: `tsc --noEmit` clean; `vitest run` 93 files / 880 tests pass. Installer: `release/Memex Desktop Setup 0.1.139.exe`, 230,485,238 bytes, SHA-256 `b2432bc5955ca80f3b49b07261bd94ab6badbf8aebf7e115da4682f2a2b3e381` (not installed or launched). Known limits: the Studio library is built from the saved conversations, and the store keeps only the 50 most recent sessions, so older results fall out of it; the Library has no thumbnails.

### X03e. Intent router embeds with EmbeddingGemma 2 (user-requested, 2026-10-15; 0.1.140)

Expected: the router's embedding tier uses the same bundled EmbeddingGemma 2 as Memex Memory, so routing no longer needs an Ollama embedding model and no longer makes a network call; Memory and the router share one in-process model and one worker; if the embedder is unavailable the LLM router still decides.

Implemented (`runtime/agents/router_embedding.py`, `semantic_router.py`, `memex_memory/embedder.py`, `memex_memory/mount.py`): `GemmaEmbedder.shared()` is the one embedder per process (Memory's mount uses it too); new `embed_classification` uses the `task: classification | query: ` prefix in the short-question lane; the router calls it instead of Ollama `/api/embed`; a failed exemplar build is not retried for 60 s; the similarity floor is `ROUTER_EMBED_THRESHOLD`, default 0.80 (margin 0.04 unchanged).

Measurement (leave-one-out on the router's 50 exemplars over 10 intents, run on this machine against the real model; a small bank, so indicative, not a benchmark):

| Embedder | Winner accuracy | Fast path answers at the floor, and how often right |
| --- | --- | --- |
| nomic-embed-text via Ollama (old) | 72% | at the old 0.82 floor: 0% answered, so the tier never fired; best similarity median was 0.49 |
| Gemma, retrieval prefixes (as Memory uses) | 76% | 0.70: 26% answered, 100% right |
| Gemma, sentence-similarity prefix | 70% | 0.82: 18% answered, 100% right |
| **Gemma, classification prefix (chosen)** | **84%** | **0.80: 14% answered, 100% right; 0.75: 40% answered, 95% right** |

0.80 was chosen to keep the original conservative intent (answer only when sure; otherwise the LLM router decides). Lowering `ROUTER_EMBED_THRESHOLD` to about 0.75 would answer roughly three times as many inputs at about 95% precision on this bank.

Verified: `runtime/tests/test_router_embedding.py` plus the existing `memex_memory` suites, 73 passed / 10 skipped, including the real-model leave-one-out check (run with `MEMEX_TEST_MODEL_DIR`); the Electron build packages `router_embedding.py` into `resources/harness/agents`. Not performed: a routed request in the installed app, router latency on a cold start (the first routing call loads the model and embeds the exemplars, a one-time delay), and any change to behaviour on real prompts beyond the exemplar bank. Pre-existing and unrelated: four test modules (`test_collective_debate_request.py`, `test_coordinator_memory.py`, `test_mempalace_json_parser.py`, `test_mempalace_service.py`) fail at collection in this Python, with or without these changes.

**Still on nomic-embed-text, deliberately not changed:** (1) the optional external pgvector knowledge base query in `handlers/base.py` (only active when `AGNO_DB_URL` is set): its stored vectors were made with nomic, so switching only the query side would silently return wrong matches; it needs a re-ingest decision first. (2) The legacy MemPalace service in `runtime/mempalace`, as run on the LAN at the seeded profile address. **Correction (2026-10-15, after the user questioned it):** that it uses nomic was inferred from this repo's source (`EMBED_MODEL` defaults to nomic through Ollama), not observed. The live service at `192.168.2.107:8200` identifies as the old software (`/health` returns `{"status":"ok","service":"mempalace"}`, OpenAPI title "MemPalace", routes under `/v1/memories`), holds 16,113 memories, and embeds on the server with whatever `EMBED_MODEL` is set on that host; its API does not report the model, so which one it is is **unverified** from here. It is a different thing from Memex Memory (`memex_memory`, EmbeddingGemma 2, the service that replaces it per `runtime/README.md`), which reports its embedder identity at `/health` and is what the built-in runtime serves at `/memory`.

Build: `release/Memex Desktop Setup 0.1.140.exe`, 230,486,786 bytes, SHA-256 `98b5791c90420053a0c90fdfd9841e1776dec384362107bf94317eac18cf7930` (not installed or launched).

### X03f. Assignable routing embedder (user-requested, 2026-10-15; 0.1.141)

Expected: the system can use a different embedder if the user wants. EmbeddingGemma 2 stays the default; the user can assign any embedding model their Ollama host serves for routing, from Settings, without editing files. Memory is not assignable: a palace remembers the model that embedded it and vectors from different models cannot be compared, so it stays on EmbeddingGemma 2 until a re-embedding migration exists (said on screen).

Implemented: runtime `embedding_provider.py` (`MEMEX_EMBEDDER` = `gemma` or `ollama:<model>`; unrecognised values fall back to the default, never an error; Ollama embedder with the model's own task prefix where it has one, nomic only today); the router uses `embedding_provider.current()` and starts another embedder from the strict 0.82 floor (EmbeddingGemma 0.80; override `ROUTER_EMBED_THRESHOLD`); desktop `electron/embedder-setting.ts` (validated setting; default stored as absence in `config.json` under `harness.embedder`), `MEMEX_EMBEDDER` in the harness environment, `harness:getEmbedder`/`harness:setEmbedder` (saves and restarts the built-in runtime so it takes effect), and Settings → Embeddings (bundled default, installed Ollama models that look like embedders, or any model name; plus read-only Memory and note about thresholds).

Verified (automated): `embedder-setting.test.ts`, `config-store.test.ts`, `embedder-choice.test.tsx`, `test_router_embedding.py` (parsing and fallbacks, per-embedder threshold, Ollama request shape and prefixing, failures leave routing to the LLM, Memory pinned to Gemma); `tsc` clean, `vitest run` 95 files / 889 tests; pytest 34 passed on the embedder, scheduler and router files. Not performed: assigning a real Ollama embedder in the installed app and routing a request through it, router quality with any embedder other than EmbeddingGemma 2 (the 0.82 floor for others is the old, unmeasured default), and the restart behaviour with the built-in runtime on.

Not covered by the setting, by design: Memory (native), the optional external pgvector knowledge base query (`handlers/base.py`, nomic, vectors already stored with it), and the legacy remote MemPalace service (nomic through its own `EMBED_MODEL`). Each would need its own re-embedding decision.

Build: `release/Memex Desktop Setup 0.1.141.exe`, 230,491,470 bytes, SHA-256 `828ab36924775c090109cb2d8a3c4eb2b02e04fca5f474ec7145521df4d2c5e5` (not installed or launched; supersedes 0.1.140 for this work).

### X03g. Installed check of 0.1.141 and the host-naming fix in 0.1.142 (2026-10-16)

**Install.** With Memex closed by the user, `release/Memex Desktop Setup 0.1.141.exe` was run silently (`/S`, exit 0) over the per-user install. Verified: product version `0.1.141.0`; `resources/app.asar` SHA-256 `58A3B3A97F96A4DF9D92C38BCDC05369D01432BCFF08BFCEC7BB05DC1A71D14E`, byte-identical to the build's asar; `embedding_provider.py` and `router_embedding.py` present under `resources/harness/agents`. Behaviour noted: every install writes `.memex-setup-required` (build/installer.nsh), so the first launch after an install shows the setup wizard again by design (existing data is kept); the wizard was completed in the window for the throwaway profile (`MEMEX_USER_DATA_DIR`, not the user's normal profile; it still talks to the user's backend and hosts).

| Check (installed 0.1.141, throwaway profile) | Result |
| --- | --- |
| Studio rail | Create panel shows Threads / Library tabs, "New prototype", search and the kind's history, and a Hide threads control |
| Studio Library | lists 2 pages made in the Oct 13 Prototype thread, newest first, each with Open thread and Preview; Preview renders the page in a sandboxed frame inside the rail (the rail is narrow, so Open thread is the practical way to read a result) |
| Project card (in Code) | showed the open project's name and branch, "no upstream · 7 changed" and the last commit subject, on the user's real repository |
| Model picker labels | rows carry a visible place chip and groups; on this profile the lane is the remote Ollama host `192.168.2.103`, shown as "192.168.2.103 Ollama" in 0.1.141 because only the address was known. **Defect found:** the runtime already names that address "Turing" (`runtime.nodes()` returned Lovelace and Turing); fixed in 0.1.142 (`modelPlace` takes the runtime's host names; unit and picker tests). Not yet seen in an installed build. |
| Pre-load, failure paths (real Turing host) | a model that is not installed returns "<model> is not installed on http://192.168.2.103:11434. Pull or import it first."; an address the app does not know is refused ("not one this app is configured to use") |
| Pre-load, success (real Turing host) | `llama3.2:3b` loaded in 15.8 s, only Turing contacted; Turing's `/api/ps` listed it with **0.0 GB VRAM**, i.e. it ran on CPU or system memory, which is worth checking on that machine. Unloaded afterwards; Turing's loaded list is empty again. |
| Settings → Embeddings | section present; default "EmbeddingGemma 2 (bundled, default)"; the installed embedding model offered from Turing's lane (`nomic-embed-text:latest`) plus "Another Ollama model…"; choosing nomic and Apply saved `harness.embedder` = `{provider: ollama, model: nomic-embed-text:latest}` to config.json with the notice "Saved. It applies the next time the built-in runtime starts."; choosing the bundled one and Apply removed the key again (default stored as absence) |

**Not performed:** the Apply path with the built-in runtime running (the throwaway profile had it off, so no restart happened and the harness never received `MEMEX_EMBEDDER` here; the environment mapping is covered by `embedder-setting.test.ts`); routing a real request through a non-default embedder; creating a new Studio thread or generating anything (avoided to keep the user's synced backend untouched); the Qwen3 14B "load does nothing" report was not reproduced (0.1.141 and 0.1.138 both loaded models; the new behaviour surfaces any failure, but whether that was the user's cause is unknown).

Build: `release/Memex Desktop Setup 0.1.142.exe`, 230,493,801 bytes, SHA-256 `f480cad072a1adfe6886c43f2b35a707a8233b6220f89878fb8059c032534450` (not installed). Checks on the source: `tsc --noEmit` clean; `vitest run` 95 files / 894 tests pass.
