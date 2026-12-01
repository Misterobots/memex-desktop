/**
 * Gauntlet handoffs -> runtime work items (plan C3, docs/specs/WORK_ITEMS.md section 6).
 *
 * The desktop keeps owning each packet's immutable goal, quality bar and effort policy in
 * `gauntlet-handoffs.jsonl`. The packet's progress becomes a work item on the runtime:
 *
 * - `migrate()` runs at startup. The first time it succeeds, every packet that is not terminal is sent
 *   to the runtime once (`origin='gauntlet_migration'`) and a marker file records that, so later starts
 *   skip it. The runtime side is idempotent too, so a migration interrupted halfway is simply redone.
 * - `sync(packet)` runs after every status change and sends the packet's new status, which the runtime
 *   applies to its work item as transitions.
 *
 * A failed send is retried with doubling backoff. When the retries run out, the packet id is kept in
 * `gauntlet-handoffs.unsynced.json` and sent again at the next start, and the failure is reported through
 * `status()` (and the `gauntlet:workItemSync` IPC channel) instead of only a log line.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GauntletHandoff } from "./gauntlet-handoff-store";

type FetchLike = typeof fetch;

export interface GauntletWorkItemSyncOptions {
  userData: string;
  runtimeUrl: () => string;
  uid: () => string;
  packets: () => GauntletHandoff[];
  fetchFn?: FetchLike;
  attempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface GauntletWorkItemSyncStatus {
  migrated: boolean;
  /** Packet ids whose latest status has not reached the runtime yet. */
  pending: string[];
  lastError?: string;
}

const MARKER = "gauntlet-handoffs.migrated.json";
const UNSYNCED = "gauntlet-handoffs.unsynced.json";

export class GauntletWorkItemSync {
  private readonly fetchFn: FetchLike;
  private readonly attempts: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastError?: string;

  constructor(private readonly opts: GauntletWorkItemSyncOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.attempts = Math.max(1, opts.attempts ?? 3);
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  status(): GauntletWorkItemSyncStatus {
    return { migrated: existsSync(join(this.opts.userData, MARKER)), pending: this.pending(), lastError: this.lastError };
  }

  /** Startup: the one-time migration, then any status changes a previous run could not send. */
  async migrate(): Promise<GauntletWorkItemSyncStatus> {
    const markerPath = join(this.opts.userData, MARKER);
    if (!existsSync(markerPath)) {
      const result = await this.post("/api/v1/work-items/gauntlet/import", { packets: this.opts.packets() });
      const failed = result && typeof result.failed === "object" ? Object.keys(result.failed as object) : [];
      if (result && failed.length === 0) {
        writeJson(markerPath, { migratedAt: new Date().toISOString(), ...result });
      } else if (result) {
        this.lastError = `Migration failed for ${failed.length} handoff(s): ${JSON.stringify(result.failed)}`;
      }
    }
    for (const id of this.pending()) {
      const packet = this.opts.packets().find((record) => record.id === id);
      if (!packet) { this.setPending(this.pending().filter((other) => other !== id)); continue; }
      await this.sync(packet);
    }
    return this.status();
  }

  /** After a status change: send the packet's new status. Never throws. */
  async sync(packet: GauntletHandoff): Promise<boolean> {
    const ok = !!(await this.post("/api/v1/work-items/gauntlet/sync", { packet }));
    const pending = this.pending().filter((id) => id !== packet.id);
    this.setPending(ok ? pending : [...pending, packet.id]);
    return ok;
  }

  private async post(path: string, body: unknown): Promise<Record<string, unknown> | null> {
    const base = (this.opts.runtimeUrl() || "").trim().replace(/\/+$/, "");
    if (!base) { this.lastError = "No agent runtime address is configured."; return null; }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const uid = (this.opts.uid() || "").trim().slice(0, 200);
    if (uid) headers["X-authentik-uid"] = uid;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        const response = await this.fetchFn(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
        if (response.ok) { this.lastError = undefined; return await response.json() as Record<string, unknown>; }
        this.lastError = `${path} returned HTTP ${response.status}`;
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) break; // a bad request will not get better
      } catch (error) {
        this.lastError = `${path} failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (attempt < this.attempts) await this.sleep(this.baseDelayMs * 2 ** (attempt - 1));
    }
    console.error(`[gauntlet-work-items] ${this.lastError}`);
    return null;
  }

  private pending(): string[] {
    const value = readJson(join(this.opts.userData, UNSYNCED));
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  }

  private setPending(ids: string[]): void { writeJson(join(this.opts.userData, UNSYNCED), [...new Set(ids)]); }
}

function readJson(path: string): unknown {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined; } catch { return undefined; }
}

function writeJson(path: string, value: unknown): void {
  try { writeFileSync(path, JSON.stringify(value, null, 2), "utf8"); } catch (error) { console.error(`[gauntlet-work-items] could not write ${path}:`, error); }
}
