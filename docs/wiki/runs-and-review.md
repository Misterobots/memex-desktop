# Runs, review and judgment

A **run** is one task handed to a team: from your message to a result you accept or reject.

## Watching a run

Each agent in the run shows as a card with its role, model and what it's doing now. Open **Reasoning and activity** on a message to see the steps behind it.

Memex reports a run's state honestly:

- If a run stops sending updates for a while, it shows **Status unknown** rather than guessing "idle" or "done".
- An agent that was cancelled after finishing some of its actions is marked **partial**, not failed and not done.
- A run that ended without reporting a final state says **Ended without a final status**.

Every state change carries a reason, which you can see in the run's details.

You can **steer** a running task (send it a correction) or **stop** it at any time.

## Work items

Behind the cards, a run's work is a list of **work items**: who has each piece, whether it's waiting on something, and how it ended. Every item ends with a short return block: what changed, the evidence, what wasn't checked, how sure the agent is, and what comes next. If Memex restarts during a run, items that were in progress are picked up again.

## Review

**Review** (Code sidebar) shows the project's uncommitted changes. Use **Review this file** or **Review all changes with AI** for a second opinion before you accept anything.

## Accepting the result

When the verifier passes a run, the result is a **candidate**, not finished work. You decide:

- **Accept**: the result is done.
- **Reject**: say why; the run is recorded as rejected.

A team can instead let a **judge agent** decide (Agents > Teams > Culture and limits). If the judge can't decide, the result comes back to you. Memex never accepts its own work automatically.

## Watchdogs

Watchdogs are rules attached to a run that notice it going quiet or getting too long, and nudge it:

- **Triggers:** every N seconds; the run's context grew past a size; or a work item hasn't moved for N minutes.
- **Actions:** ask the run its refocus questions, send it a message, or just record a ping.

Each trigger fires once per occasion, not on every check, and watchdogs survive a restart. They switch off when the run ends. You can see them and their firings on the Watchdogs page of the runtime's operations dashboard.
