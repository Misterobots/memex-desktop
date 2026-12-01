# Memex Desktop UI/UX Review — 0.1.143

**Review date:** 2026-10-16  
**Target:** packaged Windows build `0.1.143` (`release/win-unpacked/Memex Desktop.exe`), source at HEAD `3693d43` plus uncommitted Decomp work.  
**Result:** source-level review across the app, with native visual evidence for the Decomp Settings panel only. Full cross-screen visual acceptance is pending.

## Scope and evidence

I reviewed the app shell and navigation, Chat welcome/conversation behavior, Studio, Routines, Memory, and Settings. Source paths are linked inline. I also used the existing native 0.1.143 screenshot of Settings at 125% text scale: [Decomp Settings screenshot](release/decomp-review-0.1.143/settings-125.png). In that capture the model summary, save action, provider rows and explanatory copy fit without overlap.

I could not obtain a targetable window for the unpacked 0.1.143 build during this broader pass, including from a fresh isolated profile. The visible installed app is version 0.1.141, so I did not use it as a visual proxy for 0.1.143. The earlier 0.1.143 native review covered Settings/Decomp, not Chat, Studio, Routines, Memory, or narrow-window layouts. Accordingly, the findings below are source-backed UX/accessibility findings, not claims from replayed visual interactions. No tests were run for this report.

## Findings

### P2 — New messages can pull readers away from earlier conversation context

[ConversationPane.tsx](src/components/chat/ConversationPane.tsx:88) resets the scroll position to the bottom whenever the message count changes, even when the reader has scrolled up and `pinnedRef` is false. When an assistant message is appended, this can move the user away from the passage they were reading. Preserve the reader's scroll position for incoming messages when unpinned; continue following only when they were already at the latest message or deliberately send a new message.

**Evidence:** lines 88–96 reset `pinnedRef` and scroll to `scrollHeight` for every new message. This is a deterministic source observation; a live conversation replay is pending.

### P2 — Memory detail is not exposed as a dialog on narrow screens

[MemoryView.tsx](src/components/views/MemoryView.tsx:248) renders the selected memory as a fixed full-screen layer below `md`, but the layer has no dialog semantics, accessible name, or focus management. Its icon-only close button has no accessible label. Keyboard and screen-reader users may not know that detail opened or how to dismiss it.

Add `role="dialog"`, `aria-modal="true"`, a labelled heading, focus entry/return, Escape handling, and an accessible close name; verify at narrow widths. The mobile behavior was not visually exercised in this review.

### P2 — Memory deletion happens immediately, with no undo affordance

[MemoryView.tsx](src/components/views/MemoryView.tsx:264) sends DELETE as soon as the user activates Delete. The detail pane offers no confirmation or undo window. Since this removes stored memory, an accidental click can permanently discard it. Add an undo affordance or an explicit confirmation that identifies the memory being removed.

**Evidence:** the button directly calls `deleteMemory(selected.id)`, and success removes the item from local results.

### P2 — Routines and Studio use tab semantics inconsistently

[StudioView.tsx](src/components/views/StudioView.tsx:269) correctly marks its panel choices as tabs, but [GoalsView.tsx](src/components/views/GoalsView.tsx:17) labels Threads/Schedules as a tab bar visually while rendering plain buttons with no group/tab role or selected state. The Studio threads/library control does use tab roles. Assistive technology therefore receives different semantics for similar navigation patterns.

Use a consistent pattern: either proper tabs with selected state and associated panels, or a labelled button group with `aria-pressed` on the selected choice. Check keyboard navigation along with the visual selected styling.

### P3 — Settings requires scrolling through many unrelated sections to reach Decomp

[SettingsView.tsx](src/components/views/SettingsView.tsx:518) is one long scrolling column. Decomp is placed near the end, after the Skill Registry, MCP Bridge and administrator section ([SettingsView.tsx](src/components/views/SettingsView.tsx:793)). The captured 125% screenshot confirms its local controls fit, but discovering the section requires navigating a long settings page.

Add section anchors or a compact in-page index/search, especially as integrations continue to accumulate. The full Settings page was not re-captured end-to-end in this pass.

## Areas that look intentional in source

- The unified sidebar switches to a dismissible overlay below its narrow-layout breakpoint rather than permanently consuming workspace width ([UnifiedSidebar.tsx](src/components/layout/UnifiedSidebar.tsx:52)). The breakpoint and overlay behavior still need visual checks at several actual window widths.
- Chat's welcome screen exposes common starting actions and filters them using account feature flags ([ConversationPane.tsx](src/components/chat/ConversationPane.tsx:7)).
- Studio can hide its threads/library rail and uses minimum-size flex constraints around its content region ([StudioView.tsx](src/components/views/StudioView.tsx:182)). Narrow and high-text-scale behavior was not verified.
- The Decomp Settings card showed a useful distinction between saved local-model configuration and starting a Decomp agent, with provider status and recovery controls. Evidence is limited to the linked screenshot.

## Not evaluated

- Native visual appearance and interaction in Chat, Studio, Routines, Memory, Code/Dev, Agents, Review, and the sidebar at standard and narrow widths.
- Accessibility tree and keyboard-only traversal in the packaged build.
- Loading, empty, error, and long-content visual states across those screens.
- Full Settings navigation and all sections at 100% and 125% text scale.
- Installed-app acceptance for 0.1.143; the installed executable currently reports 0.1.141.

## Suggested correction order

1. Keep Chat's scroll anchored when the user has scrolled away from the latest message.
2. Add dialog semantics and a safe delete/undo interaction to Memory detail.
3. Normalize tab/button semantics for Studio and Routines.
4. Add Settings section navigation, then complete native visual checks across screen sizes.

## Evidence boundary

No UI code was changed during this review. No tests were run. The app's 0.1.143 installer and unpacked executable remain those recorded in the X01g checkpoint in [MEMEX_CODE_QOL_PLAN.md](MEMEX_CODE_QOL_PLAN.md). This report does not qualify the package for full UI acceptance because cross-screen native inspection could not be completed.

## Follow-up: corrections delivered in 0.1.144

All five review recommendations have implementation changes: Chat preserves the scroll anchor during an incoming answer when the reader is away from the tail; narrow Memory detail is a labelled modal with focus handling/Escape and Delete confirmation; Studio and Routines selectors share labelled button-group/`aria-pressed` semantics; Settings has a sticky section index with a direct Decomp anchor. Memory search failures are also announced accessibly.

Focused verification passed: 11 test files / 124 tests, including the five new component-level tests and existing Decomp integration checks. Packaging/typecheck passed for 0.1.144. The new changes have not received native visual/keyboard acceptance because the isolated packaged app did not expose a targetable window; the installed app is 0.1.141. The artifact is built but not installed. See `MEMEX_CODE_QOL_PLAN.md` for artifact hashes.
