/**
 * `memex mcp`: an MCP server on stdio that proxies to the running Memex through the CLI bridge (plan I3).
 *
 * - Newline-delimited JSON-RPC 2.0 on stdin/stdout (the MCP stdio transport). Logs go to stderr only.
 * - The handshake always succeeds. When Memex isn't running, a tool call returns an error result saying so;
 *   nothing is ever started (no app, no harness, no `python -m mcp.stdio`).
 * - Tools: run start/status/abort, steer, queue list/show, expert list/consult, and `memex_swarm` as an alias of
 *   run start for clients configured with the old tool names.
 * - The runtime's own low-level MCP tools (hive.fs.*, hive.terminal.*) are deliberately not proxied: the bridge
 *   gives outside agents run control, not raw filesystem or terminal access.
 */
import { createInterface } from "node:readline";
import { CliError, call } from "./lib.mjs";

export const PROTOCOL_VERSION = "2024-11-05";
const enc = encodeURIComponent;

const str = (description) => ({ type: "string", description });
const obj = (properties, required = []) => ({ type: "object", properties, required });

export const TOOLS = [
  { name: "memex_run_start", description: "Start a task in Memex (runs the Code team, or a team whose loop is a workflow). Returns the run id to check with memex_run_status.",
    inputSchema: obj({ goal: str("What to do, in plain words"), team: str("Team spec; only core:code is supported for direct tasks") }, ["goal"]),
    run: (a) => call("POST", "/v1/tasks", { prompt: a.goal, ...(a.team ? { team: a.team } : {}) }) },
  { name: "memex_swarm", description: "Alias of memex_run_start, for clients configured with the old memex_swarm tool. Starts a Memex Code task.",
    inputSchema: obj({ prompt: str("What to build or do") }, ["prompt"]),
    run: (a) => call("POST", "/v1/tasks", { prompt: a.prompt }) },
  { name: "memex_run_status", description: "A run's status and workers, or recent runs when no run_id is given.",
    inputSchema: obj({ run_id: str("Run id, e.g. coord-...") }),
    run: (a) => a.run_id ? call("GET", `/v1/tasks/${enc(a.run_id)}`) : call("GET", "/v1/tasks") },
  { name: "memex_steer", description: "Send a steering message to a running task.",
    inputSchema: obj({ run_id: str("Run id"), message: str("What the task should do differently") }, ["run_id", "message"]),
    run: async (a) => {
      const out = await call("GET", `/v1/tasks/${enc(a.run_id)}`);
      const session = out?.run?.session_id;
      if (!session) throw new CliError(`${a.run_id} has no live session to steer.`);
      return call("POST", "/api/v1/dev/steer", { session_id: session, message: a.message });
    } },
  { name: "memex_run_abort", description: "Stop a queued or running task.",
    inputSchema: obj({ run_id: str("Run id") }, ["run_id"]),
    run: (a) => call("POST", `/v1/tasks/${enc(a.run_id)}/stop`, {}) },
  { name: "memex_queue_list", description: "Queued and running tasks.",
    inputSchema: obj({}),
    run: async () => {
      const out = await call("GET", "/v1/tasks");
      const active = new Set(["queued", "running", "pending", "needs_input", "awaiting_judgment"]);
      return { runs: (out?.runs ?? []).filter((r) => active.has(r.status)) };
    } },
  { name: "memex_queue_show", description: "One queued or running task.",
    inputSchema: obj({ run_id: str("Run id") }, ["run_id"]),
    run: (a) => call("GET", `/v1/tasks/${enc(a.run_id)}`) },
  { name: "memex_experts", description: "The domain experts Memex has, with their domains and charters.",
    inputSchema: obj({}),
    run: () => call("GET", "/api/v1/experts") },
  { name: "memex_consult_expert", description: "Ask a Memex domain expert. It answers ASSESSMENT / GUIDANCE / REFERENCES / RISKS / CONFIDENCE / OUTSIDE MY DOMAIN, or asks one clarifying question first (answer with consult_id and answer).",
    inputSchema: obj({ expert: str("Expert id or domain"), question: str("The question"), context_refs: { type: "array", items: { type: "string" } },
                       consult_id: str("To answer a clarifying question"), answer: str("Your answer to it") }),
    run: (a) => call("POST", "/api/v1/experts/consult", a) },
];

function ok(id, result) { return { jsonrpc: "2.0", id, result }; }
function fail(id, code, message) { return { jsonrpc: "2.0", id, error: { code, message } }; }

/** Handle one JSON-RPC message. Returns the response, or null for a notification. */
export async function handle(msg, { version = "dev" } = {}) {
  const { id, method, params } = msg ?? {};
  const isNotification = id === undefined || id === null;
  switch (method) {
    case "initialize":
      return ok(id, { protocolVersion: params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } },
                      serverInfo: { name: "memex", version },
                      instructions: "Controls a running Memex Desktop. Memex is never started by this server; if it isn't running, tools say so." });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool ${params?.name}`);
      const args = params?.arguments ?? {};
      for (const key of tool.inputSchema.required) {
        if (!String(args[key] ?? "").trim()) return ok(id, { isError: true, content: [{ type: "text", text: `Missing ${key}.` }] });
      }
      try {
        const data = await tool.run(args);
        const text = typeof data?.result === "string" ? data.result : JSON.stringify(data, null, 2);
        return ok(id, { content: [{ type: "text", text }], structuredContent: data && typeof data === "object" ? data : undefined });
      } catch (e) {
        const message = e instanceof CliError ? e.message : `Unexpected error: ${e?.message || e}`;
        return ok(id, { isError: true, content: [{ type: "text", text: message }] });
      }
    }
    default:
      return isNotification ? null : fail(id, -32601, `Method not found: ${method}`);
  }
}

export async function serve({ input = process.stdin, output = process.stdout, version } = {}) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const pending = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(JSON.stringify(fail(null, -32700, "Parse error")) + "\n"); continue; }
    const work = handle(msg, { version }).then((res) => { if (res) output.write(JSON.stringify(res) + "\n"); });
    pending.push(work);
  }
  await Promise.all(pending);
}
