# Workflows

A **workflow** is a team's own step-by-step process: *build, then review; if the review fails, repair once and review again; otherwise ask me.* When a team has a workflow, Memex follows it exactly instead of planning the run itself.

## How a workflow runs

- Each **step** is done by one team member.
- When the member finishes, it reports an **outcome**: `pass`, `fail`, `handoff` or `blocked`.
- The workflow says where each outcome leads: another step, or an end:
  - **done**: the run completes,
  - **failed**: the run fails,
  - **needs_user**: the run stops and waits for you.
- `blocked` always comes to you unless the workflow says otherwise.
- A step can have a **visit limit**. Going past it comes back to you, so a workflow can never loop forever. A run also stops after 24 steps in total.

Every step is recorded as a work item, so you can see the path a run took, and a run that is interrupted continues from the step it was on.

## Writing one

Workflows are written in the team's YAML file (Agents > Teams shows the team; editing workflows in the app is not available yet). This is the Gauntlet's:

```yaml
loop: {kind: workflow}
workflow:
  start: build
  steps:
    - id: build
      member: builder
      on: {pass: critic, fail: critic}
    - id: critic
      member: critic
      on:
        pass: done
        fail: [{if: artifact, to: repair}, {to: needs_user}]
    - id: repair
      member: builder
      max_visits: 1
      on: {pass: recheck, fail: recheck}
    - id: recheck
      member: critic
      on: {pass: done, fail: needs_user}
```

- `member` must be one of the team's member ids.
- An outcome can branch: `[{if: artifact, to: repair}, {to: needs_user}]` tries each branch in order. `artifact` is true when the run produces files rather than just an answer.
- `loop: {kind: workflow}` is what turns the workflow on. The built-in Gauntlet team describes its workflow but keeps its own loop unless you change this.

Memex checks a workflow when it loads the team and names every problem: unknown members, steps that can't be reached, steps that can never finish, and loops without a visit limit.

## Starting a workflow team

- Edit a mode's team (for example Gauntlet) to use `loop: {kind: workflow}`; runs in that mode then follow it.
- Or start it directly: `memex run --team user:gauntlet "Add login"` (see [The memex CLI](cli-and-mcp.md)).

Contributors: the full format is in `docs/specs/AGENT_TEAM_SPEC.md` §4.1.
