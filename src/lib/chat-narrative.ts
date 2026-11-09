import type { MessageEvent } from "../types/memex";

/**
 * How a coordinated run reads as a conversation.
 *
 * The runtime marks what the coordinator says to the user (`narration`) and its plan
 * (`swarm_plan`); everything else is telemetry. These helpers sort a message's events
 * into what is said, the plan checklist, and the one-line live status that stands in
 * for the collapsed work trace.
 */

function rawType(event: MessageEvent): string {
  return String(event.data?.type ?? event.type);
}

export function isNarration(event: MessageEvent): boolean {
  // The stuck lever's notice is the agent telling you why it stopped: conversation.
  // Your own steering messages sit in the conversation where you sent them.
  return ["narration", "stuck", "steer_sent"].includes(rawType(event)) && Boolean(event.content?.trim());
}

export function isPlan(event: MessageEvent): boolean {
  return rawType(event) === "swarm_plan" || todosOf(event) !== null;
}

/** The TodoWrite list a `todo` event carries, wherever the runtime nested it. */
export function todosOf(event: MessageEvent): Array<Record<string, unknown>> | null {
  if (rawType(event) !== "todo") return null;
  const data = (event.data ?? {}) as Record<string, any>;
  const candidates = [data.todos, data.content?.todos, data.event?.payload?.content?.todos, data.event?.payload?.todos];
  const found = candidates.find((c) => Array.isArray(c));
  return found ? (found as Array<Record<string, unknown>>) : null;
}

function liveText(event: MessageEvent): string | undefined {
  const data = (event.data ?? {}) as Record<string, unknown>;
  return data.type === "generation_delta" && data.channel === "text" && typeof data.text === "string" ? data.text : undefined;
}

/**
 * The answer as it is generated, once.
 *
 * Code streams the model's text as `generation_delta` (channel "text") while it is
 * written, then the runtime sends the same text again as message chunks when the
 * turn ends. Showing only the second copy is why replies appeared all at once.
 * This turns live deltas into response text and drops the replayed copy; text that
 * was never streamed (a coordinator closing, an error note) passes through.
 */
export function withLiveText(events: MessageEvent[]): MessageEvent[] {
  let streamed = "";
  let replayed = 0;
  const out: MessageEvent[] = [];
  let draftIndices: number[] = [];
  let attempt: unknown;
  for (const event of events) {
    if (event.data?.type === "generation_rejected") {
      const rejected = new Set(draftIndices);
      for (let i = out.length - 1; i >= 0; i--) if (rejected.has(i)) out.splice(i, 1);
      draftIndices = [];
      streamed = "";
      replayed = 0;
      continue;
    }
    const text = liveText(event);
    if (text !== undefined) {
      if (event.data?.attempt_id !== attempt) {
        attempt = event.data?.attempt_id;
        draftIndices = [];
      }
      if (text) {
        streamed += text;
        draftIndices.push(out.length);
        out.push({ ...event, type: "response", content: text, data: undefined });
      }
      continue;
    }
    if ((event.type === "message" || event.type === "response") && event.content) {
      if (streamed.startsWith(event.content, replayed)) { replayed += event.content.length; continue; }
    }
    out.push(event);
  }
  return out;
}

/** The router's own pipeline steps ("→ Security: PASS"), sent as thoughts. They are
 * bookkeeping, not the model thinking, so they stay out of the conversation. */
export function isPipelineStep(event: MessageEvent): boolean {
  return (event.type === "thought" || rawType(event) === "thought") && /^\s*→\s/.test(event.content ?? "");
}

/** Worker spawns arrive three times (typed event, agent_event, log). The typed event
 * feeds the roster; the narrated copy is noise outside the detailed view. */
export function isDuplicateSpawn(event: MessageEvent): boolean {
  return event.type === "agent_event" && /^Spawned\s/.test(event.content ?? "");
}

export type PlanItemState = "pending" | "working" | "done" | "failed";

export interface PlanItem {
  role: string;
  task: string;
  phase: string;
  state: PlanItemState;
  worker?: string;
}

function itemState(value: unknown): PlanItemState {
  const s = String(value ?? "").toLowerCase();
  if (/(fail|error|cancel)/.test(s)) return "failed";
  if (/(complete|done)/.test(s)) return "done";
  if (/(run|work|active|start)/.test(s)) return "working";
  return "pending";
}

/** The latest plan, with each task's state taken from the worker that runs it. */
export function planFromEvents(events: MessageEvent[]): { summary: string; items: PlanItem[] } | null {
  // Code's plan is its TodoWrite list: the latest one is the current state.
  const todo = [...events].reverse().map(todosOf).find((t) => t !== null);
  if (todo) {
    return {
      summary: "",
      items: todo.map((t) => ({
        role: "",
        task: String(t.status === "in_progress" && t.activeForm ? t.activeForm : t.content ?? ""),
        phase: "",
        state: itemState(t.status === "in_progress" ? "working" : t.status === "completed" ? "done" : t.status),
      })),
    };
  }
  const plan = [...events].reverse().find((e) => rawType(e) === "swarm_plan");
  if (!plan) return null;
  const tasks = Array.isArray(plan.data?.tasks) ? plan.data!.tasks as Array<Record<string, unknown>> : [];
  const byTask = new Map<string, { state: PlanItemState; worker?: string }>();
  const taskOfWorker = new Map<string, string>();
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  for (const event of events) {
    const data = event.data ?? {};
    const lifecycle = rawType(event);
    if (lifecycle === "swarm_task_list" && Array.isArray(data.workers)) {
      for (const w of data.workers as Array<Record<string, unknown>>) {
        const task = str(w.task);
        if (!task) continue;
        if (str(w.worker_id)) taskOfWorker.set(str(w.worker_id)!, task);
        byTask.set(task, { state: itemState(w.state ?? w.status), worker: str(w.pioneer_name) });
      }
    } else if (/^swarm_worker_/.test(lifecycle)) {
      // Terminal lifecycle events name the worker, not the task.
      const task = str(data.task) ?? (str(data.worker_id) ? taskOfWorker.get(str(data.worker_id)!) : undefined);
      if (!task) continue;
      if (str(data.worker_id)) taskOfWorker.set(str(data.worker_id)!, task);
      const state = lifecycle === "swarm_worker_created" ? itemState(data.state ?? data.status) : itemState(lifecycle.replace("swarm_worker_", ""));
      byTask.set(task, { state, worker: str(data.pioneer_name) ?? byTask.get(task)?.worker });
    }
  }
  return {
    summary: String(plan.data?.summary ?? plan.content ?? ""),
    items: tasks.map((t) => {
      const task = String(t.task ?? "");
      const known = byTask.get(task);
      return { role: String(t.role ?? ""), task, phase: String(t.phase ?? ""), state: known?.state ?? "pending", worker: known?.worker };
    }),
  };
}

const ACTIVITY: Record<string, string> = {
  run_command: "Running a command", install_tool: "Waiting on an install", read_file: "Reading a file",
  list_directory: "Listing a directory", glob: "Searching files", grep: "Searching code",
  edit_file: "Editing a file", write_file: "Writing a file", git: "Running git",
  web_search: "Searching the web", web_fetch: "Fetching a page", kb_search: "Searching the knowledge base",
  Task: "Running a Pioneer", TodoWrite: "Updating the plan",
};

/** What the run is doing right now, in a few words: the open tool, or the latest status. */
export function currentActivity(events: MessageEvent[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    const t = rawType(e);
    if (isWaitNotice(e)) {
      if (e.data?.waiting_on === "approval" || /^Waiting for your approval/.test(e.content ?? "")) return "Waiting for your approval";
      continue;
    }
    if (t === "tool_start" || e.type === "tool_call_start") {
      const name = typeof e.data?.tool_name === "string" ? e.data.tool_name : "";
      return ACTIVITY[name] ?? (name ? `Running ${name}` : "Running a tool");
    }
    if (t === "tool_result" || e.type === "tool_call_result") return "Thinking";
    if (e.type === "status" && !isNarration(e) && !isPlan(e) && e.content && !/^(Stream mode|Runtime event|Router|Coordinator) /.test(e.content) && !/started this turn\.$/.test(e.content)) {
      return e.content.replace(/[.…]+$/, "").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 70);
    }
    if (thinkingDelta(e)) return "Thinking";
    if (liveText(e) || e.type === "message" || e.type === "response") return "Writing";
  }
  return "";
}

function thinkingDelta(event: MessageEvent): boolean {
  const data = (event.data ?? {}) as Record<string, unknown>;
  return data.type === "generation_delta" && data.channel === "thinking";
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** One line that says where the run is: phase, worker progress and time so far. */
export function liveStatusLine(events: MessageEvent[], active: boolean, now: number = Date.now()): string {
  const times = events.map((e) => e.receivedAt).filter((t): t is number => typeof t === "number");
  const elapsed = times.length ? formatElapsed((active ? now : times[times.length - 1]) - times[0]) : "";
  const plan = planFromEvents(events);
  let phase = "";
  for (const event of events) {
    if (rawType(event) === "swarm_phase" && typeof event.data?.phase_name === "string") phase = event.data.phase_name;
  }
  const parts: string[] = [];
  if (active) {
    parts.push(phase || currentActivity(events) || "Working");
  } else {
    parts.push("Work log");
  }
  if (plan?.items.length) {
    const done = plan.items.filter((i) => i.state === "done" || i.state === "failed").length;
    parts.push(`${done} of ${plan.items.length} ${plan.items.length === 1 ? "task" : "tasks"} done`);
  }
  if (elapsed) parts.push(active ? elapsed : `took ${elapsed}`);
  return parts.join(" · ");
}

/** "Still waiting for <model> (45s)" and its kin: they feed the live line, never the trace. */
export function isWaitNotice(event: MessageEvent): boolean {
  if (event.type !== "status" && rawType(event) !== "status") return false;
  if (typeof event.data?.waiting_on === "string") return true;
  return /^(Still (waiting|running)\b|Waiting for your approval\b)/.test(event.content ?? "");
}

const TOOL_VERBS: Record<string, [string, string, string]> = {
  run_command: ["ran", "command", "commands"],
  install_tool: ["requested", "install", "installs"],
  read_file: ["read", "file", "files"],
  list_directory: ["listed", "directory", "directories"],
  glob: ["searched", "time", "times"],
  grep: ["searched", "time", "times"],
  edit_file: ["edited", "file", "files"],
  write_file: ["wrote", "file", "files"],
  git: ["ran", "git command", "git commands"],
  web_search: ["searched the web", "time", "times"],
  web_fetch: ["fetched", "page", "pages"],
  kb_search: ["searched the knowledge base", "time", "times"],
  Task: ["ran", "Pioneer", "Pioneers"],
  TodoWrite: ["updated", "plan", "plans"],
};

function toolName(event: MessageEvent): string {
  const n = event.data?.tool_name ?? event.data?.name;
  return typeof n === "string" ? n : "";
}

function toolFailed(event: MessageEvent): boolean {
  const body = String(event.data?.content ?? event.data?.result ?? "");
  return /^(Error|Refused|Denied)\b/i.test(body) || /\[exit (?!0\])\d+\]/.test(body) || event.data?.is_error === true;
}

/**
 * One line for a stretch of work, the way Claude Code writes it:
 * "Read 3 files, ran 2 commands, 1 failed". Counts tool starts by kind, in first-seen order.
 */
export function workSummary(events: MessageEvent[]): string {
  const counts = new Map<string, number>();
  let failed = 0;
  let thought = false;
  for (const e of events) {
    const t = rawType(e);
    if (t === "tool_start" || e.type === "tool_call_start") {
      const name = toolName(e) || "tool";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    } else if ((t === "tool_result" || e.type === "tool_call_result") && toolFailed(e)) {
      failed += 1;
    } else if (thinkingDelta(e) || e.type === "thought") {
      thought = true;
    }
  }
  const parts: string[] = [];
  for (const [name, n] of counts) {
    if (name === "TodoWrite") continue;
    const [verb, one, many] = TOOL_VERBS[name] ?? ["used", name, name];
    if (one === "time") parts.push(n === 1 ? verb : `${verb} ${n} times`);
    else parts.push(`${verb} ${n === 1 ? (/^[aeiou]/i.test(one) ? "an" : "a") : n} ${n === 1 ? one : many}`);
  }
  if (!parts.length && counts.has("TodoWrite")) parts.push("updated the plan");
  if (!parts.length && thought) parts.push("thought");
  if (!parts.length) parts.push("worked");
  if (failed) parts.push(`${failed} failed`);
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
