/**
 * The runtime lock file the `memex` CLI and MCP bridge use to find a running Memex (plan I1,
 * docs/specs/MCP_BRIDGE.md section 5). Electron-free so its rules are tested as written.
 *
 * - Written by the app while the managed harness is ready and the CLI bridge is listening; removed when either stops.
 * - Holds no secret. `secret_ref` names the app's encrypted client-secret file; the CLI keeps its own copy of the
 *   secret (the user copies it once), because the app's file is encrypted to the app's identity.
 * - Written with mode 0600 inside the per-user app data folder.
 * - A client treats a lock whose app or harness process is gone as stale: "Memex is not running".
 */
export const LOCK_FILE = "runtime.lock";
export const LOCK_FORMAT = "memex-runtime-lock/1";

export interface RuntimeLock {
  format: typeof LOCK_FORMAT;
  /** The harness process. */
  pid: number;
  /** The harness port. Informational: clients talk to `bridge_port`, never to the harness directly. */
  port: number;
  /** The app process that owns the bridge. */
  app_pid: number;
  version: string;
  bridge_port: number;
  secret_ref: string;
  started_at: string;
}

export interface LockFs {
  writeFile(path: string, data: string, mode: number): void;
  rename(from: string, to: string): void;
  readFile(path: string): string;
  unlink(path: string): void;
  exists(path: string): boolean;
}

export function writeLock(fs: LockFs, path: string, lock: Omit<RuntimeLock, "format">): RuntimeLock {
  const full: RuntimeLock = { format: LOCK_FORMAT, ...lock };
  const tmp = `${path}.tmp`;
  fs.writeFile(tmp, JSON.stringify(full, null, 2), 0o600);
  fs.rename(tmp, path);
  return full;
}

export function readLock(fs: LockFs, path: string): RuntimeLock | null {
  try {
    if (!fs.exists(path)) return null;
    const raw = JSON.parse(fs.readFile(path)) as Partial<RuntimeLock>;
    const int = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0;
    if (raw.format !== LOCK_FORMAT || !int(raw.pid) || !int(raw.app_pid) || !int(raw.bridge_port)) return null;
    return raw as RuntimeLock;
  } catch {
    return null;
  }
}

/** Stale when the app or its harness is no longer alive (a crash leaves the file behind). */
export function isStale(lock: RuntimeLock, isAlive: (pid: number) => boolean): boolean {
  return !isAlive(lock.app_pid) || !isAlive(lock.pid);
}

/** Remove the lock only if it is ours (a newer app instance may have replaced it). */
export function removeLock(fs: LockFs, path: string, appPid: number): boolean {
  const lock = readLock(fs, path);
  if (lock && lock.app_pid !== appPid) return false;
  try { if (fs.exists(path)) fs.unlink(path); } catch { return false; }
  return true;
}

/** process.kill(pid, 0) succeeds for a live process; EPERM also means alive (another user's). */
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code === "EPERM"; }
}
