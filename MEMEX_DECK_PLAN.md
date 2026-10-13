# MEMEX_DECK_PLAN.md — the Agents deck (build → deployable roster agent)

Origin: the B-series (see MEMEX_LOADOUT_PLAN.md) built and packaged the EDITOR —
grid, catalog browser, stash, stat panel, staged apply — inside memex-desktop's
Loadout tab. Owner decision 2026-10-02: the feature is a **deck builder**. Each
finished build is a named, **deployable agent**; the home is a dedicated visible
**"Agents"** section (create button; list with Modify / Duplicate / Delete;
opening a build enters the B-series grid). Usage of a deployed agent: called
from chat, assigned in scheduled tasks, invoked by the active coordinator,
or interacted with directly. The original's loop confirms the shape:
design → export agent md → agent becomes a deployable in Hermes.

This series designs and builds that loop for Memex. B-series code is the
editor half and is NOT reworked — it gains a build parameter and a deploy target.

## Verified runtime ground truth (probes 2026-10-02, Memex_Core; read via file
tools — the shell guard denies ALL commands with cwd outside Agent_Builder,
so Memex_Core work is file-tool-only for the implementer)

- Roster = CLOSED 7-role set: `_ROLE_ENV_MAP` in `agents/role_model_resolver.py`
  (coordinator, architect, coder, devops, researcher, analyst, verifier);
  precedence team-builder > env (e.g. CODER_MODEL) > defaults; intent aliases
  map extra perspectives (technical/ethical/… → the seven).
- "Pioneers" are PERSONAS per role: `WORKER_PIONEERS` in
  `agents/coordination/pioneers.py` (researcher→Shannon/Minsky/Johnson,
  coder→Knuth/Lovelace/Ritchie, …). Not entities.
- Deployment substrate EXISTS: `agents/team_builder.py` persists
  `{USER_PROJECTS_DIR}/{uid}/team_config.json` (role → model), validated via
  model_registry (model exists + locally available, role-suitable, VRAM
  advisory). Desktop mirrors this through the routing table + runMap IPC.
- Skill intake exists: SKILL.md scan roots (desktop) — B4's
  mkdir+writeFile under `~/.agents/skills/<slug>/` is already proven.
- MISSING: any user-defined named-agent entity beyond role→model bindings.
  `agents/registry.py` AgentRegistry = 6 HARD-CODED in-memory identity cards
  pointing at code modules — an audit/security surface, not an intake path.

## The fork — deployment semantics — **DECIDED 2026-10-02: F1 first, F2-ready format** (owner chose via C0 question)

**F1 — Seat deployment (reuses everything).** Each build deploys INTO one of
the seven roster seats: deploy = write that seat's team_config binding
(model, engine-bound-only per B4 discipline) + SKILL.md files + persona pick
(from WORKER_PIONEERS for that seat) + the build's intent. "The coordinator
being built that way" maps cleanly: a Coordinator build with high agency
delegates. Ships fast, runtime untouched except persona/intent projection.
Limits: max seven agents; redeploys re-seat; two builds can't hold one seat.

**F2 — Named-agent intake (new entity kind).** A persisted user agent
(name, model binding, persona, skills, intent) registered in a directory the
runtime scans; role_model_resolver and the coordination session learn
"agents/{name}" as bindable targets; chat/schedule pick by name. Truly
unbounded deck, matches the vision literally; touches Memex_Core runtime
code + desktop + consumption surfaces.

**DECIDED 2026-10-02 (owner): F1 first, F2-ready format.** The build FILE is the artifact: C2 deploys it as a projection into a seat (team_config binding + SKILL.md + persona/intent); F2, when it comes, registers the same files whole. C1 stores builds in a format that is a superset of team_config entries, so migration is additive.

## Milestones

| ID | Item | Acceptance | Status |
|----|------|------------|--------|
| C0 | Design lock: F1 vs F2; build-file schema (name, intent, focus, per-plane gear by catalog id, model binding, persona, seat); deck storage location (desktop userData vs runtime-visible dir — firewall implications) | decisions recorded here; schema pinned by a fixture | IMPLEMENTED 2026-10-02 — F1 decided (above); schema drafted as `src/lib/__tests__/fixtures/deck-build-v1.json` (agent-build/1) awaiting owner review; storage split proposed (deck in userData = editing space; deploy writes to runtime-visible paths = the boundary) |
| C1 | Deck storage + Agents section (desktop): list with Modify/Duplicate/Delete, CREATE button → builder; builds persist across launches; editor takes a build id (grid state becomes build state); VISIBLE nav entry required (hidden routes do not count as entry points) | view tests: CRUD + persistence + editor binding | IMPLEMENTED 2026-10-06 — automated checks pass; installed acceptance not performed |
| C2 | Deploy (F1): seat picker on the APPLY card; deploy = validated team_config write (same validate-before-write discipline as routing writes) + SKILL.md + persona/intent projection; conflicts (seat held by another build) surfaced, never silent | override-discipline tests extend to deploy plans; refusal paths shown by path | OPEN |
| C3 | Consume: chat + scheduled tasks show the deployed seat's binding; coordinator fan-out uses it — mostly EXISTING runtime paths; verify and surface, do not rebuild | read-only probes + one integration test per surface | OPEN |
| C4 | (only if F2 chosen/needed) runtime named-agent intake in Memex_Core + pickers | runtime tests + desktop round-trip | OPEN |
| C5 | Packaged sighting + ledger close | owner's eyes on the installer | OPEN |


### C1 acceptance record (2026-10-06, written before implementation)

Expected user behavior: the sidebar has a visible **Agents** entry (not only the More menu or Ctrl+K). It opens a list of saved builds — name, intent, equipped N/14, last edited — with **Create**, and per build **Open**, **Duplicate**, **Delete** (confirmed). Open enters the existing Loadout grid bound to that build; every equip/unequip, name and intent edit is saved to the build file without a save button; **Back** returns to the list. Closing and relaunching the app shows the same builds. One build never overwrites another.

Storage decision (C0, applied): one JSON file per build, `userData/deck/<id>.json`, shaped as `agent-build/1` (fixture `deck-build-v1.json`). Unknown fields on a file are preserved on save (F2-ready, additive). A file that does not validate is **listed as skipped with its reason**, never deleted or silently dropped. Ids are restricted to `[A-Za-z0-9._-]` so an id can never address a path outside the deck directory.

Required checks: (1) build file round-trips grid state ↔ `agent-build/1` and the fixture validates; (2) validation errors are path-named; (3) duplicate gets a new id and name, same gear, and never aliases the original; (4) deck store: save/list/delete, path-traversal id refused, corrupt file reported not deleted; (5) AgentsView CRUD + empty state; (6) editor bound to a build persists equips and name; (7) sidebar entry present and Loadout is no longer a second entry in More; (8) typecheck + full suite. Not claimed here: packaged build, installed acceptance, seat deploy (C2).

**C1 evidence (2026-10-06, working tree, uncommitted).** Implemented: `src/lib/deck-format.ts` + `deck.ts` (format, path-named validation, grid↔build, duplicate), `electron/deck-store.ts` (+ IPC `deck:list/save/remove`, preload, `desktop.ts` types), `src/lib/deck-client.ts` (native bridge, localStorage fallback), `AgentsView.tsx`, `LoadoutView` bound to an optional build (additive props; standalone grid unchanged), sidebar **Agents** entry (route id stays `loadout`), Ctrl+K "Open Agents", and Loadout removed from the More menu so there is one entry. Verified by: `deck.test.ts` (8), `deck-store.test.ts` (7, incl. traversal ids, corrupt-file-left-in-place), `AgentsView.test.tsx` (6: empty state, create→equip→leave→remount persistence, reopen restores gear, duplicate independence, delete confirm, unreadable file named), `CodeUtilityMenu.test.tsx` entry-point guard rewritten for the sidebar entry; full suite 645/645; renderer and electron typecheck clean (the one remaining error is `archive-session.test.ts`, other work). Seen once in the web dev build: sidebar → Agents → create → equip → back → build stored under its own key. **Not performed:** native bridge round-trip (`userData/deck` files in a running Electron), packaged build, installed acceptance, and anything in C2 (seat deploy). **Theme pass (2026-10-06, owner request: match Memex and the Pioneers):** rarity borders thinned and dimmed (glow only on inspect), centre avatar and header show the build's Pioneer emblem with persona caption (coordinator hub for a draft), crew strip enlarged with persona names and the build's seat highlighted, Agents cards rebuilt around the emblem, core model and an equipped meter; identity colour is teal, rarity colour stays on items. Seen in the web dev build only; owner sighting pending. Open design notes: the backpack/stash is editor-only and not saved with a build; a build's `model` binding and `seat` are written by C2, not edited in C1.

### Acquisition — owner requirement (2026-10-06) and what is built

Owner: the catalog is 267 repositories and almost none belong on one machine; the app must show what is already here and fetch **only** what an agent has been given and loaded at least once. No bulk install, no prefetch.

**Built (read-only, desktop bridge only):** `src/lib/acquired.ts` + `useAcquired.ts`. Per item: **ready** (a configured engine serves the model by exact match, or `~/.agents/skills/<slug>/SKILL.md` exists), **not acquired**, **manual** (tools/plugins — the app cannot see whether they are installed, so it does not say), **unknown** (source unreadable or no bridge — no badge, never "not acquired"). The grid dims and dashes not-acquired items, tags each item, can hide items not on this machine, and the crest shows "N ready · M to acquire". Re-reads on window focus and after Apply writes skills. 9 tests (pure rules + view with a stubbed bridge, incl. no-bridge-claims-nothing). Not seen in a running Electron window.

**Owner decisions (2026-10-06):** (1) Apply/deploy is the trigger — equipping downloads nothing. (2) The Apply card offers a **Pull** button for an unmatched model (tag input, Ollama lane, then auto-selected and recorded). (3) Apply fetches **real skills**, not stubs. (4) Items that were acquired and are no longer found must be surfaced, with a way to choose another or give an updated URL.

**Built on top of the status layer:**
- *Skills:* `electron/skill-fetch.ts` lists a repo's SKILL.md folders at a pinned commit, then downloads only the chosen folder (caps: 60 files, 256 KB each, 2 MB total; binaries skipped and reported; every path checked to stay inside the folder). `electron/skill-install.ts` writes it behind **one** firewall question per skill folder and drops `.memex-source.json` (repo, commit, folder, time). A repo bundling several skills downloads nothing until the user ticks some; they install as `<slug>--<name>`. A repo with no SKILL.md installs nothing and says so (no stub is written any more). Unauthenticated GitHub API: a rate-limit refusal is reported with its reset time.
- *Ledger:* `AgentBuild.acquired` (validated, optional, survives edits and duplicate) records, per catalog item, where it came from: skill → repo, commit, folder; model → engine and tag. Written on a successful install, pull, or routing apply — never on a failure.
- *Missing:* an item recorded as acquired and not found is **missing**, distinct from never-acquired. The grid marks it (amber ⚠), the crest counts it, and Apply shows a **Needs attention** panel: skills offer *Reinstall from the recorded source* or *Use this source* (owner/repo or a github.com link, parsed by `src/lib/repoRef.ts`; non-GitHub hosts and `..` refused); models show where they were and use the existing pick-another / pull controls.
- Tests: skill-fetch/install 15, repoRef 3, acquired 8, ledger in deck 4, LoadoutApplyAcquire 14, builder-level 6 more; full suite 692/692. **Not performed:** a real GitHub fetch, a real Ollama pull, the firewall prompt in Electron, the packaged app, installed acceptance.

**Known limits, stated plainly:** a catalog repo id rarely equals an engine tag, so most models still need a mapping or a pull; the skill source is always GitHub `HEAD` at fetch time (the commit is recorded, not chosen); "ready" for a skill means its folder has a SKILL.md, not that the skill works; tools/plugins stay manual because nothing can see whether they are installed.

Rules inherited from the B-series, unchanged: engine-bound-only writes;
validate BEFORE set; refusals shown by file path; gateway ids never enter
routing; fixtures captured from the real generator; owner runs all git and
all memex-desktop/Memex_Core shell.

## Relationship to B-series
The Loadout tab stays as the editor until C1 folds it into the Agents section
(owner: "the current side tab intention is fine"). B4's "apply to default"
becomes ONE deploy option (seat = default/Everything-else), not the whole story.
B-series closure items still owed: 0.1.122 rebuild (More→Loadout entry +
mock fix), APPLY-section sighting, owner commit of B0–B5 paths.
