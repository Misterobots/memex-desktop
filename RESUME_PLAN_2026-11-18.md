# Resume plan — 2026-11-18 (after the GPU reboot)

One session can pick this up end to end. Work top to bottom; each item says where to look and what "done" means.

## Where things stand

- Latest installer: `release/Memex Desktop Setup 0.1.208.exe`. Every `npm run build` / `npm run package` now bumps the patch version (`scripts/bump-version.mjs`; `MEMEX_NO_BUMP=1` rebuilds the same version).
- **Nothing is committed.** The working tree holds all of this session's work, including several new untracked files: `electron/ollama-host-policy.ts`, `electron/local-addresses.ts`, `runtime/agents/ollama_policy.py`, `src/lib/session-db.ts`, `src/components/chat/RunStatusBar.tsx`, `src/components/chat/CopyButton.tsx` and their tests. `runtime/MagicMock/` and `runtime/agents/context_sessions/*` are test and runtime debris; don't commit them.
- Known failing tests that were already failing before this work: `ExternalMcpServers.test.tsx`, `mobile-bridge.test.ts`, the Gemma coordinator, `test_frameworks` (`Client` attribute), `mars_loop`, `session_sandbox`.
- Standing rules: don't launch Memex from Claude (MSIX keys break); no screen control unless asked; commit only when asked; **never route Memex Ollama to Turing (.103)**. This PC is Lovelace, 192.168.2.101.

## Step 0 — after the reboot (you)

1. Run `nvidia-smi`: both RTX 5060 Ti cards should be listed (bus 01:00.0 and 05:00.0).
2. Install 0.1.208, open Memex, and in **Settings → GPU lanes** start both lanes. Both containers were missing; their model volumes `memex-ollama-models-0236956d…` and `…-b23f2137…` survived.
3. Check that routing is local. `config.json` was edited on 18 November (backup `config.json.bak-before-repoint-20261118`): coordinator, analyst and default use the GPU0 lane `ollama-gpu-0236956d…` with `gemma4:26b`. Run one Collective prompt; the coordinator should answer in seconds, not minutes.
4. Check that persistence works: send a Code prompt, let it finish, quit Memex fully, reopen it. The reply must still be there. On first launch, older empty replies should refill from the runtime backup.

## Step 1 — GPU1 root cause (diagnose; don't change hardware settings without asking)

What was found on 17–18 November:
- GPU1 (bus 05:00.0, Gigabyte SUBSYS 1458) sits behind the **B650 chipset** and its link was **PCIe Gen4 ×1**. GPU0 (bus 01:00.0) runs CPU-direct at Gen4 ×8, which is normal for a 5060 Ti.
- There were 17 `nvlddmkm` Event 153 errors since the 7 November boot. Most were bursts on 10 November; the last was 03:48 on 15 November. There were also 0x141 TDR LiveKernelEvents (Blackwell). The driver is 617.42.
- PCIe ASPM is already off, and WHEA logged nothing. Windows never logged the moment GPU1 was lost.

To do:
- With admin rights, read `C:\Windows\LiveKernelReports\*` for any WATCHDOG / NVIDIA dumps around the drop.
- In the BIOS (with the user): what is the second x16 slot wired for (x4 or x1)? Does it share lanes with an M.2? Is the card on a riser? Check whether it comes back at ×1 or ×4.
- Weigh a driver change away from 617.42 against the repeated Blackwell TDRs.
- **Done when:** the link width is known and explained, there's a recommendation (slot setting, reseat, or driver), and it's recorded in memory.

## Step 2 — run fixes found in the review of the finished UI/UX run (session `w7ywp`)

| # | Problem | Where | Done when |
|---|---|---|---|
| 2.1 | The answer check fails on **every** Code run: qwen4-max answers "progress" when it checks a final answer, so every answer starts with "[Unverified: …]" | `runtime/agents/dev_harness/process_verifier.py:111` raises `ValueError("Final answer requires an acceptance or correction judgment")` | On a final answer, "progress" with cited evidence is treated as accept and without evidence as correct; the prompt asks for accept/correct only; a test covers it; the next real run has no Unverified banner |
| 2.2 | All three sub-agents were named "Shannon" | `runtime/agents/coordination/pioneers.py:95-120` always takes `pool[0]` for the role | Each concurrent Task of the same role gets a different persona from the pool; tested |
| 2.3 | Three Task calls ran **one after another** (13 minutes) although the model asked for them together, and the answer then claimed they ran "in parallel" | The DevHarness tool execution loop in `runtime/agents/dev_harness/loop.py` (around the `call.name == "Task"` handling, line ~600) | Task calls issued in one turn run concurrently (bounded, e.g. 3), with results returned in call order; tested with timing |
| 2.4 | The plan sat at 0/4 for 14 minutes because the model only updates TodoWrite at the start and end | `loop.py` plan continuation and Task lifecycle | When a Task tied to a plan item starts or finishes, that item moves to in-progress or done (or the nudge asks for a TodoWrite); the status bar shows the progress |
| 2.5 | An agent's "Finished:" line repeats its first progress line, not its result (and once included "[Unverified…]") | `runtime/agents/main.py:2128` (`Finished: {_brief(summary)}`) | The summary is the first meaningful line of the agent's report, with the Unverified prefix stripped |
| 2.6 | A stray red error, `Error: Error: ${`, was appended after the run completed | Added by `src/components/layout/InputBar.tsx:832` from an error whose message is literally `Error: ${`. Its source isn't found yet: not in the runtime or `harness.log`. Trace the renderer stream (`src/lib/sse-stream.ts:372`, `onError` paths) | The source is found and fixed; a completed run never shows an error |
| 2.7 | The header said "Runtime unavailable" while a run was working | The health status in `App.tsx` / `StatusBar` | Health matches reality during a run |

## Step 3 — composer redesign (approved in concept; see the mockup in the 18 November conversation)

Code: `src/components/layout/InputBar.tsx` (1,256 lines), `ModelPickerPopover`, `ContextMeter`, `RunControls` (in `VerbosityControl.tsx`).

1. The input is the focus: 15px text that grows to about 8 lines, with one toolbar row underneath of matching 28px controls.
2. The model chip shows **where** the model runs: "gemma4:26b · GPU0, this PC" / "qwen4-max · API". It's resolved through the same routing as sending, and a remote host is flagged.
3. The context meter is a labelled chip ("24%"); the bare "–" is gone.
4. "Run controls" becomes a sliders icon button, marked when it isn't at its defaults.
5. Attachments are chips above the text, each with its size and a remove button; notices go inline.
6. **While a run is working, the status strip docks to the top of the composer**: what's happening now (or which agent is doing what), plan n/m with the current item (opens upward to the full list), agent count, elapsed time, and quiet time (amber after 90 s). This **replaces** the in-reply `RunStatusBar` from 0.1.207 (move it; don't duplicate it).
7. The mid-run action becomes a segmented control: **Steer | Queue next | Interrupt**. Enter sends with the selected action, the send button becomes a red Stop, and Esc stops the run. "Queue next" needs runtime/renderer support: hold the message and send it when the run ends. Build it in the renderer (a queued draft sent when the run ends) unless the runtime already has a queue.
8. A keyboard hint line ("Enter to send · Shift+Enter for a new line · / for commands") shows only while the box is empty and focused.

Keep: modes, slash commands, the Gauntlet quality bar, vision settings, drafts, history, prefill.
**Done when:** the existing `InputBar` tests pass, new tests cover the steer/queue/interrupt segment and the docked status strip, and the user has reviewed screenshots from an installed build.

## Step 4 — finish and ship

- Run `npx tsc --noEmit -p .`, `npx vitest run`, and `python -m pytest` on the touched runtime tests.
- Run `npm run package`, which bumps the version automatically.
- Run `graphify update .` (project rule).
- Ask the user before committing. Suggested split: (a) Turing guard + routing, (b) persistence (IndexedDB), (c) stream + status + copy, (d) run fixes, (e) composer.

## Parked (not in this session unless asked)

- Decision-model judge (Nimble / Tev1) in shadow mode: needs Ollama ≥ the version that serves `/v1/systemone` on this PC's lanes, `harness.judge` in `config.json`, then `runtime/tools/judge_bench.py compare`.
- Memex's own 10 UI/UX findings (`UI_UX_REVIEW_0.1.206.md`): not yet checked against the code.
