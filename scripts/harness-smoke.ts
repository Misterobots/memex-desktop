/**
 * Runs the supervisor against the real harness and checks, with real processes, what the unit tests can only fake.
 *
 *   MEMEX_SMOKE_PYTHON=<python with the harness packages> npx esbuild scripts/harness-smoke.ts --bundle --platform=node --outfile=%TEMP%/smoke.cjs && node %TEMP%/smoke.cjs
 *
 * It uses a temporary data folder, and stops everything it started.
 */
import { spawn } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { request } from "http";
import { tmpdir } from "os";
import { join } from "path";
import { buildHarnessEnv } from "../electron/harness-env";
import { HarnessSupervisor } from "../electron/harness-supervisor";
import { isAlive, killTree, nodeDeps } from "../electron/harness-supervisor-node";

const python = process.env.MEMEX_SMOKE_PYTHON;
if (!python) { console.error("set MEMEX_SMOKE_PYTHON to a Python that has the harness's packages"); process.exit(2); }
const root = process.env.MEMEX_SMOKE_ROOT ?? mkdtempSync(join(tmpdir(), "memex-smoke-"));
const agentsDir = join(process.cwd(), "runtime", "agents");           // run from the repository root
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); if (!ok) failures += 1; };
const make = (detached = false) => new HarnessSupervisor({
  python, agentsDir, dataDir: join(root, "run"),
  env: buildHarnessEnv({ agentRuntime: "", mempalace: "" }, { dataDir: join(root, "data"), memoryDir: join(root, "memory"), modelsDir: join(root, "models"), tokenEncryptionKey: "k".repeat(44) }),
  parentEnv: process.env, startTimeoutMs: 90_000, backoffMs: [500],
}, (() => {
  const deps = nodeDeps(join(root, "logs", "harness.log"));
  // detached: the harness is not tied to the app's lifetime (this is what an orphan is; also what a supervisor on a platform without job objects leaves behind)
  if (detached) deps.spawn = (command, args, options) => spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, detached: true, stdio: "ignore" });
  return deps;
})());
/** A raw request, because fetch refuses to send a custom Host header. */
const rawGet = (url: string, headers: Record<string, string>) => new Promise<{ status: number }>((resolve, reject) => {
  const u = new URL(url);
  const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: "GET", headers }, (res) => { res.resume(); resolve({ status: res.statusCode ?? 0 }); });
  req.on("error", reject); req.setTimeout(5_000, () => req.destroy(new Error("timeout"))); req.end();
});
const get = async (url: string, headers: Record<string, string> = {}) => { const r = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) }); return { status: r.status, marker: r.headers.get("x-memex-harness"), text: await r.text() }; };

/** Starts an app-like process that runs the harness, waits until it reports, then kills that process hard (not its children). */
async function holdAndKill(mode: string) {
  const holder = spawn(process.execPath, [__filename, mode], { env: { ...process.env, MEMEX_SMOKE_ROOT: root }, stdio: ["ignore", "pipe", "inherit"] });
  const held = await new Promise<{ appPid: number; harnessPid: number }>((resolve, reject) => {
    let buf = "";
    holder.stdout!.on("data", (d) => { buf += String(d); const m = buf.match(/HELD (\d+) (\d+)/); if (m) resolve({ appPid: Number(m[1]), harnessPid: Number(m[2]) }); });
    holder.on("exit", () => reject(new Error("the holding process exited early")));
    setTimeout(() => reject(new Error("the holding process never reported")), 120_000);
  });
  holder.removeAllListeners("exit");
  process.kill(held.appPid, "SIGKILL");
  return held;
}

async function main() {
  const t0 = Date.now();
  const sup = make();
  const status = await sup.start();
  check("starts and answers", status.state === "ready", `${((Date.now() - t0) / 1000).toFixed(1)} s, ${status.baseUrl}`);
  if (status.state !== "ready") { console.log(status.lastError, status.logTail.slice(-8)); return; }
  const { baseUrl, secret } = sup.connection()!;

  const bare = await get(`${baseUrl}/memory/health`);
  check("a request with no secret is refused, and the refusal identifies a Memex harness", bare.status === 401 && bare.marker === "1");
  const wrong = await get(`${baseUrl}/memory/health`, { Authorization: "Bearer " + "z".repeat(43) });
  check("a wrong secret is refused", wrong.status === 401);
  const rebind = await rawGet(`${baseUrl}/memory/health`, { Authorization: `Bearer ${secret}`, Host: "evil.example" });
  check("a foreign Host header is refused even with the secret", rebind.status === 403, `status ${rebind.status}`);
  const ok = await get(`${baseUrl}/memory/health`, sup.headersFor(`${baseUrl}/memory/health`)!);
  check("the app's own request, with the secret from headersFor, succeeds", ok.status === 200 && JSON.parse(ok.text).status === "ok");

  const pid = sup.status().pid!;
  await killTree(pid);                                                           // the harness dies behind the supervisor's back
  const t1 = Date.now();
  while (Date.now() - t1 < 60_000 && !(sup.status().state === "ready" && sup.status().pid !== pid)) await new Promise((r) => setTimeout(r, 250));
  const after = sup.connection();
  check("a crashed harness is restarted on the same port with a new secret", sup.status().state === "ready" && !!after && after.baseUrl === baseUrl && after.secret !== secret,
        `restarts ${sup.status().restarts}`);
  const old = await get(`${baseUrl}/memory/health`, { Authorization: `Bearer ${secret}` });
  check("the old secret no longer works", old.status === 401);

  await sup.stop();

  // the app is killed hard. Normal case: on Windows Node ties children to the app with a job object, so the OS ends the harness too.
  const normal = await holdAndKill("--hold");
  await new Promise((r) => setTimeout(r, 1_500));
  console.log(`INFO  with the normal spawn, ${isAlive(normal.harnessPid) ? "the harness survived the app (it will be cleaned up on the next start)" : "the operating system ended the harness together with the app"} (${process.platform})`);
  if (process.platform === "win32") check("on Windows a hard-killed app does not leave its harness running", !isAlive(normal.harnessPid));
  if (isAlive(normal.harnessPid)) await killTree(normal.harnessPid);

  // the case orphan cleanup exists for: a harness that outlives the app
  const held = await holdAndKill("--hold-detached");
  await new Promise((r) => setTimeout(r, 500));
  check("a detached harness does survive the app being killed (the situation to clean up)", isAlive(held.harnessPid), `pid ${held.harnessPid}`);

  const second = make();
  const s2 = await second.start();
  check("the next start finds the leftover harness and stops it first", s2.state === "ready" && !isAlive(held.harnessPid), `old pid alive=${isAlive(held.harnessPid)}`);
  const newPid = second.status().pid!, newUrl = second.status().baseUrl!;
  await second.stop();
  check("stop() ends the process", !isAlive(newPid));
  const gone = await get(`${newUrl}/memory/health`).catch(() => null);
  check("and its port is closed", gone === null);
}

if (process.argv.includes("--hold") || process.argv.includes("--hold-detached")) {
  const holdSup = make(process.argv.includes("--hold-detached"));
  holdSup.start().then((s) => {
    if (s.state !== "ready") { console.error("hold: failed", s.lastError); process.exit(3); }
    console.log(`HELD ${process.pid} ${holdSup.status().pid}`);
    setInterval(() => {}, 1 << 30);                                             // stay alive until killed
  });
} else {
main().catch((e) => { console.error(e); failures += 1; }).finally(() => {
  try { rmSync(root, { recursive: true, force: true }); } catch { /* in use */ }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
});
}
