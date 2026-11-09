/**
 * Runs the Python harness as a child process the app owns.
 *
 * What it does: picks a free loopback port and a random secret for this launch, starts the harness with the environment
 * from `buildHarnessEnv`, waits until it answers (using the secret), keeps it running (restarting with a growing delay
 * if it dies, and giving up if it will not stay up), and stops it, and anything it started, when the app quits. It also
 * finds and stops a harness left behind by an earlier crash of the app.
 *
 * The secret never leaves this process except in two places: the child's environment, and the Authorization header the
 * main process adds to requests for the harness's own address (`headersFor`). The renderer never sees it, and the child's
 * output is scrubbed of it before it is logged.
 *
 * Pure on purpose: everything that touches the operating system (spawning, files, ports, the network, timers, killing a
 * process tree) arrives through `SupervisorDeps`, the same way `deck-store.ts` takes its file system. That makes the
 * restart and failure behaviour testable without a real process; `harness-supervisor-node.ts` supplies the real ones.
 */

export type HarnessState = "stopped" | "starting" | "ready" | "restarting" | "failed" | "stopping";

export interface HarnessStatus {
  state: HarnessState;
  /** `http://127.0.0.1:<port>` while a child exists; the same port is reused on restart when it is free. */
  baseUrl: string | null;
  pid: number | null;
  /** Restarts since `start()`. */
  restarts: number;
  startedAt: number | null;
  /** Why it is not running, in words a person can act on. */
  lastError: string | null;
  /** The last lines the harness printed, with the secret removed. */
  logTail: string[];
}

export interface ChildLike {
  pid?: number;
  stdout?: { on(event: "data", cb: (chunk: Buffer | string) => void): unknown } | null;
  stderr?: { on(event: "data", cb: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "exit", cb: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
}

export interface SupervisorDeps {
  spawn(command: string, args: string[], options: { cwd: string; env: Record<string, string> }): ChildLike;
  fetch(url: string, init?: { headers?: Record<string, string> }): Promise<{ status: number; headers: { get(name: string): string | null } }>;
  pickPort(preferred?: number): Promise<number>;
  randomSecret(): string;
  killTree(pid: number): Promise<void>;
  isAlive(pid: number): boolean;
  readFile(path: string): string | null;
  writeFile(path: string, text: string): void;
  removeFile(path: string): void;
  appendLog(text: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface HarnessConfig {
  /** The Python interpreter. */
  python: string;
  /** Folder that holds `main.py` (the harness is started from here). */
  agentsDir: string;
  /** Folder for the pid file; the log file path is `logFile`. */
  dataDir: string;
  /** Environment for the harness from `buildHarnessEnv` (addresses, data folders, the model name, ...). */
  env: Record<string, string>;
  /** The app's own environment, from which only a short allow-list is passed on. */
  parentEnv: Record<string, string | undefined>;
  platform?: string;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** Give up after this many failed runs inside `failureWindowMs`. */
  maxFailures?: number;
  failureWindowMs?: number;
  /** A run that stayed up this long counts as healthy: the failure count starts again. */
  stableAfterMs?: number;
  backoffMs?: number[];
  /** Replaces how the process is launched (tests; or a packaged runtime with its own entry). */
  launch?: (port: number) => { command: string; args: string[]; cwd: string };
  onStatus?: (status: HarnessStatus) => void;
}

/** The harness and the commands its agents run do not get the app's whole environment. */
const ENV_ALLOW = [
  "PATH", "PATHEXT", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "HOMEDRIVE", "HOMEPATH", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
  "HOME", "LANG", "LC_ALL", "TZ", "USER", "LOGNAME", "SHELL",
];

export function childEnvironment(parent: Record<string, string | undefined>, harness: Record<string, string>, secret: string, port?: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ENV_ALLOW) {
    const found = Object.keys(parent).find((k) => k.toLowerCase() === key.toLowerCase());     // Windows names are case-insensitive
    if (found && parent[found] !== undefined) out[found] = parent[found] as string;
  }
  Object.assign(out, harness);
  Object.assign(out, {
    PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1",
    PYTHONNOUSERSITE: "1",                                  // the user's own site-packages must not leak into the runtime
    MEMEX_LOCAL_SECRET: secret,
    // the harness recognises its own address by this port (it calls its built-in memory service over loopback)
    ...(port ? { MEMEX_HARNESS_PORT: String(port) } : {}),
  });
  delete out.PYTHONPATH;
  delete out.PYTHONHOME;
  return out;
}

export function defaultLaunch(python: string, agentsDir: string) {
  return (port: number) => ({
    command: python,
    // --no-access-log: a WebSocket may carry the secret in its query string, and an access log would record it
    args: ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(port), "--no-access-log", "--log-level", "info"],
    cwd: agentsDir,
  });
}

interface RunOutcome { ready: boolean; reason: string; ranMs: number }

const LOG_LINES = 200;

export class HarnessSupervisor {
  private readonly cfg: Required<Omit<HarnessConfig, "launch" | "onStatus" | "platform">> & Pick<HarnessConfig, "launch" | "onStatus"> & { platform: string };
  private state: HarnessState = "stopped";
  private baseUrl: string | null = null;
  private secret: string | null = null;
  private pid: number | null = null;
  private restarts = 0;
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private lastPort: number | undefined;
  private tail: string[] = [];
  private child: ChildLike | null = null;
  private stopRequested = false;
  private loop: Promise<void> | null = null;
  private running = false;                           // set before the first await, so two quick start() calls cannot both launch
  private firstResult: { resolve: (s: HarnessStatus) => void; promise: Promise<HarnessStatus> } | null = null;
  private exitWaiters: Array<() => void> = [];
  private stopWaiters: Array<() => void> = [];

  constructor(config: HarnessConfig, private readonly deps: SupervisorDeps) {
    this.cfg = {
      startTimeoutMs: 60_000, stopTimeoutMs: 8_000, maxFailures: 5, failureWindowMs: 120_000, stableAfterMs: 60_000,
      backoffMs: [1_000, 2_000, 4_000, 8_000, 16_000], platform: "win32", ...config,
    } as HarnessSupervisor["cfg"];
  }

  // ── public ────────────────────────────────────────────────────────────────
  status(): HarnessStatus {
    return { state: this.state, baseUrl: this.baseUrl, pid: this.pid, restarts: this.restarts, startedAt: this.startedAt,
             lastError: this.lastError, logTail: [...this.tail] };
  }

  /** Where the harness is and the secret for it; for the main process only (never to the renderer). */
  connection(): { baseUrl: string; secret: string } | null {
    return this.baseUrl && this.secret && this.child ? { baseUrl: this.baseUrl, secret: this.secret } : null;
  }

  /** The Authorization header to add to a request, if (and only if) it is for the harness this supervisor runs. */
  headersFor(url: string): Record<string, string> | null {
    const c = this.connection();
    if (!c) return null;
    try {
      return new URL(url).origin === new URL(c.baseUrl).origin ? { Authorization: `Bearer ${c.secret}` } : null;
    } catch { return null; }
  }

  /** Starts the harness and resolves once it answers, or once it has failed for good. */
  start(): Promise<HarnessStatus> {
    if (this.running && this.firstResult) return this.firstResult.promise;
    this.running = true;
    this.stopRequested = false;
    this.restarts = 0;
    this.lastError = null;
    let resolve!: (s: HarnessStatus) => void;
    const promise = new Promise<HarnessStatus>((r) => { resolve = r; });
    this.firstResult = { resolve, promise };
    this.loop = this.supervise()
      .catch((e) => { this.fail(`supervisor error: ${e?.message ?? e}`); })
      .finally(() => { this.running = false; });
    return promise;
  }

  /** `reason` is written to the harness log, so every stop can be explained afterwards. */
  async stop(reason = "requested by the app"): Promise<void> {
    this.stopRequested = true;
    if (this.state === "stopped") return;
    this.note(`stopping the runtime: ${reason}`);
    this.set("stopping");
    this.stopWaiters.splice(0).forEach((wake) => wake());           // cut short a restart delay
    await this.terminateChild();
    await this.loop;                                                  // the supervising loop ends once it sees the request
    this.removePidFile();
    this.clearChild();
    this.set("stopped");
  }

  // ── the loop ──────────────────────────────────────────────────────────────
  private async supervise(): Promise<void> {
    await this.reapOrphan();
    const failures: number[] = [];
    let attempt = 0;
    while (!this.stopRequested) {
      const outcome = await this.runOnce();
      if (this.stopRequested) break;
      if (outcome.ranMs >= this.cfg.stableAfterMs) failures.length = 0;           // it was healthy for a while: start counting again
      failures.push(this.deps.now());
      while (failures.length && failures[0] < this.deps.now() - this.cfg.failureWindowMs) failures.shift();
      this.lastError = outcome.reason;
      if (failures.length >= this.cfg.maxFailures) {
        this.fail(`the harness would not stay up (${failures.length} failures in ${Math.round(this.cfg.failureWindowMs / 1000)} s). Last: ${outcome.reason}`);
        return;
      }
      this.restarts += 1;
      this.set("restarting");
      const wait = this.cfg.backoffMs[Math.min(attempt, this.cfg.backoffMs.length - 1)];
      this.note(`the runtime exited on its own after ${Math.round(outcome.ranMs / 1000)} s (${outcome.reason}); restarting in ${Math.round(wait / 1000)} s`);
      attempt = outcome.ranMs >= this.cfg.stableAfterMs ? 0 : attempt + 1;
      await Promise.race([this.deps.sleep(wait), new Promise<void>((wake) => this.stopWaiters.push(wake))]);
    }
  }

  /** One launch: resolves when the child has exited. `ready` says whether it ever answered. */
  private async runOnce(): Promise<RunOutcome> {
    const started = this.deps.now();
    const port = await this.deps.pickPort(this.lastPort);
    this.lastPort = port;
    const secret = this.deps.randomSecret();
    const baseUrl = `http://127.0.0.1:${port}`;
    const launch = (this.cfg.launch ?? defaultLaunch(this.cfg.python, this.cfg.agentsDir))(port);
    const childEnv = childEnvironment(this.cfg.parentEnv, this.cfg.env, secret, port);
    // Keep the working directory at agentsDir for legacy top-level imports
    // (metrics, dispatcher, etc.), while making the parent package root
    // available for absolute imports such as agents.coordination. This path
    // is app-derived and added only after inherited PYTHONPATH was removed.
    const packageRoot = this.cfg.agentsDir.replace(/[\\/]+agents$/i, "");
    if (packageRoot !== this.cfg.agentsDir) childEnv.PYTHONPATH = packageRoot;
    this.set("starting");
    let exit: { code: number | null; signal: string | null } | null = null;
    let child: ChildLike;
    try {
      child = this.deps.spawn(launch.command, launch.args, { cwd: launch.cwd, env: childEnv });
    } catch (e: any) {
      return { ready: false, reason: `could not start ${launch.command}: ${e?.message ?? e}`, ranMs: 0 };
    }
    this.child = child;
    this.secret = secret;
    this.baseUrl = baseUrl;
    this.pid = child.pid ?? null;
    this.tail = [];
    const done = new Promise<void>((resolve) => this.exitWaiters.push(resolve));
    const finish = () => { const w = this.exitWaiters.splice(0); w.forEach((f) => f()); };
    child.on("error", (err) => { exit = exit ?? { code: null, signal: `error: ${err.message}` }; finish(); });
    child.on("exit", (code, signal) => { exit = { code, signal }; finish(); });
    const pipe = (stream?: { on(e: "data", cb: (c: Buffer | string) => void): unknown } | null) =>
      stream?.on("data", (chunk) => this.log(String(chunk)));
    pipe(child.stdout); pipe(child.stderr);
    if (this.pid) this.deps.writeFile(this.pidPath(), JSON.stringify({ pid: this.pid, port, startedAt: this.deps.now() }));

    const ready = await this.waitReady(baseUrl, secret, () => exit);
    if (ready.ok) {
      this.startedAt = this.deps.now();
      this.lastError = null;
      this.set("ready");
      this.firstResult?.resolve(this.status());
      await done;                                                    // until it exits
      const ranMs = this.deps.now() - (this.startedAt ?? started);
      this.clearChild();
      return { ready: true, reason: this.describeExit(exit), ranMs };
    }
    // never became ready: make sure it is gone, then report why
    await this.terminateChild();
    await Promise.race([done, this.deps.sleep(this.cfg.stopTimeoutMs)]);
    this.clearChild();
    return { ready: false, reason: ready.reason, ranMs: this.deps.now() - started };
  }

  private async waitReady(baseUrl: string, secret: string, exitInfo: () => { code: number | null; signal: string | null } | null) {
    const deadline = this.deps.now() + this.cfg.startTimeoutMs;
    while (this.deps.now() < deadline) {
      const e = exitInfo();
      if (e) return { ok: false as const, reason: `the harness exited before it was ready (${this.describeExit(e)}). ${this.lastLines()}` };
      if (this.stopRequested) return { ok: false as const, reason: "stopped while starting" };
      try {
        const r = await this.deps.fetch(`${baseUrl}/openapi.json`, { headers: { Authorization: `Bearer ${secret}` } });
        if (r.status === 200) return { ok: true as const };
        if (r.status === 401 || r.status === 403) {
          return { ok: false as const, reason: `something on port ${baseUrl.split(":").pop()} refused the app's own secret (HTTP ${r.status}); it is not the harness this app started` };
        }
      } catch { /* not listening yet */ }
      await this.deps.sleep(250);
    }
    return { ok: false as const, reason: `the harness did not answer within ${Math.round(this.cfg.startTimeoutMs / 1000)} s. ${this.lastLines()}` };
  }

  // ── stopping and orphans ─────────────────────────────────────────────────
  private async terminateChild(): Promise<void> {
    const pid = this.pid;
    if (!pid) return;
    try { await this.deps.killTree(pid); } catch { /* already gone */ }
  }

  /** A harness left by an earlier crash of the app holds a port and a lock on the data. Stop it, but only if it proves to be ours. */
  private async reapOrphan(): Promise<void> {
    const raw = this.deps.readFile(this.pidPath());
    if (!raw) return;
    this.removePidFile();
    let rec: { pid?: number; port?: number };
    try { rec = JSON.parse(raw); } catch { return; }
    if (!rec.pid || !rec.port || !this.deps.isAlive(rec.pid)) return;
    try {
      const r = await this.deps.fetch(`http://127.0.0.1:${rec.port}/openapi.json`);       // no secret: ours answers 401 and says who it is
      if (r.headers.get("x-memex-harness") === "1") {
        this.log(`stopping a harness left running by an earlier session (pid ${rec.pid})\n`);
        await this.deps.killTree(rec.pid);
      }
    } catch { /* the port is not answering: a reused pid, not our harness; leave it alone */ }
  }

  // ── bookkeeping ───────────────────────────────────────────────────────────
  private clearChild(): void {
    this.child = null; this.pid = null; this.baseUrl = null; this.secret = null;
  }

  private pidPath(): string { return `${this.cfg.dataDir.replace(/[\\/]+$/, "")}/harness.pid.json`; }
  private removePidFile(): void { try { this.deps.removeFile(this.pidPath()); } catch { /* none */ } }

  private describeExit(e: { code: number | null; signal: string | null } | null): string {
    if (!e) return "it was stopped";
    return e.signal ? `signal ${e.signal}` : `exit code ${e.code}`;
  }
  private lastLines(): string {
    const lines = this.tail.slice(-6).join(" | ");
    return lines ? `Last output: ${lines}` : "It printed nothing.";
  }

  /** A supervisor line in the harness log, timestamped like the runtime's own lines. */
  private note(text: string): void {
    // Local time, like the runtime's own lines, so the two read as one timeline.
    const d = new Date(this.deps.now());
    const p2 = (n: number, w = 2) => String(n).padStart(w, "0");
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())},${p2(d.getMilliseconds(), 3)}`;
    this.log(`${stamp} HarnessSupervisor - INFO - ${text}\n`);
  }

  private log(text: string): void {
    const scrubbed = this.secret ? text.split(this.secret).join("[secret]") : text;
    this.deps.appendLog(scrubbed);
    for (const line of scrubbed.split(/\r?\n/)) if (line.trim()) this.tail.push(line.slice(0, 400));
    if (this.tail.length > LOG_LINES) this.tail.splice(0, this.tail.length - LOG_LINES);
  }

  private set(state: HarnessState): void {
    this.state = state;
    this.cfg.onStatus?.(this.status());
  }

  private fail(message: string): void {
    this.lastError = message;
    this.clearChild();
    this.set("failed");
    this.firstResult?.resolve(this.status());
  }
}
