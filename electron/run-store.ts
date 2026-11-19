/**
 * Run and audit data model.
 *
 * A "run" is created for every user message sent to agent_runtime.
 * Events (SSE chunks, tool calls, permission decisions, memory events,
 * file writes) are linked to the run by runId and appended to run-events.jsonl.
 *
 * Schema is append-only JSONL so runs survive crashes and are easy to tail.
 * To prevent multi-hundred-megabyte JSONL files from stalling the Electron
 * main thread, RunStore caches recent runs and events in memory, reads only
 * a bounded tail when a log file exceeds the cap, and automatically compacts
 * oversized JSONL files down to recent entries.
 */
import { join } from "path";
import { appendFileSync, readFileSync, existsSync } from "fs";
import { randomUUID } from "crypto";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type RunStatus = "running" | "done" | "error" | "cancelled";

export type RunEventType =
  | "message_chunk"
  | "tool_call"
  | "permission"
  | "memory_read"
  | "memory_write"
  | "file_write"
  | "status"
  | "error"
  | "done";

export interface RunEvent {
  runId:     string;
  seq:       number;
  type:      RunEventType;
  ts:        string;  // ISO-8601
  payload:   unknown;
}

export interface RunRecord {
  id:        string;
  sessionId: string;
  startedAt: string;
  endedAt?:  string;
  status:    RunStatus;
  mode:      string;
  model:     string;
  profile:   string; // active profile name at time of run
  message:   string; // first ~200 chars of user message
  eventCount: number;
}

const MAX_RUNS_IN_MEMORY = 500;
const MAX_EVENTS_RUNS_IN_MEMORY = 150;
const MAX_EVENTS_PER_RUN = 1500;
const MAX_EVENTS_FILE_BYTES = 4 * 1024 * 1024; // 4 MB cap before compaction
const KEEP_EVENTS_TAIL_BYTES = 2 * 1024 * 1024; // Keep last 2 MB when compacting
const MAX_RUNS_FILE_BYTES = 2 * 1024 * 1024; // 2 MB cap for runs.jsonl

declare const require: (id: string) => any;

function safeWriteFile(path: string, content: string): void {
  try {
    const fs = typeof require === "function" ? require("fs") : null;
    if (typeof fs?.writeFileSync === "function") {
      fs.writeFileSync(path, content, "utf-8");
    }
  } catch {}
}

// ---------------------------------------------------------------------------
// RunStore
// ---------------------------------------------------------------------------
export class RunStore {
  private runsPath: string;
  private eventsPath: string;
  private seq = new Map<string, number>(); // runId → next seq
  private runsCache: Map<string, RunRecord> | null = null;
  private eventsCache: Map<string, RunEvent[]> | null = null;
  private appendedEventsSinceCheck = 0;

  constructor(userData: string) {
    this.runsPath   = join(userData, "runs.jsonl");
    this.eventsPath = join(userData, "run-events.jsonl");
    this.compactOversizedLogsOnInit();
  }

  // ── Run lifecycle ──────────────────────────────────────────────────────────

  startRun(opts: Omit<RunRecord, "id" | "startedAt" | "endedAt" | "status" | "eventCount">): RunRecord {
    const runs = this.ensureRunsLoaded();
    const run: RunRecord = {
      id:         randomUUID(),
      startedAt:  new Date().toISOString(),
      status:     "running",
      eventCount: 0,
      ...opts,
    };
    runs.set(run.id, run);
    this.trimRunsCache(runs);
    this.appendRun(run);
    this.seq.set(run.id, 0);
    if (this.eventsCache) {
      this.eventsCache.set(run.id, []);
      this.trimEventsCache(this.eventsCache);
    }
    return run;
  }

  endRun(runId: string, status: RunStatus): void {
    const endedAt = new Date().toISOString();
    const runs = this.ensureRunsLoaded();
    const existing = runs.get(runId);
    if (existing) {
      runs.set(runId, { ...existing, status, endedAt });
    }
    const patch = { id: runId, endedAt, status };
    this.appendLine(this.runsPath, { ...patch, _patch: true });
  }

  // ── Event recording ───────────────────────────────────────────────────────

  addEvent(runId: string, type: RunEventType, payload: unknown): RunEvent {
    const eventsMap = this.ensureEventsLoaded();
    const existingEvents = eventsMap.get(runId);
    const seq = this.seq.get(runId) ?? (existingEvents ? existingEvents.length : 0);
    this.seq.set(runId, seq + 1);
    const event: RunEvent = { runId, seq, type, ts: new Date().toISOString(), payload };

    if (existingEvents) {
      existingEvents.push(event);
      if (existingEvents.length > MAX_EVENTS_PER_RUN) {
        existingEvents.splice(0, existingEvents.length - MAX_EVENTS_PER_RUN);
      }
    } else {
      eventsMap.set(runId, [event]);
      this.trimEventsCache(eventsMap);
    }

    if (this.runsCache) {
      const run = this.runsCache.get(runId);
      if (run) run.eventCount = (run.eventCount || 0) + 1;
    }

    this.appendLine(this.eventsPath, event);
    this.appendedEventsSinceCheck += 1;
    if (this.appendedEventsSinceCheck >= 500) {
      this.appendedEventsSinceCheck = 0;
      this.compactOversizedLogsOnInit();
    }
    return event;
  }

  // ── Query (in-memory indexed after bounded load) ──────────────────────────

  getRecentRuns(limit = 50): RunRecord[] {
    const runs = this.ensureRunsLoaded();
    return [...runs.values()].slice(-limit).reverse();
  }

  getEventsForRun(runId: string): RunEvent[] {
    const eventsMap = this.ensureEventsLoaded();
    return [...(eventsMap.get(runId) ?? [])];
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private ensureRunsLoaded(): Map<string, RunRecord> {
    if (this.runsCache) return this.runsCache;
    const runs = new Map<string, RunRecord>();
    for (const entry of this.readLines<RunRecord & { _patch?: boolean }>(this.runsPath, MAX_RUNS_FILE_BYTES)) {
      if (!entry || typeof entry.id !== "string") continue;
      if (entry._patch) {
        const run = runs.get(entry.id);
        if (run) runs.set(entry.id, { ...run, status: entry.status, endedAt: entry.endedAt });
      } else {
        runs.set(entry.id, entry);
      }
    }
    this.trimRunsCache(runs);
    this.runsCache = runs;
    return runs;
  }

  private ensureEventsLoaded(): Map<string, RunEvent[]> {
    if (this.eventsCache) return this.eventsCache;
    const map = new Map<string, RunEvent[]>();
    for (const event of this.readLines<RunEvent>(this.eventsPath, KEEP_EVENTS_TAIL_BYTES)) {
      if (!event || typeof event.runId !== "string") continue;
      let list = map.get(event.runId);
      if (!list) {
        list = [];
        map.set(event.runId, list);
      }
      list.push(event);
      if (list.length > MAX_EVENTS_PER_RUN) {
        list.splice(0, list.length - MAX_EVENTS_PER_RUN);
      }
      const nextSeq = (typeof event.seq === "number" ? event.seq : list.length - 1) + 1;
      if ((this.seq.get(event.runId) ?? 0) < nextSeq) {
        this.seq.set(event.runId, nextSeq);
      }
    }
    this.trimEventsCache(map);
    this.eventsCache = map;
    return map;
  }

  private trimRunsCache(runs: Map<string, RunRecord>): void {
    while (runs.size > MAX_RUNS_IN_MEMORY) {
      const oldestKey = runs.keys().next().value;
      if (oldestKey === undefined) break;
      runs.delete(oldestKey);
    }
  }

  private trimEventsCache(map: Map<string, RunEvent[]>): void {
    while (map.size > MAX_EVENTS_RUNS_IN_MEMORY) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  private compactOversizedLogsOnInit(): void {
    try {
      if (existsSync(this.eventsPath)) {
        const raw = readFileSync(this.eventsPath, "utf-8");
        if (raw.length > MAX_EVENTS_FILE_BYTES) {
          const sliced = raw.slice(raw.length - KEEP_EVENTS_TAIL_BYTES);
          const nl = sliced.indexOf("\n");
          safeWriteFile(this.eventsPath, nl >= 0 ? sliced.slice(nl + 1) : sliced);
        }
      }
      if (existsSync(this.runsPath)) {
        const raw = readFileSync(this.runsPath, "utf-8");
        if (raw.length > MAX_RUNS_FILE_BYTES) {
          const runs = this.ensureRunsLoaded();
          const serialized = [...runs.values()].map((r) => JSON.stringify(r)).join("\n") + "\n";
          safeWriteFile(this.runsPath, serialized);
        }
      }
    } catch {
      // Compaction is best-effort and must never throw on startup.
    }
  }

  private readTailText(path: string, maxBytes: number): string {
    if (!existsSync(path)) return "";
    try {
      const raw = readFileSync(path, "utf-8");
      if (raw.length <= maxBytes) return raw;
      const sliced = raw.slice(raw.length - maxBytes);
      const firstNewline = sliced.indexOf("\n");
      return firstNewline >= 0 ? sliced.slice(firstNewline + 1) : sliced;
    } catch {
      return "";
    }
  }

  private appendRun(run: RunRecord): void {
    this.appendLine(this.runsPath, run);
  }

  private appendLine(path: string, obj: unknown): void {
    const line = JSON.stringify(obj) + "\n";
    try {
      appendFileSync(path, line, "utf-8");
    } catch {}
  }

  private readLines<T>(path: string, maxBytes = MAX_EVENTS_FILE_BYTES): T[] {
    if (!existsSync(path)) return [];
    try {
      const text = this.readTailText(path, maxBytes);
      return text.split("\n").flatMap((line) => {
        if (!line.trim()) return [];
        try { return [JSON.parse(line) as T]; } catch { return []; }
      });
    } catch {
      return [];
    }
  }
}
