# Memex Desktop UI/UX Review — 0.1.206

**Review date:** 2026-11-18
**Target:** source at current HEAD, v0.1.206.
**Method:** source-level review across three parallel passes (chat surface; shell/navigation/onboarding; views/settings), with the highest-impact claims re-verified directly against the files. No packaged-app visual or keyboard replay was performed; findings are deterministic source observations, not runtime measurements.

## Prior-review status (0.1.143 → 0.1.144)

All previously flagged items are confirmed fixed and are **not** re-reported:

- Chat scroll anchoring — upward-only detach, gated auto-follow (`ConversationPane.tsx:92–161`).
- Memory delete confirmation (`MemoryView.tsx` ~318) and narrow-detail dialog semantics with focus trap/Escape/restore (~110–145).
- Studio/Routines selector semantics normalized.
- Settings category sidebar + keyword search + sticky section index (`SettingsView.tsx:56–137, 1385–1447`).

## Top ten improvements (ranked by user impact)

### 1. Failed sends destroy the draft and all attachments; prefill silently overwrites typing

`InputBar.tsx:583–589` clears the persisted draft, text, and attachments **before** the stream is established. `onError` (~:832) only appends `Error: …` to the transcript — nothing restores the composer. Attachments are never draft-persisted, so a multi-file attachment set is unrecoverable after any transport failure. The gauntlet setup block (~:660–700) awaits bridge calls with no try/catch *after* the clear. Separately, every `chat:prefill` handler (~:395–400) does `setText(detail)`, so Edit/Resubmit/Retry silently overwrite whatever the user is currently typing.

**Fix:** clear the composer only on the first successful stream event (or keep a last-sent snapshot including attachments and offer "Restore"); guard prefill when the composer is non-empty (append or confirm).

### 2. Destructive actions without confirm/undo — and one that silently re-routes the app

- **Routing profile Remove** (`SettingsView.tsx:1210–1216`, button ~:1600): one click deletes a profile *including its stored API key*; if it was active, the app silently activates `all[0]` — changing where every request and secret goes. No confirm, no undo.
- **Provider Disconnect** (`ModelProviders.tsx` ~600): deletes a stored key the UI "cannot show back," no confirm; the result message renders after the whole provider list, off-screen from the action.
- **Model picker "Unload all"** (`ModelPickerPopover.tsx:835–841`): evicts every resident model unconfirmed, potentially stalling in-flight runs.
- **Session "Archive"** (`SessionList.tsx:156–157`, `UnifiedSidebar.tsx:277–278`, `store.ts:467–481`): `window.confirm` then local delete + remote archive with no restore UI — effectively delete, styled with a trash icon.

**Fix:** confirm dialogs that name the object (warn when active), an undo-toast pattern (soft-delete + restore), and per-row inline result feedback. This is inconsistent with the confirms already used for Memory delete, Agents delete, and layout reset.

### 3. First-run experience: blank window, then a 7-step unskippable wizard with dead ends

- `App.tsx:142` returns `null` while wizard state and runtime URLs load; `index.html` pre-paints a dark background, so a slow/hung bridge shows an empty frameless window with no logo, spinner, timeout, or error path (`App.tsx:47` swallows failures).
- `SetupWizard.tsx:475` — `TOTAL = 7`, hard-gated (`App.tsx:29–31`), no "Skip / explore first." Step 0 forces a GPU-topology decision with no default and renders the literal `config.json` routing table as JSON; step 6 asks for an `X-authentik-uid`.
- The **required** harness service's failure status only renders inside the "Advanced: edit service addresses" disclosure — a first-run user with a dead harness sees green Ollama lines and no red flag. The advanced-profile path calls `next()` without writing engines, so step 2 repeatedly says "Go back to step 1 and confirm the setup" — an instruction that path never enables the user to satisfy.

**Fix:** branded splash with progress + timeout/retry; a 2-step quick start (detect → confirm one recommended setup) with "Advanced setup" and "Set up later" escapes; surface required-service failure unconditionally with a Start/Retry action; make the advanced path write a routing table or skip the assignment step.

### 4. Safety-relevant settings writes are optimistic and failures are silent

`SettingsView.tsx:1218–1221` (`handlePermMode`) sets UI state before `setPolicy` and never handles rejection — the UI can show "trusted" while the backend still enforces the old mode. `load()` (:1155–1180) has no try/catch: one rejected bridge call aborts the whole load, leaving defaults with no error shown. Same optimistic pattern in `handleActivate`, `handleAddRoot`, autoStart. Workspace Roots can be added but **never removed** (~:1712–1740), and the empty state ("No roots set — all paths are treated as inside workspace") states an auto-allow-everything condition as a neutral fact.

**Fix:** await writes, roll back and surface failures; wrap load in an error state; per-root Remove; reword the empty state as a warning.

### 5. "Awaiting approval" is a dead end in the transcript

`ToolTerminal.tsx:311` renders an `awaiting approval` chip, but no chat component offers Approve/Deny. The decision lives only in a native bridge dialog (`sse-stream.ts:340–366`); without the bridge (browser/dev mode, older preload) the run stalls at "awaiting approval" indefinitely with zero recourse or explanation.

**Fix:** inline Approve/Deny buttons on approval-status terminals posting to the same approval endpoint, or an explicit "approval requires the desktop app — stop the run" notice.

### 6. No global search; the command palette is invisible and navigation-only

Ctrl+K exists only as a key handler (`App.tsx:124–133`); no "⌘K" hint is rendered anywhere in the shell. The palette offers 12 fixed navigation commands (`CommandPalette.tsx:31–44`) — no sessions, settings sections, memories, or actions. Conversation search is buried in the sidebar's Recents section, per-experience. For a product named after a memory/retrieval device, there is no shell-level retrieval entry point. Related: the routed `eval`/Arena view (`AppShell.tsx:79`) has **no** sidebar entry and **no** palette command — unreachable from shell navigation.

**Fix:** a visible "Search… Ctrl+K" control in the StatusBar; index sessions + settings sections + actions in the palette; add an Arena entry.

### 7. Unsaved editor drafts are lost on reload paths that bypass the dirty guard

FileEditor drafts live only in the in-session `editorBufferStore`; DevView's `confirmNavigation` guards only pane/project/file switches. Settings' "Set up Local LLMs…" calls `window.location.reload()` with no dirty check (`SettingsView.tsx:1660–1666`), and there is no `beforeunload` guard anywhere — a reload or quit destroys unsaved edits.

**Fix:** persist dirty buffers to disk, or add a global beforeunload/reload guard that consults the buffer store.

### 8. Touch/keyboard users can't reach hover-gated actions; narrow windows lose all navigation

- Project-row actions are `opacity-0 group-hover:opacity-100` with **no** `focus-within` fallback (`UnifiedSidebar.tsx:402`); message actions in `MessageBubble.tsx:430` are hover/focus gated — unreachable on touch.
- Below 768px the sidebar renders `null` unless the transient overlay is open — no bottom bar or persistent nav; even the Chat/Code switch lives inside the hidden sidebar. The hamburger tooltip reads the wide-layout preference (`StatusBar.tsx:66`), wrong in overlay mode.
- "Edit" and "Resubmit" (`MessageBubble.tsx:434, 437`) dispatch the identical prefill — two labels, one behavior; neither edits in place nor submits.

**Fix:** always-visible actions at coarse-pointer widths and `focus-within` visibility everywhere; persistent narrow-mode nav (bottom bar or icon rail); collapse Edit/Resubmit into one honest "Reuse message" action (or make Edit actually branch the turn).

### 9. Status, errors, and the model picker speak developer, not user

- StatusBar's health pill (`StatusBar.tsx:82–88`) is a non-clickable span reading "Connected · limited" with service identifiers (`agentRuntime`, `mempalace`) in a hover-only tooltip — no explanation of what's degraded, no remediation.
- Chat errors print raw transport strings (`Error: Failed to fetch`, `MessageBubble.tsx:462`) and a 40-word hedge about disconnection; stopped runs get no "Continue" (Retry excluded when `stopped`, :470).
- The model picker leaks config internals into the primary send path ("routing.default still names …", "No engine lane reports X", "this picker writes routing.default" — `ModelPickerPopover.tsx:686–719, 982–985`) stacked with VRAM banners, gateway chips, and capability verdicts in a 320px popover.
- "Decomp", "MemPalace", "Pioneers", "Loadout", "GPU lanes" appear with no inline explanation at first exposure.
- Run Inspector shows "Loading…" forever for runs outside `getRecent(200)` or on fetch failure (`RunInspectorPanel.tsx` ~83–150) — no not-found/error/retry state.

**Fix:** clickable health pill opening a plain-language popover with per-service Fix/Retry; map transport errors to plain messages with a primary action; "Continue this response" on stopped turns; collapse routing detail behind a Details disclosure; one-sentence explainers for product terms; distinguish loading/not-found/failed in the inspector.

### 10. Systemic accessibility gaps: dialogs, menus, and form controls

- `SandboxGate` (`SandboxSetup.tsx:126`) and the local Run dialog (`MessageBubble.tsx:88–91`) declare `aria-modal` but have no focus trap/entry/return; `ExportPanel.tsx:66–70` has no dialog role or Escape; the palette doesn't trap Tab.
- InputBar's mode/plus/steer menus are plain button stacks — no `role="menu"`, arrow-key traversal, or `aria-expanded` on triggers; the slash listbox lacks combobox wiring (`aria-controls`/`aria-activedescendant`) so screen readers never hear the highlighted command; Run Inspector tabs lack tablist semantics.
- Settings `Toggle` has `role="switch"` but no accessible name (~:193–207); ProfileEditor inputs (including the API-key field) are placeholder-only; DevView's side-tab close "×" is a `div onClick` nested in a button — not keyboard-reachable.
- The Settings jump index (`SettingsSectionNavigation.tsx:7–13`) is hand-maintained separately from the rendered categories and contains dead anchors (admin/identity-gated sections).

**Fix:** one shared modal primitive (trap + Escape + focus restore), a shared menu/combobox/tab pattern with roving focus, label association on all form controls, and derive the settings index from rendered section metadata.

## Strengths worth preserving

- Scroll anchoring, stop/cancel (Esc-to-stop, steer vs interrupt), partial-output preservation, IME-safe Enter.
- Per-workspace draft persistence with debounced writes and unmount flush.
- Long-run feedback: elapsed badges, "Still waiting… Ns" quiet notices, honest unreported-completion copy.
- Settings IA overhaul: categories, keyword search with match counts, sticky index, deep-linking status pills.
- FileEditor conflict handling: dirty dot, Ctrl+S, external-change polling with explicit reload/overwrite confirms.
- Command palette a11y basics (autofocus, focus restore, `aria-activedescendant`, Home/End/arrows).
- Honest, evidence-backed wizard verdicts; theming groundwork (rem scale, density presets, reduced-motion).

## Suggested execution order

1. **#1 + #2** (data loss / trust): send-failure snapshot & prefill guard; confirm/undo on profile Remove, Disconnect, Unload all, Archive.
2. **#4 + #7** (safety & work loss): await/rollback settings writes; dirty-buffer persistence or reload guard.
3. **#5 + #9** (dead ends & clarity): inline approval, health popover, plain-language errors, inspector states.
4. **#3 + #6** (first run & retrieval): splash + quick-start wizard; visible global search.
5. **#8 + #10** (reach & a11y): coarse-pointer/focus visibility, narrow nav, shared modal/menu primitives.

## Evidence boundary

Static source review only; no files were changed and no tests were run for this report. Runtime severity of #3 (blank-window duration), #5 (how often the native approval dialog is unavailable), and #4 (whether the main process adds its own guards) is unmeasured. PioneersView, FileTree, and Loadout narrow-window layout were not fully reviewed.