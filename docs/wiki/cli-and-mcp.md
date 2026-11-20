# The memex CLI and MCP server

The `memex` command talks to the Memex app that's already running on your computer. Use it to start and watch runs from a terminal, from scripts, or from Claude Code through MCP.

## Get the command

The installer doesn't add `memex` to your PATH yet. It runs from a checkout of the Memex repository with a current Node.js:

```
git clone https://github.com/Misterobots/memex-desktop
cd memex-desktop
npm link        # once; gives you a `memex` command
```

Without `npm link`, use `node bin/memex.js <command>` from the checkout.

## Set up

1. In Memex, open **Settings > CLI and MCP bridge** and choose **Turn on and create key**. The bridge listens only on this computer (`127.0.0.1`) with its own key. **Rotate key** replaces it; **Turn off and revoke key** stops it.
2. Copy the key and save it for the CLI:

   ```
   memex auth login <key>
   ```

   On Windows the key is stored encrypted in `~/.memex/cli-key`.
3. Check it works: `memex status`.

The CLI needs the app to be running. If it isn't, commands exit with code **2** and say so.

## Commands

| Command | What it does |
|---|---|
| `memex status` | Is Memex running, and may the CLI use it? |
| `memex auth login [key]` / `memex auth logout` | Save or forget the CLI key. |
| `memex run [--team <ref>] "<goal>"` | Start a task. Uses the Code team unless you pass a team; `--team` accepts the Code team, your edit of it, or any team with a [workflow](workflows.md). |
| `memex runs ls` | Recent runs. |
| `memex runs show <id>` | One run's status and result. |
| `memex runs steer <id> "<message>"` | Send a running task a correction. |
| `memex runs abort <id>` | Stop a run. |
| `memex queue ls` / `memex queue show <id>` | Queued and running tasks. |
| `memex specs ls` | Agent and team specs, and whether they load. |
| `memex specs validate <file>` | Check a spec file before you install it. |
| `memex proof ls <run>` | A run's result candidates. |
| `memex proof judge <proof> accept\|reject [--note "<why>"]` | Accept or reject a result. |
| `memex mcp` | Run the MCP server on stdio (below). |

Add `--json` to any command for machine-readable output.

## Using Memex from Claude Code (MCP)

`memex mcp` is an MCP server. Add it to Claude Code's config (`~/.claude.json`):

```json
{
  "mcpServers": {
    "memex": { "command": "node", "args": ["<path to memex>/bin/memex.js", "mcp"] }
  }
}
```

It offers these tools:

| Tool | What it does |
|---|---|
| `memex_run_start` | Start a task (same as `memex run`). `memex_swarm` is an alias. |
| `memex_run_status` | A run's status. |
| `memex_steer` | Send a running task a correction. |
| `memex_run_abort` | Stop a run. |
| `memex_queue_list`, `memex_queue_show` | The task queue. |
| `memex_experts` | List [domain experts](experts.md). |
| `memex_consult_expert` | Ask an expert a question. |
