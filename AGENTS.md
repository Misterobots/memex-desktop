# Desktop agent working agreement

These instructions apply to Codex agents working in this repository, including Luna and Terra. They govern implementation and reporting; they do not change Memex runtime agents.

## Preserve the approved assignment

- Read the current plan and its acceptance ledger before editing. For Code-mode work, use `MEMEX_CODE_QOL_PLAN.md`.
- Carry out the entire authorized scope. Send concise milestone updates and continue; a commit, test run, or progress update is not a reason to stop. Reuse approval already given in the conversation.
- Do not silently shrink a requirement, replace the requested interaction with an easier one, or defer required work as optional polish. Record dependencies and concrete blockers; continue independent authorized work.
- Keep the original milestone IDs. Small patches are progress within a milestone, not newly completed milestones.
- Preserve unrelated work and user terminology. Do not touch SaltMedia. Backend/service/release actions require authority within the current assignment; an API gap must remain visible rather than being hidden by a UI change.

## Completion requires acceptance evidence

- Before implementing an item, record its expected user behavior, acceptance checks, dependencies, and required evidence in the plan or linked ledger. Reuse existing criteria rather than rewriting them to match the patch.
- Track implementation, verification, packaging, and installed acceptance separately. A clean working tree means only that tracked changes are committed. A successful build proves compilation/packaging, not correct behavior.
- Mark an item verified only when every required acceptance check passes. Partial implementation, missing evidence, and blocked checks remain open. Do not invent a pass from a similar test or an earlier version.
- For UI defects, reproduce the reported interaction and compare against the user's reference. Exercise relevant window sizes, scaling, panel combinations, and navigation. Verify the actual desktop build for desktop-specific acceptance. DOM tests and browser previews alone do not prove packaged Electron behavior.
- Record the tested commit or working diff, application version, environment, checks and results, and evidence paths. For packaged checks also record the artifact hash and executable/bundle identity. A process start time or installer timestamp alone does not establish its loaded version.
- Changes to behavior covered by evidence make that evidence stale until relevant checks are rerun. Run checks proportional to the change; avoid repeating unrelated suites merely to increase the reported test count.
- If native inspection is unavailable, state the exact capability limitation and leave native visual acceptance pending. Never claim to have seen the user's screen when only source, logs, or metadata were inspected.

## Review and handoff

- Before declaring completion, review the final result against the original request, every acceptance criterion, and the user's screenshots. Inspect actual changed code and relevant behavior; test totals and diff statistics are not a code review.
- Record unresolved findings and missing checks with their consequence. Do not describe the review as clean while required acceptance remains pending.
- Use an independent reviewer when authorized and useful for substantial changes. Reviewers use the original contract and evidence, reproduce critical checks, and return failed items to implementation. A larger model is not a mandatory approval gate.
- Persist a compact handoff in the plan: original objective, milestone/item status, evidence, failures/blockers, relevant commits/files, and next action. Do not store credentials or copy unrelated user data into evidence.
- Every completion/check-in report states: implemented scope; verified scope and method; remaining criteria/blockers; commit; packaged version; installed acceptance. Use “not performed” where applicable. Never use “done,” “fixed,” or “reviewed successfully” to imply acceptance beyond the evidence.
- PR checklist (calibration test): for every prompt, rule or guidance change, ask "does this help the agent make a better decision faster?" Keep it only if the answer is yes; quality beats speed, but added text that does not change a decision is cost, not quality.
- Do not produce repeated installers as substitutes for acceptance testing. Package and qualify the requested behavior before claiming a release resolves it. Continue remaining authorized work after intermediate check-ins.

## Retired Memex service tools

- The former Memex agent-service backend, including `mcp__memex__memex_swarm` and `mcp__memex__memex_perspectives`, was scrapped for the Memex harness. These service tools and their question/answer handoff protocol are retired; do not attempt to discover or invoke them for repository work.
- Use the available local harness, repository tools, and normal project workflows to build, test, research, and review. State a concrete capability blocker only when the required current capability is actually unavailable.
- For an explicit `/graphify` request, read and follow the available graphify skill first.

## Agent flow routing

- Bulk, generative, or sweep-style work routes through the five flows in `.agents/skills/`: `flow-blockout`, `flow-batch-edit`, `flow-audit`, `flow-scaffold`, `flow-variants`. Read `.agents/skills/agent-flows/SKILL.md` first — it carries the selection gate and the disambiguation rules. `.agents/skills` is the canonical, vendor-neutral copy; `.claude/skills` is an uncommitted mirror kept for tools that read only their own directory, so edits belong in `.agents/skills`.
- Route only when the target set is enumerable by a rule, the operation is identical per item, and success is verifiable without visual judgment. Otherwise handle the request directly; a flow applied to a judgment task hides the judgment rather than making it.
- Flows are skill definitions, not a runtime feature. The suggested Memex mode in each skill is composer guidance over existing `MemexMode` values; the agent runtime has no flow concept and no new mode flags were introduced.
- Mutating flows (`flow-batch-edit`, `flow-variants`) state their rollback before the first write. `flow-audit` never writes; if a sweep starts fixing what it found, it has become a batch edit and takes that flow's discipline.
