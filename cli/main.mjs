/**
 * `memex` — command line access to a running Memex (plan I2). Never starts the app.
 *
 *   memex status                              is Memex running, and is the CLI allowed in
 *   memex auth login [key]                    save the CLI key from Settings (reads stdin when no key given)
 *   memex auth logout                         forget it
 *   memex run [--team <spec>] "<goal>"        start a task (Code team, or a workflow team)
 *   memex runs ls | show <id> | steer <id> "<message>" | abort <id>
 *   memex queue ls | show <id>                queued and running tasks
 *   memex specs ls | validate <file>
 *   memex proof ls <run> | judge <proof> accept|reject [--note "<why>"]
 *   memex mcp                                 MCP server on stdio (plan I3)
 *
 * Add --json to any command for machine-readable output. Exit codes: 0 ok, 1 error, 2 Memex is not running.
 */
import { readFileSync } from "node:fs";
import { CliError, EXIT_ERROR, EXIT_NOT_RUNNING, EXIT_OK, call, discover, forgetKey, saveKey } from "./lib.mjs";

const USAGE = `Usage: memex <command> [--json]

  status                                   Is Memex running, and may the CLI use it?
  auth login [key] | auth logout           Save or forget the CLI key (from Settings > CLI and MCP bridge)
  run [--team <spec>] "<goal>"             Start a task (Code team, or a workflow team)
  runs ls | show <id> | steer <id> "<msg>" | abort <id>
  queue ls | show <id>                     Queued and running tasks
  specs ls | validate <file>               Agent and team specs
  proof ls <run> | judge <proof> accept|reject [--note "<why>"]
  mcp                                      Run the MCP server on stdio

Exit codes: 0 ok, 1 error, 2 Memex is not running. Memex is never started by this command.`;

export function parseArgs(argv) {
  const out = { _: [], json: false, team: undefined, note: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--team") out.team = argv[++i];
    else if (a === "--note") out.note = argv[++i];
    else if (a.startsWith("--team=")) out.team = a.slice(7);
    else if (a.startsWith("--note=")) out.note = a.slice(7);
    else out._.push(a);
  }
  return out;
}

const ACTIVE = new Set(["queued", "running", "pending", "needs_input", "awaiting_judgment"]);
const enc = encodeURIComponent;

function need(value, what) {
  if (!value || !String(value).trim()) throw new CliError(`Missing ${what}.\n\n${USAGE}`);
  return String(value).trim();
}

function when(ts) {
  const n = Number(ts);
  return n ? new Date(n * 1000).toISOString().replace("T", " ").slice(0, 16) : "";
}

function runRow(r) {
  return { id: r.coordination_id, status: r.status, title: r.title || "", started: when(r.started_at), ended: when(r.ended_at), error: r.error || null };
}

function table(rows, cols) {
  if (!rows.length) return "(none)";
  const width = cols.map((c) => Math.min(60, Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length))));
  const line = (vals) => vals.map((v, i) => String(v ?? "").slice(0, 60).padEnd(width[i])).join("  ").trimEnd();
  return [line(cols.map((c) => c.toUpperCase())), ...rows.map((r) => line(cols.map((c) => r[c])))].join("\n");
}

/** Run one command. Returns {code, data, text}: `data` is the --json payload, `text` the human output. */
export async function run(argv, opts = {}) {
  const args = parseArgs(argv);
  const [cmd, sub, a1, a2] = args._;
  if (!cmd || args.help) return { code: cmd || args.help ? EXIT_OK : EXIT_ERROR, data: { usage: USAGE }, text: USAGE };
  const req = (m, p, b) => call(m, p, b, opts);

  switch (cmd) {
    case "status": {
      const lock = discover(opts.env, opts.isAlive);
      const s = await req("GET", "/v1/bridge/status");
      const data = { running: true, version: s?.version ?? lock.version, harness: s?.harness ?? "unknown", bridge: lock.url, lock: lock.path };
      return { code: EXIT_OK, data, text: `Memex ${data.version} is running (runtime ${data.harness}). Bridge ${data.bridge}.` };
    }
    case "auth": {
      if (sub === "logout") {
        const removed = forgetKey(opts.env);
        return { code: EXIT_OK, data: { removed }, text: removed ? "CLI key forgotten." : "No CLI key was saved." };
      }
      if (sub === "login") {
        const key = (a1 ?? (opts.stdin ?? readFileSync(0, "utf8"))).trim();
        if (!/^[A-Za-z0-9_-]{32,}$/.test(key)) throw new CliError("That doesn't look like a CLI key. Copy it from Settings > CLI and MCP bridge.");
        const path = saveKey(key, opts.env);
        return { code: EXIT_OK, data: { saved: true, path }, text: `CLI key saved (${path}).` };
      }
      throw new CliError(`Unknown auth command.\n\n${USAGE}`);
    }
    case "run": {
      const goal = need([sub, a1, a2].filter(Boolean).join(" "), "a goal");
      const out = await req("POST", "/v1/tasks", { prompt: goal, ...(args.team ? { team: args.team } : {}) });
      const data = { id: out?.coordination_id ?? null, status: out?.status ?? "accepted", team: args.team ?? "core:code" };
      return { code: EXIT_OK, data, text: `Started ${data.id} (${data.status}).` };
    }
    case "runs":
    case "queue": {
      if (sub === "ls" || !sub) {
        const out = await req("GET", "/v1/tasks");
        let rows = (out?.runs ?? []).map(runRow);
        if (cmd === "queue") rows = rows.filter((r) => ACTIVE.has(r.status));
        return { code: EXIT_OK, data: { runs: rows }, text: table(rows, ["id", "status", "started", "title"]) };
      }
      const id = need(a1, "a run id");
      if (sub === "show") {
        const out = await req("GET", `/v1/tasks/${enc(id)}`);
        const workers = (out?.workers ?? []).map((w) => ({ id: w.worker_id, role: w.role, state: w.state }));
        const data = { run: runRow(out?.run ?? {}), workers };
        const r = data.run;
        return { code: EXIT_OK, data, text: [`${r.id}  ${r.status}  ${r.title}`, r.error ? `error: ${r.error}` : "", table(workers, ["id", "role", "state"])].filter(Boolean).join("\n") };
      }
      if (cmd === "runs" && sub === "abort") {
        const out = await req("POST", `/v1/tasks/${enc(id)}/stop`, {});
        const status = out?.run?.status ?? out?.status ?? "stopping";
        return { code: EXIT_OK, data: { id, status }, text: `${id}: ${status}.` };
      }
      if (cmd === "runs" && sub === "steer") {
        const message = need(a2, "a steering message");
        const out = await req("GET", `/v1/tasks/${enc(id)}`);
        const session = out?.run?.session_id;
        if (!session) throw new CliError(`${id} has no live session to steer.`);
        await req("POST", "/api/v1/dev/steer", { session_id: session, message });
        return { code: EXIT_OK, data: { id, steered: true }, text: `Sent to ${id}.` };
      }
      throw new CliError(`Unknown ${cmd} command.\n\n${USAGE}`);
    }
    case "specs": {
      if (sub === "ls" || !sub) {
        const out = await req("GET", "/api/v1/specs");
        const rows = [...(out?.agents ?? []).map((a) => ({ ref: a.ref, type: a.kind || "agent", name: a.name, ok: a.issues?.length ? "problems" : "ok" })),
                      ...(out?.teams ?? []).map((t) => ({ ref: t.ref, type: "team", name: t.name, ok: t.issues?.length ? "problems" : "ok" }))];
        return { code: EXIT_OK, data: { specs: rows, load_errors: out?.load_errors ?? [] }, text: table(rows, ["ref", "type", "name", "ok"]) };
      }
      if (sub === "validate") {
        const file = need(a1, "a spec file");
        let text;
        try { text = readFileSync(file, "utf8"); } catch (e) { throw new CliError(`Can't read ${file}: ${e.message}`); }
        const out = await req("POST", "/api/v1/specs/validate", { text });
        const issues = out?.issues ?? [];
        return { code: issues.length ? EXIT_ERROR : EXIT_OK, data: { file, kind: out?.kind ?? null, valid: !issues.length, issues },
                 text: issues.length ? `${file} would not load:\n${issues.map((i) => `  - ${i}`).join("\n")}` : `${file} is a valid ${String(out?.kind ?? "spec").replace(/s$/, "")} spec.` };
      }
      throw new CliError(`Unknown specs command.\n\n${USAGE}`);
    }
    case "proof": {
      if (sub === "ls") {
        const id = need(a1, "a run id");
        const out = await req("GET", `/api/v1/work-items/runs/${enc(id)}/proofs`);
        const rows = (out?.proofs ?? []).map((p) => ({ id: p.proof_id, by: p.created_by, verdict: p.verdict, acceptance: p.acceptance }));
        return { code: EXIT_OK, data: { run: id, proofs: rows }, text: table(rows, ["id", "by", "verdict", "acceptance"]) };
      }
      if (sub === "judge") {
        const id = need(a1, "a proof id");
        const verdict = need(a2, "accept or reject");
        if (verdict !== "accept" && verdict !== "reject") throw new CliError("The verdict must be accept or reject.");
        const out = await req("POST", `/api/v1/work-items/proofs/${enc(id)}/judgment`, { verdict, ...(args.note ? { evidence: args.note } : {}) });
        const data = { proof: id, verdict, run_status: out?.run_status ?? null };
        return { code: EXIT_OK, data, text: `${verdict === "accept" ? "Accepted" : "Rejected"} ${id}; the run is now ${data.run_status}.` };
      }
      throw new CliError(`Unknown proof command.\n\n${USAGE}`);
    }
    default:
      throw new CliError(`Unknown command "${cmd}".\n\n${USAGE}`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args._[0] === "mcp") {
    const { serve } = await import("./mcp.mjs");
    await serve();
    return;
  }
  try {
    const { code, data, text } = await run(argv);
    process.stdout.write((args.json ? JSON.stringify(data, null, 2) : text) + "\n");
    process.exitCode = code;
  } catch (e) {
    const code = e instanceof CliError ? e.code : EXIT_ERROR;
    const message = e instanceof CliError ? e.message : `Unexpected error: ${e?.stack || e}`;
    if (args.json) process.stdout.write(JSON.stringify({ error: message, exit_code: code }, null, 2) + "\n");
    else process.stderr.write(message + "\n");
    process.exitCode = code === EXIT_NOT_RUNNING ? EXIT_NOT_RUNNING : code;
  }
}
