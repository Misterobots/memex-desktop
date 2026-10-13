/**
 * The real operating-system pieces for `HarnessSupervisor` (see harness-supervisor.ts, which holds the behaviour and is
 * tested without any of this). Kept apart so the logic can be tested with fakes.
 */
import { execFile, spawn } from "child_process";
import { randomBytes } from "crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { createServer } from "net";
import { dirname } from "path";
import type { SupervisorDeps } from "./harness-supervisor";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function tryListen(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const chosen = typeof address === "object" && address ? address.port : null;
      server.close(() => resolve(chosen));
    });
  });
}

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

/** Stops a process and everything it started. Windows has no process groups, so ask `taskkill` to walk the tree. */
export function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());     // already gone is fine
    });
  }
  return new Promise((resolve) => {
    try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
    const started = Date.now();
    const timer = setInterval(() => {
      if (!isAlive(pid)) { clearInterval(timer); resolve(); return; }
      if (Date.now() - started > 5_000) {
        clearInterval(timer);
        try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
        resolve();
      }
    }, 100);
  });
}

export function nodeDeps(logFile: string): SupervisorDeps {
  let logReady = false;
  const prepareLog = () => {
    if (logReady) return;
    mkdirSync(dirname(logFile), { recursive: true });
    try { if (existsSync(logFile) && statSync(logFile).size > MAX_LOG_BYTES) renameSync(logFile, `${logFile}.1`); } catch { /* keep appending */ }
    logReady = true;
  };
  return {
    spawn: (command, args, options) =>
      spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" }),
    fetch: (url, init) => fetch(url, { headers: init?.headers, signal: AbortSignal.timeout(2_000) }),
    pickPort: async (preferred) => {
      if (preferred) { const same = await tryListen(preferred); if (same) return same; }
      const any = await tryListen(0);
      if (!any) throw new Error("no free local port");
      return any;
    },
    randomSecret: () => randomBytes(32).toString("base64url"),
    killTree,
    isAlive,
    readFile: (path) => { try { return readFileSync(path, "utf-8"); } catch { return null; } },
    writeFile: (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, "utf-8"); },
    removeFile: (path) => { rmSync(path, { force: true }); },
    appendLog: (text) => { try { prepareLog(); appendFileSync(logFile, text, "utf-8"); } catch { /* logging must never stop the harness */ } },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}
