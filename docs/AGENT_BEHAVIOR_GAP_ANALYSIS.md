# Agent and Sub-agent Behavior: Gap Analysis vs OpenRig

*2026-11-17. This covers **behavior and guidance** only: how agents are told to act. It excludes gaps already tracked in [OPENRIG_ALIGNMENT_PLAN.md](OPENRIG_ALIGNMENT_PLAN.md) (specs, work items, lessons storage, compaction mechanics, proof records, CLI, harnesses, workflows, watchdogs, peer policy, status labels).*

## How each system shapes behavior

**OpenRig** layers its guidance, and every layer appends to the ones before:
1. Agent `role.md`
2. Profile (skills and plugins)
3. Culture: `CULTURE-default.md`, then the rig's `CULTURE.md`
4. Rig startup
5. Pod startup
6. Member startup
7. Operator orientation

It also has on-demand context packs, seat `LEARNED.md`, and a refocusing skill.
- Each layer has a delivery hint: managed block in CLAUDE.md/AGENTS.md, skill install, or typed after boot.
- Every role.md starts with the same orientation step and then sets a short **working contract**.

**Memex** builds the main prompt from one file (`prompts/hivecode.py`) and the worker prompt from three sources:
- the role one-liners in `_ROLE_SYSTEM` (`coordination/devharness_worker.py:88`)
- the Pioneer line ("embody the spirit of…")
- the honesty clause (`devharness_worker.py:~355`)

Stuck handling is in code (`dev_harness/progress.py`) rather than in guidance. The verifier prompt is already strong: PASS/FAIL/INCONCLUSIVE, "a proposed check is not an executed check".

## Gaps

### B1 — Roles have identities, not working contracts (P0)
Worker prompts say *who* the worker is (a persona and motto) and *what* the role covers, but not the contract: the outcome it owns, what counts as done, what it must return, and what it must not do. OpenRig role files are built around exactly that. For example, the implementer must "Build the assigned complete user outcome and prove it by effect" and "Return exact candidate/evidence and uncertainty". QA must "record what was not checked".

**How to close it:**
- Rewrite each `_ROLE_SYSTEM` entry as a contract with four parts: **Owns / Done means / Returns / Never**.
- Store these as the default `guidance` of the built-in AgentSpecs, so Agent Builder can edit them.
- Keep the Pioneer persona as *style* only, placed after the contract.

### B2 — No required return shape between agents (P0)
Only the verifier has to end with a fixed format (its VERDICT line). Coders, researchers and architects return free text, so the coordinator and synthesizer have to infer what changed, what was checked and what is uncertain.

**How to close it:** give every worker a required closing block: `CHANGED`, `EVIDENCE` (tool output or file:line), `NOT CHECKED`, `UNCERTAINTY`, `NEXT/BLOCKED`.
- `executor.py` validates the block and re-prompts once if it's missing.
- The synthesizer uses `NOT CHECKED` and `UNCERTAINTY` when scoring confidence.

### B3 — No "unchecked" or evidence norm outside the verifier (P0)
OpenRig requires "Every finding backed by a file:line reference or command output" and "state what was not checked" for **all** roles. Memex's honesty clause says "cite tool results", but it doesn't make agents declare gaps. That is how coordinator syntheses end up overstating coverage.

**How to close it:**
- Add one rule to the shared worker clause and to `HIVECODE_SYSTEM_PROMPT`: "Claims need a citation; list what you didn't verify."
- Surface `NOT CHECKED` in SessionSummary.

### B4 — Approval relay and delegated authority aren't written down (P0)
OpenRig is explicit:
- "Never answer a prompt on your own and record it as theirs."
- "A yes to one prompt isn't a yes to the next."
- Never pick a "don't ask again" option the user didn't pick.
- A decision taken under a delegated class of prompts must be labelled as delegated.

Memex enforces approvals in code (the PermissionGate in `approval_service.py`), but the guidance never tells agents how to behave around approvals. A coordinator could still word a worker's approval request as though the user had already agreed. This is also a precondition for plan item 7 (external harnesses).

**How to close it:**
- Add an approval-relay rule to the coordinator and worker guidance.
- Workers that hit a gate return `BLOCKED: needs <exact decision>`. A permission prompt counts as **incomplete work**, not failure (OpenRig: "name the exact missing decision").
- The coordinator passes that request to the user verbatim.

### B5 — Coordinator guidance invites process over progress (P1)
OpenRig's orchestrator rules:
- "Idle roles are available capacity, not a reason to invent work."
- "Do not substitute process volume for product progress."
- Reviewers enter only at an authored boundary.
- Review runs **once per wave**, not per step.
- "A clean review need not manufacture findings."

Memex's fixed phases always fan out to research workers and always run Verify, even on trivial tasks, and the critics in Gauntlet have no "no findings is a valid result" permission.

**How to close it:**
- (a) Add a **light path**: the coordinator may skip Research and Verify fan-out when the task is small and say so ("Do not install a release process for a first task").
- (b) Tell critics and verifiers explicitly that "no defects found" is a valid verdict.
- (c) Use a team-level wave boundary for review instead of a per-step one.

### B6 — No refocus content and no restore-map template (P1)
G4 covers the *mechanism*. The *content* is the behavioral gap. OpenRig's refocus asks three questions:
1. What is the person actually trying to get (the outcome, not the current task)?
2. Does what you're doing right now move that?
3. What have you concluded without opening the file or running the thing?

The restore rule: "a packet pointer… or truncated extract is not a full source read."

**How to close it:**
- Ship a `refocus.md` and a restore-map template (goal in the user's words, current work item, decisions with reasons, open questions, files actually read vs only referenced).
- Inject them through `steering.py`.
- Treat "drift feels like work" as the signal: MarsRL's flat-reward detector should trigger a **refocus** before escalating to the verifier.

### B7 — Re-entry and orientation step (P1)
Every OpenRig seat starts with `rig whoami`, then resolves project → mission → slice. On re-entry it is told: "read current queue state… do not repeat a finished change or launch duplicate seats."

Memex workers start cold with only their task text. The main agent on a resumed session gets an "Active Workspace Session" section, but no instruction to check what's already done.

**How to close it:** give each worker a standard orientation preamble: the work item, its parent goal, prior attempts and their outcomes from `swarm_run_event_store`, and relevant member lessons. Add the rule: "check existing state before acting; never redo finished work."

### B8 — Messages are context, not orders, and peers can reject (P1)
OpenRig's factory culture says:
- "Orchestrator messages are context updates, not orders."
- "Reviewers have full authority to reject work."
- "Do not stall silently": name what you're waiting on, then escalate.

Memex steering (`steering.py`) injects user messages as user turns, which is correct. Coordinator-to-worker messages are framed as instructions, and worker objections have no channel.

**How to close it:**
- Let workers return `OBJECTION: <reason, evidence>` when they think a task is wrong, and have the coordinator handle it (adjust, or escalate to the user).
- Give the verifier and critic a real veto: a FAIL can't be overridden by synthesis confidence.

### B9 — Ask-vs-act heuristic is vague (P2)
Memex says "Ask only when genuinely ambiguous". OpenRig gives a procedure: "inspect the relevant code first, then ask for the one decision that changes the outcome", and "when the goal is a question… just answer it."

**How to close it:** replace the vague line in `hivecode.py` with that procedure. Add "Ask one question, and only the one whose answer changes what you do", which matches how the Memex desktop composer already works.

### B10 — Quality-over-speed framing (P2)
OpenRig: "Agents rush when they feel pressured… Take your time." Its calibration test for every piece of guidance is "Does this help the agent make a better decision faster?"

Memex's "Proceed autonomously" and its budget pressure (`capacity.py`, failure ladder) don't come with any counterweight.

**How to close it:**
- Add one line to the worker clause.
- Adopt the calibration test as a review rule for any prompt change (see B12).

### B11 — Guidance is monolithic, not layered (P2)
Main and worker guidance live in Python strings. There is no layer for **team culture** or **project guidance** (a repo's `AGENTS.md` or `CLAUDE.md` aren't systematically appended for workers), and the delivery order isn't recorded anywhere.

**How to close it:**
- Use this order: built-in role contract → AgentSpec guidance (Agent Builder) → TeamSpec culture → project `AGENTS.md`/`CLAUDE.md` → member lessons (mempalace) → scoped code context (graphify) → work item.
- Layers append and never replace. Log the composed layers and their token counts per worker, like OpenRig's `rig context profile`, so a prompt can be explained after the fact.

### B12 — No guidance hygiene (P2)
OpenRig has:
- one editable home per skill, plus a mirror check (`mirror-skills --check` in `test:repo`)
- `rig skill audit` (where each skill came from and whether it's current)
- "Last validated against code" headers on its docs
- `agent validate` and `spec preflight`

Memex has the `.agents` / `.claude` mirror split (per memory, `.agents` is the canonical one) but no automated check.

**How to close it:**
- Add a test that fails when `.claude/skills` drifts from `.agents/skills`.
- Add a guidance lint: every role contract has Owns / Done means / Returns / Never, and the required return block.
- Add golden-prompt snapshot tests for the composed worker prompt.

### B13 — Command hygiene for agents (P2, cheap)
OpenRig tells agents to run one plain command at a time, with no pipes into interpreters, no shell variables, and file tools instead of heredocs, because that cuts approval prompts and failures. This matters most on Windows. The memory notes already record that Git Bash heredocs eat backslashes.

**How to close it:** add a short "tool hygiene" section to the dev-harness tool guidance: prefer the file tools over shell writes, one command per call, and no heredocs for Windows paths.

## Priority summary

| P0 (do with phase 1) | P1 | P2 |
|---|---|---|
| B1 contracts, B2 return block, B3 evidence/unchecked, B4 approval relay | B5 light path and no invented work, B6 refocus content, B7 orientation, B8 objection and veto | B9 ask procedure, B10 quality framing, B11 layering, B12 hygiene tests, B13 command hygiene |

B1–B3 are mostly prompt changes plus a validator in `executor.py`. They are the cheapest wins and they make the work-item, proof and lesson work far easier, because every worker output becomes structured evidence.
