# Troubleshooting

## Memex opens but says the runtime isn't ready

Memex starts its runtime in the background. The first start after installing or updating can take a minute or two. If it never becomes ready, open **Settings > Built-in Memex runtime** to see its state and restart it.

## "Code needs a sandbox container"

Code runs agents in a sandbox, which needs WSL 2.

- Choose **Set up sandbox**. If WSL 2 isn't on yet, Memex asks for permission to turn it on; Windows may need a restart afterwards.
- If the sandbox was set up before but stopped, choose **Set up again**.
- The sandbox needs 64-bit Windows with WSL 2. On other systems Code isn't available.

## A Claude Code or Codex member doesn't start

- Build the harness image: **Settings > External agents > Build the harness image**.
- Save an API key for that provider in the same place.
- Check you allowed that provider when you picked it for the member. If you revoked consent, pick it again to be asked.

See [Claude Code and Codex members](external-agents.md).

## "Lessons unavailable"

Lessons live in Memex's memory service. If it isn't reachable, runs continue without lessons and agents are told to check the current state themselves. Check the memory service under **Settings > Embeddings** and **Model hosts**.

## A team I edited doesn't load

Open **Agents > Teams**: a team with problems lists them, each naming the field. Common causes:

- a member refers to an agent that doesn't exist,
- an edge points at a member that isn't in the team,
- a workflow step names an unknown member or can loop forever (add `max_visits`),
- the team needs a module that is turned off.

**Remove my changes** goes back to the built-in version. From a terminal, `memex specs validate <file>` checks a file before you install it.

## The `memex` command says Memex isn't running (exit code 2)

The CLI talks to the running app. Start Memex, check **Settings > CLI and MCP bridge** is on, and run `memex status`. If the key was rotated, run `memex auth login <new key>`.

## A run shows "Status unknown"

The run stopped sending updates. It may still be working (a long model call) or may have stopped. Wait a little, then open the run's details; you can stop it and start again. A watchdog can nudge quiet runs automatically (see [Runs, review and judgment](runs-and-review.md)).

## Reporting a problem

Open an issue on the project's GitHub with what you did, what you expected, and what happened. **Ctrl+Shift+E** exports the conversation, which helps.
