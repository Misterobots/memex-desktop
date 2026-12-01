# MEMEX_LOADOUT_PLAN.md — Loadout (build-sheet import + apply)

Original objective: give Memex Desktop the "builder" experience the unfurl Agent
Builder has — import an `agent-build-sheet/1` export and apply it to Memex, staged
per section, with the Code-shell tab as the surface. Decisions 2026-10-02: Code
shell only; staged per-section apply; implementer cannot run git here — owner commits.

Contracts this rides on (all verified 2026-10-01/02, do not re-derive):
- `routing.get/set/validate` (`ipc-handlers.ts:628-636`); `set` refuses-with-issues,
  never half-writes. Loadout is the FIRST renderer caller of `set` → validate before set.
- Gateway ids may never enter routing (`ModelPickerPopover.tsx:157,559`); sheet
  repo-id ↔ engine-tag mapping is exact-match only, else a user choice or checklist.
- Slot names open-ended (`routing-config.ts` header) → `unfurl.beltN` slots legal.
- Skill writes: `fs.mkdir` + `fs.writeFile`, firewall prompt outside roots
  (`workspace-firewall.ts:167+`) is the per-file confirmation.

Status vocabulary: OPEN → IMPLEMENTED (code+typecheck+tests) → VERIFIED (all checks
on this table) → INSTALLED (owner saw it in the running app). A commit is not evidence.

| ID | Item | Expected behavior / acceptance | Status | Evidence / what's left |
|----|------|--------------------------------|--------|------------------------|
| L0a | `src/lib/buildsheet.ts` parser | fenced-JSON extraction; rejects missing fence, bad JSON, wrong `format`, `items[i].repo` absent — with path-named errors | VERIFIED 2026-10-02 | vitest: 5/5 on captured fixture + synthetic negatives; typecheck clean |
| L0b | planner `planApply()` | weapon→`default`, belt MODEL→`unfurl.beltN`; exact repo↔tag match or override, else `unmatched`; SKILL→SKILL.md plan; TOOL/PLUGIN→checklist; `next` always passes REAL `validateRouting`; unmatched produces NO routing change | VERIFIED 2026-10-02 | 8/8 incl. real-validator refuse path + real parseSkillFrontmatter round-trip; 13/13 file total |
| L1 | `LoadoutView.tsx` + wiring | Code tab appears (desktop-only); import paste/file; three sections each with before→after table + own Apply; routing validate-before-set with path-addressed issues; skill write "Permission denied" surfaced, never silent | VERIFIED 2026-10-02 | 4/4 view tests (order asserted, refusal never sets, denied surfaced); full suite 521/521, typecheck clean |
| L2 | tab sites | all 5 wired: AppTab union, TabBar (TABS/CODE_TABS/DESKTOP_ONLY), AppShell mount, CommandPalette; (store typed already; sidebar entry deliberately skipped — Loadout is not per-project nav) | VERIFIED 2026-10-02 | existing TabBar/store/palette tests green with "loadout" present |
| L3 | gateway choice UX | unmatched MODEL shows engine-model picker → override → re-plan; no silent mapping anywhere | VERIFIED 2026-10-02 | override test routes only after selectOptions; unmatched stays in MANUAL STEPS |
| L4 | installed acceptance | owner: export from fork → import here → apply Routing → picker says `routed from routing.default`; apply Skills → file in Skills tab list | OPEN | owner's eyes; only then mark done |

Known gaps stated plainly: persona/Personality and Defense items are checklist-only
(harness has no landing surface — unfurl's own D8 note); runtime-side
(skill_registry.py) is a different layer than the SKILL.md scan and is NOT touched;
`unmatched` MODEL defaulting to "gateway checklist" is an instruction, not a write.

## Pivot (2026-10-02) — the deliverable is the VISUAL BUILDER

Owner re-scoped, verbatim: "the feature was never just about being able to export a profile as text/markdown. The point was to replicate the original builder experience (visual build UI) inside the Memex Desktop client, in Memex's feel… re-skinned in the Memex/Pioneer theme, not the viking/norse styling." Decisions: catalog = **the same curated 267-repo dataset** bundled as an asset (option A); the Loadout tab is **repurposed in place**. Import/export bridges are frozen; L4 (sheet-import acceptance) is **SUPERSEDED**, its apply semantics absorbed into B4.

| ID | Item | Acceptance | Status |
|----|------|-----------|--------|
| B0 | Catalog asset + loader: `src/lib/catalog/unfurl-catalog.json` (extracted by `Agent_Builder/fork/export_catalog.mjs`, provenance=fork commit, 267 items/12 slots/6 rarities/5+5 axes), `src/lib/catalog.ts` path-named validator, `catalog.test.ts` | tests assert the extraction honestly + refusals carry paths | **VERIFIED 2026-10-02** — 9/9 tests, typecheck clean |
| B1 | Slot grid: slot frames bound to the catalog plane, equip/unequip state in the view, pick/lift affordances (no viking art — monogram tiles + rarity ring colors) | component tests: equip transitions pure + asserted | **VERIFIED 2026-10-02** — 9 purity tests (`src/lib/loadout.ts`) + 4 grid tests (view rewritten in place, import screen gone); suite 539/539, typecheck clean. Visual sighting rides the next packaged build (B5) |
| B2 | Catalog browser: slot-filtered item list, rarity coloring, tooltips (desc/use_when/repo link), stash | tooltip/stash render tests | **VERIFIED 2026-10-02** — 25/25 both files, full suite **551/551**, typecheck clean (owner runs). Journey noted: first run 21/22 — the failure exposed a REAL data-model trap (catalog ids repeat across planes: `deepseek-ai/DeepSeek-V3` is weapon[0] AND belt[0]); stash reworked to plane-qualified keys (`stashKey`/`stashItem`), belt-held-duplicate regression pinned in both layers (loadout.test.ts 15, LoadoutView.test.tsx 10); one follow-up run fixed a missing `stashKey` import in the view test. The same duplicate was later caught a THIRD time (B3's additivity test expected compatibility once; it is fed twice — reach + own `sec.compatibility`, upstream-faithful) — the plane-duplication trap keeps earning its keep |
| B3 | Stat panel: build's core/secondary scores from item stats (upstream axes incl. **cost**), live pulse on equip change; best-per-slot suggestion | score math matches fixture computations | **VERIFIED 2026-10-02** — `src/lib/buildstats.ts` ports upstream computeStatsFor/maxPools/profileWeights/bisScore/bestSet/beltRecommendations verbatim (model dumped from index.html; BASE + intellect→reasoning aliasing are upstream CODE, pinned by literal fixtures). View: BUILD STATS card (10 rows, pool-% bars, ▲/▼ last-change pulse) + "best" badges on BIS tiles per focused plane. Tests: buildstats.test.ts 10 + 3 view tests. First run 37/38 — the failure was the TEST's expectation (compatibility is fed TWICE per item — reach + its own `sec.compatibility` — upstream-faithful); rewritten to accumulated deep-equality. Owner runs: **38/38** files, suite **564/564**, typecheck clean |
| B4 | Equip → APPLY (absorbs L-series semantics): MODEL→`routing.<role row>` engine-bound only, gateway→selection guidance, SKILL→SKILL.md writes; validate-before-set unchanged | override discipline tests extend to grid-driven plan | **VERIFIED 2026-10-02** — `src/lib/loadoutapply.ts` adapts the grid to the FROZEN `planApply` (apply semantics unchanged, still pinned by buildsheet.test.ts; no re-implementation). `categoryOf` = home-plane rule, v76-proven safe (probe: all 34 cross-plane ids are weapon∩belt models, no cat disagreement; disagreeing/belt-only → honest `ITEM`). `LoadoutApply.tsx`: staged sections — Routing (validate BEFORE set; refusal shows file paths, `set` never called), unmatched MODEL routes only via explicit per-slot engine+model override, Skills (mkdir+writeFile `~/.agents/skills/<slug>/SKILL.md`; firewall denial surfaced per file), Manual steps (TOOL/PLUGIN checklist). Tests: loadoutapply.test.ts 9 (incl. REAL validateRouting on grid-driven next) + LoadoutApply.test.tsx (bridge stubbed). Owner runs 2026-10-02: **55/55** across the 5 loadout files (15+10+9+13+8), suite **581/581** (56 files) — every discipline green, incl. the roster-tie guard. Three assertion-expression fixes en route: `await findByTestId(x).textContent` read `.textContent` off the Promise (twice, same pattern); then `npm run package`'s tsc caught the zero-param `vi.fn` fallback typing in stubBridge (`validate?: () => …` gave calls the tuple `[]`, so `calls[0][0]` was a tuple-index violation at type level while runtime stayed green) — fixed by declaring `(next: unknown)` / typed fallbacks. first 0.1.121 attempt died at exactly that tsc BEFORE electron-builder ran — no artifact consumed, version legitimately reused (0.1.120 interim exe untouched). Re-run 2026-10-02: LoadoutApply file **8/8**, `tsc` exit 0, vite + electron-builder completed — 0.1.121 exe identity in the release section below |
| B5 | Pioneer theme pass: teal/accent2 tokens, mono UI type, replaced keyframes (no Cinzel/ember/fog), rarity as signal-class colors, roster ties slots to the 7 Pioneer roles | visual sighting by owner; no Norse vocabulary in UI strings | IMPLEMENTED 2026-10-02 — the theme was enforced by construction (tokens from B1; signal-class rarity in B1; mono type on monograms/values/stat readouts; no upstream keyframe copied — the upstream pulse is ported as the ▲/▼ direction marker + 300ms bar-width transition, and tiles got `transition-colors`). Norse sweep: zero hits in the Loadout component strings; catalog DATA keeps upstream flavor verbatim (`meta.subtitle`, OpenViking product names) and is not rendered as chrome (`meta.*` never printed). Roster tie: APPLY card states the seven Pioneer roles keep their own routing rows while this card writes `default` (“Everything else”) + belt slots — guard test asserts truthful wording. Owner runs 2026-10-02: guard green inside **55/55** + suite **581/581**; 0.1.121 built with clean tsc (identity below). Sighting attempt found an ENTRY-POINT DEFECT (not theme): L2 wiring targeted `TabBar`, which AppShell does not mount — no visible way in; view reachable via Ctrl+K palette. Fixed: "More → Loadout" in `CodeUtilityMenu` + `CodeUtilityMenu.test.tsx` (2 tests), version → 0.1.122. Owner run 2026-10-02 14:47: suite **583/583 across 57 files** under the `memex-desktop@0.1.122` header (roster-tie 8/8 file + the 2 guard tests present), package chain tsc 0 → **0.1.122.exe BUILT** (identity below; new renderer hash `index-0_Owkv6A.js` differs from 0.1.121's, consistent with the fix shipping). Acceptance remaining: owner installs 0.1.122 → More → Loadout visible + APPLY card sighted against the live bridge. Sighting round 2 (owner screenshot): the entry SHIPS and Loadout appears in More — but the menu rendered clipped off the window's left edge: `absolute right-0` from a button at x≈140 extends the 256px panel to negative x, and the sidebar's `overflow-x-hidden` (UnifiedSidebar.tsx:155) clips it. Fixed: panel is now `fixed` + viewport-clamped (escapes the clip box; stays a DOM child so the outside-click guard holds); guard tests 2/2 green; version → 0.1.123 (rebuild owed). Full UI/UX review delivered alongside; the review's top open item (equip/stash lost on tab switch — AppShell:76 unmounts, state is component-local) is C1's deck-persistence fix by design |

**VISUAL PASS (B5 extension, 2026-10-03 — owner: "functionally it works… visually it needs a lot of work, its a simple menu; goal is as visual as the original, with Memex Pioneers/Personas"):** LoadoutView recomposed from a card stack into a **character sheet** — persona-crest header band (initial medallion + name + purpose + equipped count), lg two-column grid (gear + belt left; radar + stats right), and the **"stat theater" ported as BUILD RADAR**: an SVG pentagon of the five core axes against the 100% pool ring, cost inverted by inheritance (radarGeometry consumes statRows). Slot rows gained **vector glyphs keyed by the catalog's own `slot.icon` vocabulary** (blade/amulet/crown/book/shield/ring/gauntlet/hex/boot/link/belt — `SlotIcon`, same 15px line style as the app's sidebar icons), lit accent-colored when their slot is equipped; empty slots now read as gear sockets, not table rows. Pure math + views all tested: buildstats +2 radarGeometry tests (COST full when nothing spent; REASONING stretches toward the ring on equip), LoadoutView +1 crest/glyphs/radar test. Suite after pass: **60/60 across the six builder files** (tsc exit 0) — ships with the owed 0.1.123 rebuild. Deliberately NOT done (no invented art): a drawn Pioneer figure reacting to gear; if wanted, it is a design decision, not a code task.

**PIONEER ART ASSETS (2026-10-03, owner: "we should have Pioneer art assets")** — `src/components/swarm/pioneerArt.tsx`: seven roster seats as Memex line-emblems in the app's 15px stroke style (coordinator hub / coder chevrons / architect compass / researcher flask / analyst balance / verifier shield-check / devops gear), each an accessible `<PioneerEmblem seat>` with an aria/title. Grounded against the originator, verified this session: seat keys = `role_model_resolver._ROLE_ENV_MAP`; labels follow the desktop ROUTING_ROWS; hover personas = `WORKER_PIONEERS` pools[0] (Knuth/Babbage/Shannon/Codd/Hoare/Cerf) — **coordinator has no pool, so its title stays the bare seat name; inventing one would be a lie in a tooltip.** `pioneerArt.test.tsx` pins the whole mapping so runtime drift fails a test, not the UI. Wired into LoadoutView as **THE CREW** card (seven emblem tiles, right column under the radar) with the truthful caption "writes the Everything-else row, never theirs". Suite after: **64/64 across seven builder/crew files** (tsc 0). Still owed: the 0.1.123 rebuild (menu-clip + visual pass + crew art all ship in it), the install sighting, and the B0–B5 commit block.

Experience inventory of the original (source of the list above): `Agent_Builder/.qwen/tmp/scan_experience.py` — slot frames, lift/pick animations, stat theater, BIS modal, stash, tooltips×32, share, changelog, DIY tips, blips, 27 keyframes, Cinzel+parchment/bronze palette (the parts to reskin, not copy).

**VISUAL PASS 2 (2026-10-04 — owner: "the menu functionality is good. It needs A LOT of polish and UI/UX review. We, in general, want to limit the amount of scrolling… Let's punch the look and feel up"):** the select-rows culprit is gone. `LoadoutView.tsx` rebuilt: the 14 slot `<select>` lines became a **grid of clickable slot CELLS** — monogram medallion ringed in the item's rarity with a soft `box-shadow` glow (hexes mirror the pinned `RARITY_CLASS` signal colors; `loadout.ts` untouched), slot glyph, equipped name, ★ best-in-slot, × to lift, keyboard-accessible (`slot-<key>`/`unequip-<key>` testids); clicking a cell points the **ARMORY** at its plane. Browse + stash merged into that one panel: plane chips + a **BACKPACK n** chip, tile area scrolls INTERNALLY (`max-h-[30vh]`), details dock pinned under it — the page no longer stacks list cards. Radar + stat bars merged into **THE BUILD** card (gradient-filled, drop-shadowed polygon); THE CREW is a one-row strip; sheet widened to `max-w-6xl`. Scroll budget: crest + sheet + armory in the first viewport, DEPLOY one measured reach below. Behavior change to note: direct belt-frame selection went with the selects — picks fill the first free frame (matches the original); plane-targeted take-out via backpack unchanged. Tests re-pointed, coverage kept: LoadoutView.test.tsx 14 (select-driven cases → pick/unequip/cell-focus/backpack paths); builder files **55/55**; full suite **590/590 across 58 files** under `memex-desktop@0.1.124`; tsc 0. Renderer module count unchanged at 412 (rewrite splices within existing modules). Still not faked: a drawn Pioneer centerpiece — owner's art decision when wanted.

**VISUAL PASS 3 (2026-10-04 — owner on 0.1.124: "it's definitely a large improvement, but i'd prefer it resemble a 'character builder' in more modern MMO and adventure games, but with our loadout settings, features, etc"):** pass 2 was sighted and the direction refined — three-zone builder staging. Center: a **PAPER-DOLL stage** (`doll-stage`) — the 11 gear sockets placed ANATOMICALLY around a reactive abstract avatar (helm top, core model left, personality/knowledge right, tool hands low, autonomy/integrations/defense feet row; belt as a 3-frame strip under the stage; placement via INLINE grid styles because dynamic `col-start-${n}` classes get Tailwind-purged). Avatar = persona monogram hex + 36-tick bezel + **equipped/14 progress ring**; ring hue + inner hex frame follow the Core Model's rarity; stage washes in the same hue. Left: **ARMORY** column (chamfered chips, backpack, internal-scroll tile area with hex monograms, dock now keeps desc + use_when AND adds **vs-equipped ▲/▼ stat deltas** via `renderCmp`, labels through the ported `STATS_TO_CORE` map). Right: THE BUILD + CREW + DEPLOY. Crest gains a **BUILD RATING** number — explicitly a display composite (mean of core pool %), tooltip says "ours, not an upstream number". Rarity classes untouched (still the pinned signal map). Tests: LoadoutView 14→**16** (avatar-ring reactivity 0→1 of 14; cmp deltas + no-equipped-no-cmp); full suite **592/592 across 58 files**, tsc 0. Still no invented art: the doll has no drawn figure — the avatar is a reactive construct, the sanctioned option.

**VISUAL PASS 4 (2026-10-05 — owner screenshot of 0.1.125: "much improved, but we have some constraint and overflow issues. The Armory area is highly constrained in the window. It should be easily navigable"):** three defects read off the capture, all fixed. (1) **Radar label clip** — AGENCY was cut at the svg edge: label radius 1.22→1.14 + `overflow-visible` on `RadarDial` (geometry in `buildstats.radarGeometry` untouched, its pinned tests stand). (2) **Armory constraint** — the 560px fixed box in a 320px column became `lg:h-full` in a stretched row (`lg:items-stretch`) with the column widened to 380px (right 340→360): the tile area now fills the stage's height, ~3× the visible items. (3) **Navigation** — a **filter input** (`armory-filter`: name/maker/repo substring, live `n of m` count, explicit no-match line) and an **"on" badge** on the tile of the item currently equipped in the focused plane. Sighting record: 0.1.125 WAS installed and seen (the screenshot is the evidence) — doll stage, avatar ring, rating 23 at base, crew, APPLY card all render in the client; the owner's complaint is layout, not rendering. Tests: LoadoutView 16→**18** (filter narrows/empties; on-badge appears and clears); full suite **594/594 across 58 files**, tsc 0.

Next, in order: **0.1.126 BUILT 2026-10-05 08:07** (visual pass 4). Remaining: (1) owner installs 0.1.126 → armory-navigation + radar-label sighting, then the still-open leg: **APPLY-card against the live bridge** (route an actual loadout, exercise the override flow + a SKILL.md write) → B5 VERIFIED → B1–B5 INSTALLED; (2) owner commits B0–B5 + all visual passes (status/diff output still owed — commit block ships only after it is read, per no-blind-commit rule). Deck series (C0 decided F1-first) waits in MEMEX_DECK_PLAN.md until B closes; C1 also owns the review's High finding (loadout state lost on tab switch).

## Release identity — 0.1.120 (Loadout)

- Tree: commit `b8322b0` (L0–L3) + `package.json` 0.1.119→0.1.120 bump (version-per-artifact rule; 0.1.119's recorded artifact — 84,256,858 B, 2026-09-29, SHA 053d8d2c… — verified untouched after an aborted same-version build died before NSIS wrote).
- Artifact: `release/Memex Desktop Setup 0.1.120.exe` — 84,260,289 B (+3,431 over 0.1.119), SHA-256 `1dcdacd961282e6469de99e48b0ff969d25f5be702d7324889b392e10a42328c`, built 2026-10-02 via `npm run package` (typecheck + vite + electron-builder, exit 0).
- Installer behavior (`build/installer.nsh`): drops `.memex-setup-required` in the install dir → app re-runs its setup pass once on next launch; userData (projects/sessions/settings/config.json) untouched.

## Release identity — 0.1.121 (the visual builder)

- Tree: commit `b8322b0` (L0–L3, committed) + the B0–B5 builder work UNCOMMITTED in the working tree (15 paths; owner runs `git status --short` before any add/commit — no blind mutations). `package.json` 0.1.120→0.1.121.
- Artifact: `release/Memex Desktop Setup 0.1.121.exe` — **84,290,146 B** (+29,857 over 0.1.120), SHA-256 `2BF925DA6D7969D22EF5BD4DFF73B0FEE0E31B03674B5B74A89350D114DBEE98`, built 2026-10-02 via `npm run package`: tsc exit 0; vite renderer 411 modules (1,277.45 kB), main 348.92 kB, preloads; electron-builder 24.13.3, electron 31.7.7, win32/x64, NSIS oneClick:false; blockmap written.
- Version reuse note: the FIRST 0.1.121 attempt died at tsc (two test-mock typing errors, fixed) before electron-builder ran — no 0.1.121 artifact was consumed, so reusing the version is version-per-artifact-clean.
- This is the FIRST packaged sighting of the full visual builder: slot grid, catalog browser + stash, stat panel, staged APPLY card.

## Release identity — 0.1.122 (entry-point fix)

- Tree: same working tree as 0.1.121 (B0–B5 still UNCOMMITTED) + `CodeUtilityMenu` Loadout item, `CodeUtilityMenu.test.tsx` (2 entry-point guards), LoadoutApply roster-tie test + stubBridge mock-signature fix, `package.json` 0.1.121→0.1.122.
- Artifact: `release/Memex Desktop Setup 0.1.122.exe` — **84,292,074 B** (+1,928 over 0.1.121), SHA-256 `84d103f027287fd6d31d53f282a9b2d6d2b302b3574b8f5ebdb2cb8eccd1c45f`, built 2026-10-02 14:49 via `npm run package` (tsc 0; renderer bundle hash changed to `index-0_Owkv6A.js` — the fix is in the artifact; NSIS + blockmap). Size/SHA computed by the implementer via `dir`/`certutil`, not transcribed from the owner paste.
- Verification at build time: **57 files / 583 tests** under the 0.1.122 header (suite baseline was 580 at 09:39 — +roster-tie +2 guard tests).

## Release identity — 0.1.123 (visual pass + crew art + menu-clip fix)

- Tree: same UNCOMMITTED working tree as 0.1.122 + VISUAL PASS (crest band, two-column sheet, BUILD RADAR, slot glyphs) + PIONEER ART ASSETS (`pioneerArt.tsx` + `pioneerArt.test.tsx`, THE CREW card) + the CodeUtilityMenu viewport fix; `package.json` 0.1.122→0.1.123.
- Artifact: `release/Memex Desktop Setup 0.1.123.exe` — **84,294,162 B** (+2,088 over 0.1.122), SHA-256 `9ea415c07e902e3524dbc826fc8abcedb1fd5fbb49055fd1ecffa1053bdee7b5`, built 2026-10-04 11:04 **by the implementer** via `npm run package --prefix "C:\...\memex-desktop"` from the session root (chain: tsc exit 0; vite renderer **412 modules** — the +1 is pioneerArt — 1,285.53 kB, main 348.92 kB, preloads; electron-builder 24.13.3, NSIS oneClick:false + blockmap).
- Splicing evidence the new code is IN the artifact: renderer module count 411→412 and bundle hash change (`index-DB_6rXLK.js`); identity computed via `dir`/`certutil`, not transcribed.
- Pre-build verification: seven builder/crew files **64/64** (tsc 0); full-suite last full run was 583/583 at 0.1.122 (no source changes since except this ledger note).

## Release identity — 0.1.124 (visual pass 2 — slot-cell sheet + merged armory)

- Tree: same UNCOMMITTED working tree as 0.1.123 + `LoadoutView.tsx` pass-2 rewrite + `LoadoutView.test.tsx` re-pointed (14 tests) + this ledger; `package.json` 0.1.123→0.1.124.
- Artifact: `release/Memex Desktop Setup 0.1.124.exe` — **84,292,451 B** (−1,711 vs 0.1.123), SHA-256 `389b09ead9d7b35b839d8d6734682aa2997e98134dc712d9bb38d3944943cc54`, built 2026-10-04 12:39 **by the implementer** via `npm run package --prefix "C:\...\memex-desktop"` (chain: tsc exit 0; vite renderer 412 modules, 1,288.40 kB, bundle `index-fl6i7rhl.js` — a hash change from 0.1.123's `index-DB_6rXLK.js`, so the rewrite is in the artifact; main 348.92 kB; electron-builder 24.13.3, NSIS oneClick:false + blockmap).
- Pre-build verification: full suite **590/590 across 58 files** under the `memex-desktop@0.1.124` header (previous full-suite figure 583/57 predated the pioneerArt file and pass re-pointing); six builder files 55/55 in a targeted pre-suite run; identity computed via `dir`/`certutil`.
- Owner verdict this ships against: "the menu functionality is good… visually it looks like a basic menu currently… limit scrolling… punch the look and feel up."

## Release identity — 0.1.125 (visual pass 3 — MMO-style doll stage + compare dock)

- Tree: same UNCOMMITTED working tree as 0.1.124 + `LoadoutView.tsx` pass-3 rewrite (three-zone builder, paper-doll stage, reactive avatar ring, vs-equipped dock deltas, BUILD RATING composite) + `LoadoutView.test.tsx` (16 tests, +2) + this ledger; `package.json` 0.1.124→0.1.125.
- Artifact: `release/Memex Desktop Setup 0.1.125.exe` — **84,294,102 B** (+1,651 vs 0.1.124), SHA-256 `15213037f0177cbdd34d69d00ca6b13f223206c616ed650d643037095ce3296f`, built 2026-10-04 14:58 **by the implementer** via `npm run package --prefix "C:\...\memex-desktop"` (chain: tsc exit 0; vite renderer 412 modules, 1,292.98 kB, bundle `index-ClLfBTDt.js` + CSS `index-D0shrE7B.css` — both hashes changed from 0.1.124's `index-fl6i7rhl.js`/`index-Bl8yQslz.css`, so the rewrite and the new Tailwind utilities are in the artifact; main 348.92 kB; electron-builder 24.13.3, NSIS oneClick:false + blockmap).
- Pre-build verification: full suite **592/592 across 58 files** + tsc 0, both run by the implementer under the pre-bump header with this exact source.
- Owner verdict this ships against: "it's definitely a large improvement, but i'd prefer it resemble a 'character builder' in more modern mmo and adventure games, but with our loadout settings, features, etc" (0.1.124 installed and sighted — improvement accepted, direction refined).

## Release identity — 0.1.126 (visual pass 4 — armory freed, radar labels unclipped, filter + on-badges)

- Tree: same UNCOMMITTED working tree as 0.1.125 + pass-4 edits to `LoadoutView.tsx` (grid columns 320/340→380/360, `items-stretch`, armory `lg:h-full`, radar label radius 1.22→1.14 + `overflow-visible`, `armory-filter` input, `equipped-*` badge, no-match line) + `LoadoutView.test.tsx` (18 tests, +2) + this ledger; `package.json` 0.1.125→0.1.126.
- Artifact: `release/Memex Desktop Setup 0.1.126.exe` — **84,294,692 B** (+590 vs 0.1.125), SHA-256 `d626cc9b553946aed1391578d71380c0aa25de029a5119e2fcaac4baa6f501dc`, built 2026-10-05 08:07 **by the implementer** via `npm run package --prefix` (tsc 0; renderer 412 modules, 1,293.85 kB, bundle `index-kjPzv8Bf.js` + CSS `index-D2mqehaj.css` — both changed from 0.1.125's, so the fixes are in the artifact; electron-builder 24.13.3, NSIS + blockmap).
- Pre-build verification: full suite **594/594 across 58 files** + tsc 0, run by the implementer against this exact source.
- Owner verdict this ships against: screenshot of 0.1.125 — "The UI is much improved, but we have some constraint and overflow issues. The 'Armory' area is highly constrained in the window. It should be easily navigable."

## Collective stream (2026-10-05) — Pioneer activity, a planned-for setup failure, and the coordinator's voice

Owner supplied `Recording 2026-10-05 094843.mp4` (425s, one Collective run on project *Testing*, `qwen3 14b`) with three findings, quoted: *"the individual pioneers never show thinking, summary, or any information on their activity/actions at all"*; *"one of the agents failing but the failure was caused by the project and project structure not being setup correctly. This failure should be a 'planned for' scenario and the fallback should be to retrigger setting up the project structure correctly, then continuing"*; *"the Coordinator's 'summary' is more of a status readout. The coordinator is the 'Face' of the conversation so it needs to be just as conversive and agentic as normal while coordinating."*

What the recording established, frame by frame: all six Pioneer cards read **"Waiting for the first update…"** for the entire run while the agent dock's own ACTIVITY pane never changed; per-pioneer chat rows carried only `Started [role]: …` / `Finished.` / `Worker status updated.`; the tool detail (`Using tool: write_file`, `Successfully wrote /workspace/my-web-app/src/index.css`) surfaced **under the Coordinator**; `Codd — step 4 completed (0.0s)` sat beside `Completed: 6 | Failed: 0` while the verifier reported FAIL on three of four criteria; and the closing message re-pasted the Phase-3 plan, offering "🛠 Build it — Ask me to implement a specific step from the plan above" after the build had already run and failed.

Root causes were located in the runtime, not the renderer: worker events were **batched until the worker returned** (`devharness_worker.py` collected `emitted_dicts`, flushed after `asyncio.run`) and carried **no `worker_id`** (`agent_name = f"swarm:{role}"` only), so `PioneersView.tsx:129-136` — which binds on `data.worker_id` or an already-bound alias — dropped every one; a worker's own prose was discarded outright (`_chunk_to_dict` returns `None` for `content`); an agent-loop exception was **returned as a string and then recorded COMPLETED** (`devharness_worker.py:325-333` → `:421-423`), making the orchestrator's honest `⚠️ failed` branch unreachable and `Failed: 0` structurally guaranteed; Phase 0 Workspace Prep **only runs with `repo_context`**, so a chat-initiated run had no project root at all; and the final message was two f-strings — `orchestrator.py:1912-1925` — with `synthesis` (pre-implementation text) plus `_generate_followups` (`synthesizer.py:191-209`), with no coordinator persona anywhere in `agents/coordination/`.

| ID | Item | Acceptance | Status |
|---|---|---|---|
| P0 | A failed worker is recorded as failed: `WorkerExecutionError` + `classify_worker_failure()` cross the `_run_async` → `run_devharness_worker` boundary as a raised, typed error instead of a summary string; `WorkerInfo.failure_class` added and exposed in `_serialize_worker` | `✅ … completed (0.0s)` impossible for a dead worker; `Failed: N` reflects reality; the existing `⚠️ step N failed` branch becomes reachable | **IMPLEMENTED + unit-verified 2026-10-05** — 5 assertions in `tests/test_collective_activity_and_recovery.py`. Live acceptance owed (needs a run that trips it) |
| P1 | Pioneer activity is live **and** attributed: every event stamped with `worker_id`/`pioneer_name` by `_stamp()`, published at the moment it happens, prose coalesced into `event_type: "thinking"` lines at each boundary, `file_change` stamped in `_exec_sandbox`; serial implementation workers run on a thread so the generator can drain while they work (`_run_worker_streaming`) | A Pioneer card shows its own tool calls and reasoning **while** it runs, not a burst after | **IMPLEMENTED + contract-proven 2026-10-05** — 7 tests in `tests/test_worker_event_stream.py` drive the loop with a fake harness and assert queue depth at each yield (`observed == [1, 2]`, i.e. live) and `worker_id` on every event; neutralising `_stamp()` reproduces the old unattributed shape. Desktop needed **no routing change** — the binding already existed; `activityKind()` now trusts `data.event_type`, and the `"Worker status updated."` filler is gone. 5 new desktop tests |
| P2 | One project root per run: `project_root_for()` + additive, idempotent `ensure_project_scaffold()`; declared in Phase 0 for chat runs, created when execution mode starts, injected into every implementation prompt and into the verifier's brief | Writer and verifier agree on one directory; the root is announced, not invented per worker | **IMPLEMENTED + live-probed 2026-10-05** — `ensure_project_scaffold('/workspace/scaffold-probe')` run in the real sandbox returned `created: [config, docs, src, tests]` and, on a second call, `created: []` (idempotent); probe dirs removed with `rmdir`. Root lands under `user_projects/`, **not** `/workspace/<slug>`: `docker inspect dev_sandbox` reads `C:\Users\panca\Documents\Github\Agent_Swarm -> /workspace`, so the shared sandbox's workspace is a live repo checkout and a scratch project directory there is clutter in someone's working tree |
| P3 | Structure failure is a planned-for outcome: on `failure_class == "workspace_structure"` during Phase 4, re-run setup, re-dispatch that one step, continue — bounded at 2 repairs per run, each step visible on the stream | The recording's run would have re-prepped and retried instead of closing on "Completed: 6 \| Failed: 0" | **IMPLEMENTED, NOT YET TESTED 2026-10-05** — the block sits inside `coordinate_task`'s generator, which cannot be imported on a host without `ollama`, so no automated guard exists for it. Acceptance requires a live Collective run that trips a structure failure. Do not call this verified before that run |
| P4 | The coordinator closes the run in its own voice: `write_coordinator_closing()` + `COORDINATOR_VOICE` (first person, named **Memex**, owns failures, no plan restatement, no invented results), fed the real per-worker states, the verifier's text and the root; counters kept as a footer; `_generate_followups` no longer on this path | The final message is something the coordinator *said*, grounded in what happened, with the numbers beneath it | **IMPLEMENTED, PROSE UNSEEN 2026-10-05** — degradation path probed in-container: unreachable model → warning + `""` → the plain readout, no crash. Quality of the actual closing needs an owner sighting |

### Evidence — 2026-10-05

- **Runtime tree** — committed as **`Memex_Core 8532fcc`** on `fix-sse-events` (parent `f90194c`, not yet pushed): `coordination/devharness_worker.py`, `executor.py`, `session.py`, `workspace_ops.py`, `synthesizer.py`, `orchestrator.py`; new `tests/test_collective_activity_and_recovery.py` (19) and `tests/test_worker_event_stream.py` (7). 8 files, +1067/−61. `AGENTS.md` and `.hivecode_auto_approve.json` were already dirty in that tree and were deliberately left out; the post-commit `git status` reads identical to the pre-commit one apart from those two. **The `CRLF will be replaced by LF` warnings fired on `git add` and, as on `c0a4ffe`, the churn did not happen** — six blobs that would have normalised showed +1067 rather than a whole-file rewrite, so they were already stored as LF.
- Checks run: `python -m py_compile` on all six changed modules **inside `agent_runtime`** (the real interpreter and dependency set) → clean; `import coordination.orchestrator` + the shared helpers → `IMPORT_OK`; full host suite → **872 passed / 12 skipped**, excluding the four files that cannot collect on a host without `ollama`/`phi`/`pgvector` (`test_android_builder`, `test_authorization_middleware`, `test_coordinator_memory`, `test_mempalace_service` — all pre-existing, verified as an import error at `decomposer.py:8`).
- **Desktop tree** — committed as **`memex-desktop bf44db0`** on `fix/pioneers` (parent `685821c`; pushed to `origin` 2026-10-05, see below): `src/components/swarm/PioneersView.tsx`, `src/components/chat/AgentWorkTrace.tsx`, tests in `PioneersView.test.ts` (+2), `AgentWorkTrace.test.tsx` (+1), `collective-contract.test.ts` (+2, pinning that `normalizeSSEDelta` keeps `data.worker_id`/`event_type` on the way through), `.gitignore` (recordings). 6 files, +94/−7, staged by explicit path and checked with `git diff --staged --stat` before committing. `npm run typecheck` exit 0; full suite **599/599 across 58 files** (the 0.1.126 ledger recorded 594; +5 is exactly the tests added here). The owner's in-flight Loadout/deck work (`package.json`, `CodeUtilityMenu*`, `LoadoutView*`, `LoadoutApply*`, `pioneerArt*`, the loadout libs, `MEMEX_DECK_PLAN.md`) is untouched by that commit, and this plan doc is deliberately left out of it — its diff is one hunk entangled with the pending Loadout ledger, and line 34 of this file says the Loadout commit is the one that takes it.
- **P3 widened after review.** The first pass only reacted to a *worker* failing on structure. The recording's actual signal was the opposite: every worker reported completed and the **verifier** said the project was absent, and nothing acted on that. So the decision now lives in two host-testable functions — `verification_reports_missing_structure()` and `structure_repair_warranted()` in `workspace_ops.py` — with `STRUCTURE_MARKERS`/`MAX_STRUCTURE_REPAIRS` shared with the worker classifier so the two paths cannot drift. Phase 5 gained a bounded pass on that signal: re-run setup, re-dispatch the implementation steps once carrying the verifier's finding, re-verify, and let the closing describe the repaired state. `test_collective_activity_and_recovery.py` is now **19 tests**, including the recording's verifier text quoted into the fixture and a case proving a *quality* FAIL does not trigger a re-dispatch. **The wiring inside `coordinate_task` still has no automated guard** — it cannot be imported on a host without `ollama`; only a live run that trips it will do.
- **Runtime is now running these bytes.** `docker restart agent_runtime` executed by the implementer on owner authority at 2026-10-05 18:58:06Z. Verified, not assumed: the mounted `orchestrator.py` mtime reads `17:07:10Z`, i.e. ~1h51m **before** the process start, and uvicorn runs without `--reload` — so the code imported at boot is the committed code; `Application startup complete` in the boot log and `GET /docs → 200` confirm the module graph loaded rather than crash-looping. P0–P4 are therefore **live but unsighted**: no Collective run has been made against them yet.
- **Pushed / not pushed**: `memex-desktop bf44db0` is on `origin/fix/pioneers` (`685821c..bf44db0`, fast-forward, one commit, 6 files — the owner's in-flight Loadout work stayed local). `Memex_Core 8532fcc` is still branch-local pending the owner's push, git being blocked for the implementer against that tree. No tag, no package, no master merge: version stays **0.1.126**, so the renderer half is not yet in any installed artifact.
- **Aside, untouched**: the push surfaced GitHub reporting 53 Dependabot vulnerabilities on `Misterobots/memex-desktop`'s default branch (25 high, 23 moderate, 5 low). Not related to this work and not acted on.
- **Checked, and retracted**: the token readouts looking frozen. `ContextMeter.tsx:38` reads the last message that *has* `usage`, and `StatusBar.tsx`'s `SessionUsage` sums `m.usage` across messages — usage arrives only when the runtime closes a turn (`sse-stream.ts:238`), so both hold the previous turn's numbers for the whole of a long one. The clip shows a single in-flight turn (630.4s reported against a 425s recording that began ~270s in), which is why `254/41k` and `458.1 tok $0.00` never moved; `$0.00` is `hasCost` true with a reported cost of 0, i.e. a model with no per-token price, not a missing field. **What is real**: during a long run the meter shows a stale, much smaller figure than the run is using. Left open as a design question, not fixed here.
- Full runtime suite re-run after the widening: **872 passed / 12 skipped** (871 green + `test_web_browser.py::TestWebSearch::test_search_returns_results`, which fails inside a full run and passes alone — live network, pre-existing, confirmed in isolation before being set aside).

## Next work, specified so it is executed rather than rediscovered (2026-10-06)

Owner's order: **wire the ladder → wire `has_repo` → then one live Collective run** covering all of it.

### N1. Wire `coordination/failure_ladder.py` — **landed 2026-10-06, uncommitted, not live**

Wired on both fan-out paths, each with its own attempt count:

- **Perspective branch** (`orchestrator.py`, the `_done_p` drain loop): a lens whose result
  fails `is_failed_result` spends an attempt, classifies the mode, and on a retryable action
  re-submits the *same* `worker_id` with `corrected_instruction(...)` folded in front of the
  original lens prompt — so the card stays in place and the stream says
  `🔁 … failed — a tooling or inference-engine problem. Reconsidering the instruction`.
  A raised worker exception and a returned placeholder now enter one path (`result =
  f"ERROR: {e}"`), because judging only emptiness is what let the sentinel through.
- **Phase 4** (after the structure repair, so the two do not collide): `_repairs_before` /
  `_structure_repairs` give a **per-step** attempt count, exactly as specified above; a
  failed step whose action is not `SURFACE` spawns one corrected-retry worker via
  `_run_worker_streaming`. `structure_repair_warranted`/`ensure_project_scaffold` stay as
  the `STRUCTURE` branch's mechanism — the ladder decides, the scaffold executes — and
  `MAX_STRUCTURE_REPAIRS` remains the second, independent bound.
- `REFINE_WITH_GUIDANCE` is not yet distinguished from `CORRECT_AND_RETRY` in the retry
  body: both fold the failure in, and only the accuracy path adds coordinator-authored
  guidance. Open, small.

### N2. `SURFACE` landing — **landed 2026-10-06 on the existing event, no new wire shape**

No new event type was invented, so the D7 hazard does not apply: `clarification_card`
already round-trips and already renders (`card_type` is declared in `types/memex.ts` and
read by **nothing** in the renderer, so `"failure"` needed no desktop change — verified by
grep, not assumed). Both paths emit it after delivering what succeeded — the perspective
branch after the matrix, Phase 4 after the coordinator's closing — with
`save_pending_context({"type": "swarm_failure_decision", ...})`, resolved by a new gate in
`routing/gates.py` that folds the answer in and sets `skip_project_gate`, plumbed through
`church.py` → `ctx` → `handlers/coordinate.py`. `skip` on the card is terminal and keeps
the partial result.


### N3. `has_repo` — **landed 2026-10-06**

`_decompose_task(..., has_repo=bool(repo_context))` at `orchestrator.py:601`, forwarded to
`enforce_scope_contract(parsed, user_input, has_repo=has_repo)` at `decomposer.py:170`. The
behaviour change noted when it was open is now the intended one: a repo-linked run whose
prompt reads as analysis with no build signal keeps its implementation steps, because the
contract knows a repository is actually attached. Not exercised by a repo-linked live run yet
— the live run above had no `repo_context`.

### N4. The one live run — **done 2026-10-06, and it found the real root cause**

Driven headless against the restarted orchestrator (`coordinate_task(research_mode=True)`,
session `qwen-cap-probe`, run `coord-eeaf1d86`), so the evidence is the event stream itself,
not a screenshot. Everything new behaved:

- `Decomposed into 4 research + 0 implementation tasks` — **mode durability holds**; no
  `coder`/`devops` steps on an analytical prompt.
- `🧮 Running the 3 lenses one at a time — they all need gemma4:26b on one inference engine,
  so a wider pool would only make them wait and time out.`
- Per lens: `attempt 1 → retry_corrected`, `attempt 2 → refine_with_guidance`,
  `attempt 3 → SURFACE`, then `⚠️ **Knuth** (Technical Analysis) stopped after 3 attempt(s)`.
- `**🧠 No perspective matrix** — none of the 3 lenses returned a finding` — no ✓ over blanks.
- `CARD failure: 3 lens(es) failed and I've stopped retrying them. How should I proceed?` —
  **the first `SURFACE` this system has ever emitted, reaching a client.**

### N7. ROOT CAUSE, found by that run: `RESEARCHER_MODEL` names a model that does not exist

`config.py:102-103` sets `RESEARCHER_MODEL = ANALYST_MODEL = "gemma4:26b"`. Probed directly
against the host the orchestrator routes to:

```
gemma4:e4b -> 200 'ok'
gemma4:26b -> 404 {"error":"model 'gemma4:26b' not found"}
gemma4:31b -> 500 {"error":"llama-server process has terminated: signal: killed"}
```

`gemma4:26b` is not pulled on `ollama:11434` (which has `gemma4:e4b` and `gemma4:31b`, no
`26b`), while `model_registry.py` carries a `gemma4:26b` ModelSpec (18 GB) that has never been
usable. **Every researcher and analyst worker in every Collective run has therefore died on a
404**, with the DevHarness loop swallowing it into an empty summary — the actual origin of the
owner's "3 of 4 came back with no summary", ahead of any orchestration defect. `gemma4:31b`
OOM-killing its own server is a second, separate infra problem.

Two code defects this exposed, both fixed the same day:

- A 404 classified as **ACCURACY** (no marker matched, `empty_result` defaulted there), so the
  coordinator "refined the guidance" twice against a model that is not installed and then told
  the user the *work* had not held up. Now `TOOLING`: one corrected retry, then surface.
- `_synthesize_perspective_matrix` was called with **zero findings**, acquired the GPU lock
  instantly and burned its full 300 s (`work=0.00s total=300.12s`, then `failed: timed out`) —
  a five-minute wait at the end of a failed run to compose an empty table. Now skipped with a
  log line, and the empty `response` body replaced by a sentence rather than a blank bubble.

Model choice is the owner's call, not something to patch silently. **Decided 2026-10-06:
`RESEARCHER_MODEL` and `ANALYST_MODEL` → `qwen3:14b`** (registered at 12 GB, present on the
host, and already what `VERIFIER_MODEL` runs). Neither is set in the container env, so the
`config.py` default is what takes effect.

Three facts read off the live container while making that change:

- `LOVELACE_VRAM_MB=32622` and `TURING_VRAM_MB=8192` **are** declared in the environment, so
  `capacity.node_capacity` reads real numbers here rather than the conservative fallback.
- `COORDINATOR_MODEL=qwen3:14b` is set in env, which **overrides** the `gemma4:31b` default in
  `config.py`. The default is therefore wrong-but-harmless; if the env line is ever removed,
  the coordinator inherits a model that does not answer (below).
- `gemma4:31b` was probed twice: `500 llama-server process has terminated: signal: killed`,
  then a hang that consumed the full 300 s read timeout. Treat it as unusable on this box,
  which also makes every `alternatives=["gemma4:31b", …]` entry in `model_registry.py` a dead
  end, and `gemma4:26b` (also listed as an alternative in three places) non-existent.


### N5. Declared capacity, and the fan-out that ignores it — **landed 2026-10-06**

Owner requirement: *"enable the app/coordinator to know what hard constraints it's working
in, then limit the number of agents or order of operations to not violate the hardware
resources."* New `coordination/capacity.py` (stdlib-only, 9 tests). Two rules, both learned
from `coord-c9c837d6`:

- **Capacity is declared, not measured.** `agent_runtime` has no GPU, so NVML sees nothing
  and a probe returns `None` — indistinguishable from "0 bytes free". `capacity` reads
  through `inference/node_health.get_node_monitor()`, which already puts
  `LOVELACE_VRAM_MB` / `TURING_VRAM_MB` ahead of measurement. Nothing re-implements it.
- **Concurrency against one resident model is queueing, not parallelism.** Both pools were
  `min(len(tasks), 3)` while every worker asked for the *same* model on the *same* host:
  three queued calls, each holding a 300 s read timeout, which is exactly how two lenses
  died. `plan_worker_concurrency` returns **1** for a single `(host, model)` pair and says
  why, and the perspective branch now tells the user it is serialising.

The sentinel itself: `"(worker produced no summary)"` is hoisted to
`failure_ladder.NO_SUMMARY_SENTINEL` and `devharness_worker` now **raises**
`WorkerExecutionError(..., "empty_result")` instead of returning a non-empty placeholder, so
a dead call reaches `worker.state` and the ladder rather than the synthesis prompt.
`is_failed_result` covers blank, the sentinel, and the `ERROR: …` string `_run_worker`
returns. A read timeout classifies as `TOOLING` (it was `UNKNOWN`, which is why the
coordinator had no word for it and did nothing with it).

### N6. The debate answer re-triggered the project gate — **fixed 2026-10-06**

The owner's 2026-10-06 screenshot: a perspective matrix was delivered, the user answered
**"Debate it out"**, four lenses showed WORKING — and the coordinator asked *"Is this for an
existing project or a new one?"* over a prompt that was itself the debate. Cause:
`handlers/coordinate.py` never passes `skip_project_gate`, so the DEV PROJECT GATE at
`orchestrator.py` fired on `scope == "codebase"`, which the decomposer inferred from the
word "project" inside the debate text. The gate now also requires `not debate_mode`. Same
shape as the mode-durability complaint, one layer further down: **a continuation of
analysis was being planned as a build.**

Still open on this item: the screenshot also shows `4 active · 4 total` in the Pioneers
header against `AGENTS 3 working` and `7 working` in the trace, and two lenses both named
Brandeis. Neither is counted against anything yet.

### N8. Activity-gated timeouts replace the wall clock — **provider landed 2026-10-06, live**

Owner ruling, replacing my "raise the timeout" proposal: *"equip the coordinator and the
agents with check-in/heartbeats to ensure we are accurately tracking activity and the 120
sec timeout should apply after that has not succeeded."*

**Why the wall clock was the wrong instrument (measured, not reasoned):** with
`stream: False`, Ollama sends **no bytes until the generation is complete**, so a read
timeout can only measure total duration — it cannot distinguish "still working" from
"hung". A cold `qwen3:14b` produced nothing for **415 s** and then completed normally;
`/api/ps` showed `keep_alive: None`, i.e. the default 5-minute eviction, so **every run
re-pays a 12-15 GB load on its first call**. The 300 s timeout had been silently doubling
as a model-load budget.

New `providers/streaming.py` — `StreamWatchdog(producer, first_budget=900,
idle_budget=120)`, enforced by the consumer's `queue.get(timeout=…)` on its own thread
(a socket timeout cannot change its mind mid-response). `StreamStalled` carries
`phase` ∈ {`first-token`, `idle`} because the ladder must treat them differently;
`"stream silent"` is now a `TOOLING` marker. `ollama_provider.chat_with_tools` streams,
accumulates `content`, and takes `tool_calls` from whichever chunk carries them.

**Wire shape captured from the live endpoint, not written from memory** (the D7 lesson):
`tool_calls` arrive **whole in one chunk** with `arguments` already a dict, and the final
`done` chunk does **not** repeat them; `thinking` streams per token (149 chunks in the
sample). Reassembly is therefore last-wins, not incremental.

Verified live after restart through the real class on `qwen3:8b`: 16.0 s, one
`read_file` call with `args={'path': '/workspace/notes.txt'}`, `malformed_args=False`.
**86 tests pass**, including 6 new watchdog tests that need no model or socket — among them
`test_a_cold_start_longer_than_the_idle_budget_is_allowed`, which is the 415 s case pinned.

**Still open:** the same wall clock governs the remaining call sites that do **not** go
through this provider — `executor.py` ×5, `handlers/*`, `church.py`, `semantic_router`,
`leibniz_agent`, `dijkstra_agent` set `client_kwargs={"timeout": …}`, and
`providers/openrouter_provider.py` uses `urlopen(timeout=300)`.

**CLOSED 2026-10-06 — the two coordinator sites.** `decomposer._call` (was 240 s) and
`synthesizer._call` (was 300 s, asking for 8 192 tokens — arithmetic that could never hold)
now go through `providers.streaming.stream_generate`, which returns a `StreamedResponse`
shim exposing `.status_code` / `.text` / `.json()` so `call_with_model_fallback` and every
downstream read work **unchanged**; `gpu_queue` was not touched. A stalled stream is returned
as a **504 whose body says timeout**, which the wrapper already treats as retriable — so a
hung model drops to the next in the chain instead of raising. Live-verified: `STATUS 200`,
`response` accumulated, `model` preserved, `SHIM_OK True`; loaded-source probe
`DECOMP_STREAMED True`, `SYNTH_STREAMED True`, `NO_BARE_TIMEOUTS True`. The perspective
branch now calls `update_run_phase` at phases 2, 3 and 4, closing N9's other open item.
**Not built:** the per-phase wall clock, so a 3-model chain × 900 s first-budget is still an
unbounded worst case.

### N9. The deliverable contract — **landed 2026-10-06, live, filesystem check not yet run**

Owner's framing: *"we may be re-using actions that are not applicable or harmful to the
collective mode."* The 2026-10-05 mode fix corrected the **plan**; the **phases** kept their
build actions. Audit found four, in `orchestrator.py`:

| Action | Was | Now on an `answer` run |
|---|---|---|
| Project root | declared **and announced** (`📦 Project root for this run: /workspace/user_projects/<slug>`) | root still computed (verifier needs a location), announcement suppressed, log states no project will be created |
| Phase 4 scaffold + `[PROJECT ROOT — NOT NEGOTIABLE]` | fired on `execute_code and project_root` | skipped even if `execute_code` is set |
| Phase 5 structure repair | `ensure_project_scaffold` on a missing-structure verdict | **not repaired — surfaced** as a contradiction: "my verifier looked for project files this run never agreed to create" |
| Closing footer | `Scratchpad: N files` | `Findings contributed: N of M research steps` |

`finalize_task_branch` was checked and **is** correctly gated by `if repo_context:` — not a
harm, recorded so it doesn't get re-audited.

Decision lives in one place: `plan_rules.decide_deliverable(user_input, *, scope, has_repo,
research_mode, plan_mode, debate_mode) -> (value, reason)`, stored on `session.deliverable`
before Phase 0. **Artifact must be earned by a build signal**; `scope == "codebase"` is
explicitly not one, because that is the label the decomposer reaches for. Eight tests in
`tests/test_deliverable_contract.py`, including the debate-reentry case.

Two known limits: `session.deliverable` defaults to `"artifact"`, so a session built without
passing Phase 0 is **fail-open** by design; and the perspective branch still never calls
`update_run_phase`, so the stored phase label remains wrong for the analytical route.

### Two hazards on this tree, learned the expensive way today

- **Editing `orchestrator.py` cannot break the running server** (uvicorn has no `--reload`) **but will break the next boot.** On 2026-10-05 conflict markers left in `main.py`/`synthesizer.py` put `agent_runtime` into a crash loop. `docker exec agent_runtime python -m py_compile <file>` and an import probe before any restart, always.
- **`git stash -u` then a later `pop` into a moved tree is how that happened.** The remaining `stash@{0}` is a **2026-09-16 Qwen 3.8 qualification run** (per `ORIGINAL_REQUEST.md`), not Agent_Builder work and not current — its own `tests/test_qwen38_*.py` already pass in the tree. Inspect with `git stash show -p stash@{0} > qwen38-stash.diff` and drop it deliberately if superseded; do not pop it.

### State at close of session

`fix-sse-events`: `8532fcc` (pushed) → `862d418` (6 files, self-consistent — `plan_rules.py` is in the commit that imports it, proven by `git ls-tree`) → `1e7f02e` (ladder, labelled unwired). Two unpushed. `memex-desktop bf44db0` pushed. **`agent_runtime` restarted and serving** (`Up`, `/docs → 200`, `import coordination.orchestrator` clean), so everything in `862d418` is the live behaviour of the orchestrator on `:8008` — **live but unsighted**: no Collective run has exercised any of it. `spire-agent` still crash-looping, unrelated to this work. No package built; version stays 0.1.126, so the renderer half is not in any installed artifact.
