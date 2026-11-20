/**
 * Shared plumbing for the `memex` CLI and MCP server (plan I2/I3, docs/specs/MCP_BRIDGE.md).
 *
 * - Discovery: read runtime.lock (written by the app's CLI bridge), check the app and harness processes are alive.
 * - Auth: the CLI's own copy of the bridge key. On Windows it is encrypted to the user with DPAPI (via PowerShell);
 *   elsewhere it is a 0600 file. MEMEX_CLI_KEY overrides both.
 * - Never starts anything: no lock, a stale lock, a refused connection or a 503 all mean "Memex is not running".
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_NOT_RUNNING = 2;

export class CliError extends Error {
  constructor(message, code = EXIT_ERROR, detail = undefined) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export const notRunning = (why) => new CliError(`Memex is not running${why ? ` (${why})` : ""}.`, EXIT_NOT_RUNNING);

/** The app's data folder for this OS (electron's userData for "memex-desktop"). */
function appDataDir(env = process.env) {
  if (platform() === "win32") return join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "memex-desktop");
  if (platform() === "darwin") return join(homedir(), "Library", "Application Support", "memex-desktop");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "memex-desktop");
}

export function lockPath(env = process.env) {
  if (env.MEMEX_LOCK) return env.MEMEX_LOCK;
  if (env.MEMEX_DATA_DIR) return join(env.MEMEX_DATA_DIR, "runtime.lock");
  return join(appDataDir(env), "harness-data", "runtime.lock");
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

/** The live lock, or throws "not running". */
export function discover(env = process.env, isAlive = pidAlive) {
  const path = lockPath(env);
  if (!existsSync(path)) throw notRunning("no runtime lock; turn on the CLI bridge in Memex Settings");
  let lock;
  try { lock = JSON.parse(readFileSync(path, "utf8")); } catch { throw notRunning("the runtime lock is unreadable"); }
  const ok = (v) => Number.isInteger(v) && v > 0;
  if (lock?.format !== "memex-runtime-lock/1" || !ok(lock.pid) || !ok(lock.app_pid) || !ok(lock.bridge_port)) {
    throw notRunning("the runtime lock is not one this CLI understands");
  }
  if (!isAlive(lock.app_pid) || !isAlive(lock.pid)) throw notRunning("the runtime lock is stale");
  return { ...lock, path, url: `http://127.0.0.1:${lock.bridge_port}` };
}

// -- the CLI's key ----------------------------------------------------------------------------------------------

function keyFile(env = process.env) {
  return join(env.MEMEX_CLI_HOME || join(homedir(), ".memex"), "cli-key");
}

function dpapi(mode, input) {
  const script = mode === "protect"
    ? "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); "
      + "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))"
    : "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); "
      + "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new CliError(`Windows couldn't ${mode} the CLI key: ${(r.stderr || "").trim().slice(0, 200)}`);
  return r.stdout.trim();
}

const useDpapi = (env) => platform() === "win32" && env.MEMEX_CLI_KEY_STORE !== "plain";

export function saveKey(key, env = process.env) {
  const path = keyFile(env);
  mkdirSync(dirname(path), { recursive: true });
  const body = useDpapi(env) ? `dpapi:${dpapi("protect", key)}` : `plain:${key}`;
  writeFileSync(path, body + "\n", { mode: 0o600 });
  return path;
}

export function loadKey(env = process.env) {
  if (env.MEMEX_CLI_KEY) return env.MEMEX_CLI_KEY.trim();
  const path = keyFile(env);
  if (!existsSync(path)) return "";
  const raw = readFileSync(path, "utf8").trim();
  if (raw.startsWith("dpapi:")) return dpapi("unprotect", raw.slice(6));
  if (raw.startsWith("plain:")) return raw.slice(6);
  return "";
}

export function forgetKey(env = process.env) {
  const path = keyFile(env);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

// -- requests ---------------------------------------------------------------------------------------------------

/** Call the bridge. Returns parsed JSON (or text). Maps connection and auth failures to plain errors. */
export async function call(method, path, body = undefined, { env = process.env, isAlive = pidAlive, timeoutMs = 60_000 } = {}) {
  const lock = discover(env, isAlive);
  const key = loadKey(env);
  if (!key) throw new CliError("No CLI key saved. Turn on the CLI bridge in Memex Settings, then run `memex auth login`.");
  let res;
  try {
    res = await fetch(`${lock.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // A timeout is Memex being slow; any other failure to connect to the lock's loopback port means nothing
    // is listening there any more (the error code differs by OS: ECONNREFUSED, EACCES, EADDRNOTAVAIL...).
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new CliError(`Memex didn't answer within ${Math.round(timeoutMs / 1000)}s.`);
    throw notRunning(`the bridge isn't listening${e?.cause?.code ? `: ${e.cause.code}` : ""}`);
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (res.status === 503) throw notRunning(typeof data?.error === "string" ? data.error.replace(/_/g, " ") : "runtime unavailable");
  if (res.status === 401) throw new CliError("Memex refused the CLI key. Rotate it in Settings and run `memex auth login` again.");
  if (res.status === 403) throw new CliError(`Not allowed: ${detailOf(data) || "permission denied"}. The CLI and MCP bridge permission may be off.`);
  if (!res.ok) throw new CliError(detailOf(data) || `HTTP ${res.status}`, EXIT_ERROR, data);
  return data;
}

export function detailOf(data) {
  const d = data?.detail ?? data?.error;
  if (typeof d === "string") return d;
  if (Array.isArray(d?.issues)) return d.issues.join("; ");
  if (Array.isArray(d)) return d.map((x) => x?.msg || JSON.stringify(x)).join("; ");
  return "";
}
