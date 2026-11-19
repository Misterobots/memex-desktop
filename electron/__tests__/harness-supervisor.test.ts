import { describe, expect, it } from "vitest";
import { HarnessSupervisor, childEnvironment, type ChildLike, type HarnessConfig, type SupervisorDeps } from "../harness-supervisor";

class FakeChild implements ChildLike {
  private handlers: Record<string, Array<(...a: any[]) => void>> = {};
  private out: Array<(c: string) => void> = [];
  stdout = { on: (_e: "data", cb: (c: string) => void) => { this.out.push(cb); } };
  stderr = { on: (_e: "data", cb: (c: string) => void) => { this.out.push(cb); } };
  constructor(public pid: number, public args: string[], public env: Record<string, string>, public cwd: string) {}
  on(event: string, cb: (...a: any[]) => void) { (this.handlers[event] ||= []).push(cb); return this; }
  print(text: string) { this.out.forEach((cb) => cb(text)); }
  exit(code: number | null = 1, signal: string | null = null) { (this.handlers.exit || []).forEach((cb) => cb(code, signal)); }
}

function rig(overrides: Partial<HarnessConfig> = {}, behaviour: { answer?: (call: number, child: FakeChild, headers?: Record<string, string>) => number | "refuse"; spawnThrows?: boolean } = {}) {
  const clock = { t: 1_000_000 };
  const children: FakeChild[] = [];
  const sleeps: number[] = [];
  const files = new Map<string, string>();
  const log: string[] = [];
  const killed: number[] = [];
  const probes: string[] = [];
  const alive = new Set<number>();
  const portCalls: Array<number | undefined> = [];
  let pid = 4000, port = 50_000, secrets = 0, polls = 0;
  const marker = { current: false };
  const deps: SupervisorDeps = {
    spawn: (command, args, options) => {
      if (behaviour.spawnThrows) throw new Error("spawn python ENOENT");
      const c = new FakeChild(++pid, [command, ...args], options.env, options.cwd);
      children.push(c); alive.add(c.pid);
      return c;
    },
    fetch: async (url, init) => {
      const child = children[children.length - 1];
      const ownPort = child ? (child.args.join(" ").match(/--port (\d+)/)?.[1]) : undefined;
      if (!child || !url.includes(`:${ownPort}/`)) {
        probes.push(url);                                                        // a probe of some other port (an orphan check)
        return { status: 401, headers: { get: (n: string) => (n === "x-memex-harness" && marker.current ? "1" : null) } };
      }
      polls += 1;
      const a = behaviour.answer ? behaviour.answer(polls, child, init?.headers) : 200;
      if (a === "refuse") throw new Error("ECONNREFUSED");
      return { status: a, headers: { get: () => null } };
    },
    pickPort: async (preferred) => { portCalls.push(preferred); return preferred ?? ++port; },
    randomSecret: () => `secret-${++secrets}-` + "x".repeat(30),
    killTree: async (p) => { killed.push(p); alive.delete(p); children.find((c) => c.pid === p)?.exit(null, "SIGTERM"); },
    isAlive: (p) => alive.has(p),
    readFile: (p) => files.get(p) ?? null,
    writeFile: (p, t) => { files.set(p, t); },
    removeFile: (p) => { files.delete(p); },
    appendLog: (t) => { log.push(t); },
    // a long wait really waits (until the test ends), so "the app quits during a restart delay" can be observed
    sleep: async (ms) => { sleeps.push(ms); if (ms >= 30_000) return new Promise<void>(() => {}); clock.t += ms; await new Promise((r) => setTimeout(r, 0)); },
    now: () => clock.t,
  };
  const statuses: string[] = [];
  const sup = new HarnessSupervisor({
    python: "C:/rt/python.exe", agentsDir: "C:/app/agents", dataDir: "C:/ud/harness", env: { MEMEX_DATA_DIR: "C:/ud/data", OLLAMA_HOST: "http://127.0.0.1:11434" },
    parentEnv: { PATH: "C:/Windows", SystemRoot: "C:/Windows", OPENAI_API_KEY: "sk-leak", PYTHONPATH: "C:/evil", Temp: "C:/tmp" },
    startTimeoutMs: 5_000, stopTimeoutMs: 1_000, onStatus: (s) => statuses.push(s.state), ...overrides,
  }, deps);
  return { sup, children, sleeps, files, log, killed, probes, alive, clock, statuses, portCalls, marker };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(cond: () => boolean, ms = 2000) { const end = Date.now() + ms; while (!cond() && Date.now() < end) await tick(); if (!cond()) throw new Error("condition not reached"); }

describe("starting", () => {
  it("launches uvicorn on loopback with the app's environment and a fresh secret, and reports ready once it answers", async () => {
    const r = rig();
    const status = await r.sup.start();
    expect(status.state).toBe("ready");
    const c = r.children[0];
    expect(c.args.slice(0, 4)).toEqual(["C:/rt/python.exe", "-m", "uvicorn", "main:app"]);
    expect(c.args).toContain("--no-access-log");
    expect(c.args[c.args.indexOf("--host") + 1]).toBe("127.0.0.1");
    expect(c.cwd).toBe("C:/app/agents");
    expect(c.env.PYTHONPATH).toBe("C:/app");
    expect(status.baseUrl).toBe(`http://127.0.0.1:${c.args[c.args.indexOf("--port") + 1]}`);
    expect(c.env.MEMEX_DATA_DIR).toBe("C:/ud/data");
    expect(c.env.MEMEX_LOCAL_SECRET).toMatch(/^secret-1-/);
    expect(c.env.MEMEX_HARNESS_PORT).toBe(c.args[c.args.indexOf("--port") + 1]);          // so the harness knows its own address
    expect(JSON.parse(r.files.get("C:/ud/harness/harness.pid.json")!).pid).toBe(c.pid);
    expect(r.statuses).toEqual(["starting", "ready"]);
  });

  it("passes the child only an allow-list of the app's environment, and never the user's Python paths", () => {
    const env = childEnvironment({ PATH: "p", systemroot: "C:/Windows", OPENAI_API_KEY: "sk", ANTHROPIC_API_KEY: "sk", PYTHONPATH: "x", TEMP: "t" }, { MEMEX_DATA_DIR: "d", PYTHONPATH: "also-bad" }, "S".repeat(30));
    expect(env).toMatchObject({ PATH: "p", systemroot: "C:/Windows", TEMP: "t", MEMEX_DATA_DIR: "d", PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" });
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env).not.toHaveProperty("PYTHONPATH");
    expect(env.MEMEX_LOCAL_SECRET).toBe("S".repeat(30));
  });

  it("proves readiness with the secret, and only hands the secret out for the harness's own address", async () => {
    let seen: Record<string, string> | undefined;
    const r = rig({}, { answer: (_n, _c, headers) => { seen = headers; return 200; } });
    await r.sup.start();
    const conn = r.sup.connection()!;
    expect(seen?.Authorization).toBe(`Bearer ${conn.secret}`);
    expect(r.sup.headersFor(`${conn.baseUrl}/api/v1/anything`)).toEqual({ Authorization: `Bearer ${conn.secret}` });
    expect(r.sup.headersFor("http://127.0.0.1:1/other-port")).toBeNull();
    expect(r.sup.headersFor("http://localhost:" + conn.baseUrl.split(":")[2] + "/same-port-other-name")).toBeNull();
    expect(r.sup.headersFor("https://example.test/x")).toBeNull();
    expect(r.sup.headersFor("not a url")).toBeNull();
  });

  it("keeps the secret out of its own log and status", async () => {
    const r = rig();
    await r.sup.start();
    const secret = r.sup.connection()!.secret;
    r.children[0].print(`GET /ws?memex_secret=${secret} 101\nplain line\n`);
    expect(r.log.join("")).not.toContain(secret);
    expect(JSON.stringify(r.sup.status())).not.toContain(secret);
    expect(r.sup.status().logTail).toContain("plain line");
  });

  it("calling start twice runs one harness", async () => {
    const r = rig();
    const [a, b] = await Promise.all([r.sup.start(), r.sup.start()]);
    expect(r.children).toHaveLength(1);
    expect(a.baseUrl).toBe(b.baseUrl);
  });

  it("says plainly when the interpreter cannot be started", async () => {
    const r = rig({ maxFailures: 2 }, { spawnThrows: true });
    const s = await r.sup.start();
    expect(s.state).toBe("failed");
    expect(s.lastError).toContain("could not start C:/rt/python.exe");
  });
});

describe("failing to start", () => {
  it("reports an early exit with the last thing the harness printed", async () => {
    const r = rig({ maxFailures: 1 }, { answer: () => "refuse" });
    const started = r.sup.start();
    await until(() => r.children.length === 1);
    r.children[0].print("ModuleNotFoundError: No module named 'fastapi'\n");
    r.children[0].exit(1);
    const s = await started;
    expect(s.state).toBe("failed");
    expect(s.lastError).toContain("exited before it was ready");
    expect(s.lastError).toContain("exit code 1");
    expect(s.lastError).toContain("No module named 'fastapi'");
  });

  it("kills a harness that never answers and gives up with the time it waited", async () => {
    const r = rig({ maxFailures: 1, startTimeoutMs: 2_000 }, { answer: () => "refuse" });
    const s = await r.sup.start();
    expect(s.state).toBe("failed");
    expect(s.lastError).toContain("did not answer within 2 s");
    expect(r.killed).toEqual([r.children[0].pid]);
  });

  it("stops at once, and says why, when what answers on the port refuses the app's own secret", async () => {
    const r = rig({ maxFailures: 1 }, { answer: () => 401 });
    const s = await r.sup.start();
    expect(s.state).toBe("failed");
    expect(s.lastError).toContain("refused the app's own secret");
    expect(r.clock.t - 1_000_000).toBeLessThan(2_000);                         // it did not wait out the timeout
  });

  it("retries a failed start with a growing delay, then gives up after the allowed failures", async () => {
    const r = rig({ maxFailures: 3, startTimeoutMs: 1_000 }, { answer: () => "refuse" });
    const s = await r.sup.start();
    expect(s.state).toBe("failed");
    expect(s.lastError).toContain("would not stay up (3 failures");
    expect(r.children).toHaveLength(3);
    expect(r.sleeps.filter((ms) => ms >= 1_000 && [1_000, 2_000, 4_000].includes(ms) && ms !== 250)).toEqual(expect.arrayContaining([1_000, 2_000]));
    expect(r.sup.connection()).toBeNull();
  });
});

describe("staying up", () => {
  it("restarts a crashed harness on the same port with a new secret and a delay", async () => {
    const r = rig({ stableAfterMs: 10 * 60_000 });
    await r.sup.start();
    const firstUrl = r.sup.status().baseUrl, firstSecret = r.sup.connection()!.secret;
    r.children[0].exit(3);
    await until(() => r.sup.status().state === "ready" && r.children.length === 2);
    expect(r.sup.status().baseUrl).toBe(firstUrl);                              // the renderer's address does not change
    expect(r.sup.connection()!.secret).not.toBe(firstSecret);                   // but the secret does
    expect(r.sup.status().restarts).toBe(1);
    expect(r.portCalls[1]).toBe(Number(firstUrl!.split(":")[2]));
    expect(r.statuses).toContain("restarting");
  });

  it("gives up on a harness that keeps crashing, and keeps the reason", async () => {
    const r = rig({ maxFailures: 3, stableAfterMs: 10 * 60_000, backoffMs: [10, 20, 40] });
    await r.sup.start();
    for (let i = 0; i < 3; i++) {
      await until(() => r.children.length === i + 1 && !!r.sup.connection());
      r.children[i].print(`crash ${i}\n`);
      r.children[i].exit(139);
      await tick();
    }
    await until(() => r.sup.status().state === "failed");
    expect(r.sup.status().lastError).toContain("would not stay up");
    expect(r.sup.status().lastError).toContain("exit code 139");
  });

  it("a run that stayed up for a while starts the failure count again", async () => {
    const r = rig({ maxFailures: 2, stableAfterMs: 60_000, backoffMs: [100] });
    await r.sup.start();
    for (let i = 0; i < 4; i++) {                                                // 4 crashes, but each after a long healthy run
      await until(() => r.children.length === i + 1 && !!r.sup.connection());
      r.clock.t += 5 * 60_000;
      r.children[i].exit(1);
      await tick();
    }
    await until(() => r.children.length === 5 && !!r.sup.connection());
    expect(r.sup.status().state).toBe("ready");
  });
});

describe("stopping", () => {
  it("writes why it stopped or restarted the runtime to the harness log", async () => {
    const r = rig({ stableAfterMs: 10 * 60_000 });
    await r.sup.start();
    r.children[0].exit(3);
    await until(() => r.sup.status().state === "ready" && r.children.length === 2);
    expect(r.log.join("")).toMatch(/HarnessSupervisor - INFO - the runtime exited on its own after \d+ s \(.*3.*\); restarting in \d+ s/);
    await r.sup.stop("restart: the embedder setting changed");
    expect(r.log.join("")).toContain("HarnessSupervisor - INFO - stopping the runtime: restart: the embedder setting changed");
  });

  it("kills the process tree, clears the connection and the pid file", async () => {
    const r = rig();
    await r.sup.start();
    const pid = r.children[0].pid;
    await r.sup.stop();
    expect(r.killed).toContain(pid);
    expect(r.sup.status()).toMatchObject({ state: "stopped", baseUrl: null, pid: null });
    expect(r.sup.connection()).toBeNull();
    expect(r.files.has("C:/ud/harness/harness.pid.json")).toBe(false);
    expect(r.sup.headersFor("http://127.0.0.1:50001/x")).toBeNull();
  });

  it("does not wait out a restart delay when the app quits", async () => {
    const r = rig({ stableAfterMs: 10 * 60_000, backoffMs: [60_000] });
    await r.sup.start();
    r.children[0].exit(1);
    await until(() => r.sup.status().state === "restarting");
    const before = r.children.length;
    await r.sup.stop();
    expect(r.sup.status().state).toBe("stopped");
    expect(r.children).toHaveLength(before);                                     // it did not start another one
  });

  it("can be started again after stopping", async () => {
    const r = rig();
    await r.sup.start();
    await r.sup.stop();
    const again = await r.sup.start();
    expect(again.state).toBe("ready");
    expect(r.children).toHaveLength(2);
  });

  it("stopping something that never started is harmless", async () => {
    await expect(rig().sup.stop()).resolves.toBeUndefined();
  });
});

describe("a harness left behind by an earlier crash", () => {
  const stale = (pid: number, port: number) => JSON.stringify({ pid, port, startedAt: 1 });

  it("is stopped before a new one starts, when it identifies itself as a Memex harness", async () => {
    const r = rig();
    r.files.set("C:/ud/harness/harness.pid.json", stale(777, 51_000));
    r.alive.add(777);
    r.marker.current = true;
    await r.sup.start();
    expect(r.killed[0]).toBe(777);
    expect(r.probes[0]).toContain(":51000/");
    expect(r.log.join("")).toContain("left running by an earlier session");
  });

  it("is left alone when the port does not answer as a Memex harness (a reused process id)", async () => {
    const r = rig();
    r.files.set("C:/ud/harness/harness.pid.json", stale(777, 51_000));
    r.alive.add(777);
    r.marker.current = false;
    await r.sup.start();
    expect(r.killed).not.toContain(777);
  });

  it("is ignored when its process is already gone, or the file is damaged", async () => {
    const dead = rig();
    dead.files.set("C:/ud/harness/harness.pid.json", stale(777, 51_000));
    await dead.sup.start();
    expect(dead.killed).not.toContain(777);
    const broken = rig();
    broken.files.set("C:/ud/harness/harness.pid.json", "{not json");
    expect((await broken.sup.start()).state).toBe("ready");
  });
});
