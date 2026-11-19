import { Jargon } from "../shared/Jargon";
import { ModelThinking, thinkingText } from "../chat/ModelThinking";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, MessageEvent } from "../../types/memex";
import { composerClearanceForViewport, dockHeightForPointer, dockWidthForPointer } from "./pioneers-layout";
import { activityPresentation, isPrivateThought } from "../../lib/workspace-outputs";
import { ToolPayload } from "../chat/LiveActivity";
import { PioneerEmblem } from "./pioneerArt";

export type PioneerState = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface PioneerActivity {
  id: string;
  text: string;
  kind: "status" | "tool" | "thought" | "result";
  at: number;
  event?: MessageEvent;
}

export interface PioneerWorker {
  worker_id: string;
  role: string;
  pioneer_name: string;
  pioneer_full_name?: string;
  pioneer_motto?: string;
  task: string;
  phase: string;
  state: PioneerState;
  parent_worker_id?: string;
  depth?: number;
  output?: string;
  activities: PioneerActivity[];
}

const ROLE_COLORS: Record<string, string> = {
  researcher: "#f59e0b",
  architect: "#60a5fa",
  coder: "#a78bfa",
  devops: "#34d399",
  analyst: "#22d3ee",
  verifier: "#fb7185",
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function key(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]+/g, ""); }
function labelParts(value: string): { name: string; role?: string } {
  const match = value.trim().match(/^(.*?)[\s:_-]+(researcher|architect|coder|devops|analyst|verifier)$/i);
  return match ? { name: match[1].trim(), role: match[2].toLowerCase() } : { name: value.trim() };
}
function rawType(event: MessageEvent): string {
  return String(event.data?.type ?? event.type ?? "").toLowerCase();
}
function stateFor(value: unknown): PioneerState {
  const valueText = String(value ?? "").toLowerCase();
  if (/(fail|error|blocked)/.test(valueText)) return "failed";
  if (/(complete|done|pass|accepted)/.test(valueText)) return "completed";
  if (/(cancel|abort)/.test(valueText)) return "cancelled";
  if (/(pending|queue|wait)/.test(valueText)) return "pending";
  return "running";
}

function activityKind(type: string, eventType?: string): PioneerActivity["kind"] {
  // The runtime labels its own events (thinking / tool / result / status / error);
  // trust that label before guessing from the wire type.
  const label = (eventType || "").toLowerCase();
  if (label === "thinking" || label === "thought") return "thought";
  if (label === "tool") return "tool";
  if (label === "result") return "result";
  if (type.includes("tool") || type.includes("command") || type.includes("file")) return "tool";
  if (type.includes("thought") || type.includes("reason")) return "thought";
  if (type.includes("result") || type.includes("complete") || type.includes("output")) return "result";
  return "status";
}

/** Convert the runtime's swarm event contract into the Theatre model. */
export function pioneersFromEvents(events: MessageEvent[]): PioneerWorker[] {
  const workers = new Map<string, PioneerWorker>();
  const aliases = new Map<string, string>();
  const ensure = (candidate: Record<string, unknown>, event?: MessageEvent): PioneerWorker | null => {
    const rawId = str(candidate.worker_id ?? candidate.workerId ?? candidate.id ?? candidate.agent_id ?? event?.agent_name ?? event?.pioneer_name);
    if (!rawId) return null;
    const rawName = str(candidate.pioneer_name ?? candidate.pioneerName ?? candidate.agent_name ?? candidate.name ?? event?.pioneer_name ?? event?.agent_name);
    const parts = rawName ? labelParts(rawName) : { name: "" };
    const inferredRole = str(candidate.role) ?? parts.role;
    // An id the roster already holds is that worker, whatever labels say: several
    // workers share a generic label like "swarm:researcher".
    const id = (workers.has(rawId) ? rawId : undefined)
      ?? aliases.get(key(rawId))
      ?? aliases.get(key(parts.name))
      ?? (inferredRole ? aliases.get(key(`${parts.name} ${inferredRole}`)) : undefined)
      ?? rawId;
    const prior = workers.get(id);
    const name = str(candidate.pioneer_name ?? candidate.pioneerName ?? candidate.name ?? event?.pioneer_name)
      ?? (parts.name || undefined)
      ?? prior?.pioneer_name
      ?? inferredRole
      ?? "Pioneer";
    const worker: PioneerWorker = {
      worker_id: id,
      role: inferredRole ?? prior?.role ?? "worker",
      pioneer_name: name,
      pioneer_full_name: str(candidate.pioneer_full_name ?? candidate.pioneerFullName) ?? prior?.pioneer_full_name,
      pioneer_motto: str(candidate.pioneer_motto ?? candidate.pioneerMotto) ?? prior?.pioneer_motto,
      task: str(candidate.task ?? candidate.current_task ?? candidate.description) ?? prior?.task ?? "Awaiting assignment",
      phase: str(candidate.phase ?? candidate.phase_name ?? candidate.phaseName) ?? prior?.phase ?? "1",
      // event_type labels activity (tool/thinking/result), not worker lifecycle.
      // Falling back to it here let a late tool trace resurrect a completed
      // worker as running and inflated the active total.
      state: prior && ["completed", "failed", "cancelled"].includes(prior.state)
        ? prior.state : stateFor(candidate.state ?? candidate.status ?? prior?.state ?? "running"),
      parent_worker_id: str(candidate.parent_worker_id ?? candidate.parentWorkerId ?? candidate.parent_id) ?? prior?.parent_worker_id,
      depth: typeof candidate.depth === "number" ? candidate.depth : prior?.depth,
      output: str(candidate.output ?? candidate.result) ?? prior?.output,
      activities: prior?.activities ?? [],
    };
    workers.set(id, worker);
    for (const alias of [rawId, name, `${name} ${worker.role}`, event?.agent_name, event?.pioneer_name]) {
      if (alias) aliases.set(key(alias), id);
    }
    return worker;
  };
  const append = (worker: PioneerWorker, event: MessageEvent, type: string) => {
    const thinking = thinkingText(event);
    if (thinking === undefined && isPrivateThought(event)) return;
    const payload = object(event.data);
    const eventType = str(payload.event_type ?? payload.kind);
    const isProgress = eventType === "progress" && thinking === undefined;
    const isTool = ["tool_start", "tool_progress", "tool_result", "tool_approval_needed"].includes(type) || event.type === "tool_call_start" || event.type === "tool_call_result" || ["tool", "tool_use", "tool_result", "tool_progress", "tool_approval_needed"].includes(eventType ?? "");
    const text = (thinking ?? event.content?.trim())
      || (isTool ? `${String(payload.tool_name ?? "Tool")} ${type === "tool_result" || event.type === "tool_call_result" ? "result" : "call"}` : "");
    if (!text && !isTool && !(isProgress && event.content)) return;
    const activity: PioneerActivity = {
      id: `${event.receivedAt ?? Date.now()}-${worker.worker_id}-${worker.activities.length}`,
      text: text.length > 240 ? `${text.slice(0, 237)}…` : text,
      kind: thinking !== undefined ? "thought" : isProgress ? "result" : activityKind(type, eventType),
      at: event.receivedAt ?? Date.now(),
      event,
    };
    const previous = worker.activities.at(-1);
    // Streamed answer text arrives one token per `progress` event. Join the run into
    // one entry, untrimmed (trimming each token is what ran words together).
    if (isProgress && previous?.event && str(object(previous.event.data).event_type) === "progress") {
      const combined = (previous.event.content ?? "") + (event.content ?? "");
      const shown = combined.trim();
      const merged = {
        ...previous,
        text: shown.length > 600 ? `…${shown.slice(-599)}` : shown,
        event: { ...event, content: combined },
      };
      workers.set(worker.worker_id, { ...worker, activities: [...worker.activities.slice(0, -1), merged] });
      return;
    }
    if (thinking !== undefined && previous?.event && thinkingText(previous.event) !== undefined) {
      const combined = thinkingText(previous.event)! + thinking;
      const merged = { ...previous, text: combined, event: { ...event, data: { ...event.data, type: "generation_delta", channel: "thinking", text: combined } } };
      workers.set(worker.worker_id, { ...worker, activities: [...worker.activities.slice(0, -1), merged] });
    } else {
      workers.set(worker.worker_id, { ...worker, activities: [...worker.activities, activity] });
    }
  };

  for (const event of events) {
    const data = object(event.data);
    const type = rawType(event);
    if (type === "swarm_task_list" || type === "swarm_workers" || Array.isArray(data.workers)) {
      const list = Array.isArray(data.workers) ? data.workers : Array.isArray(data.tasks) ? data.tasks : [];
      list.forEach((item) => ensure(object(item), event));
      continue;
    }
    const explicitWorkerId = str(data.worker_id ?? data.workerId ?? data.agent_id);
    const labelId = str(event.agent_name ?? event.pioneer_name);
    const aliasId = labelId ? aliases.get(key(labelId)) : undefined;
    const knownWorker = explicitWorkerId ?? aliasId;
    // Coordinator/system/status narration is control-plane activity, not a
    // Pioneer worker. Only explicit worker IDs or labels already bound to a
    // worker may create/update Rost entries.
    if (!knownWorker && type !== "swarm_worker_created" && !type.startsWith("swarm_worker_")) continue;
    // The event's own worker_id outranks any label alias (labels can be shared).
    const worker = ensure({ ...data, worker_id: knownWorker }, event);
    if (!worker) continue;
    const nextState = data.state ?? data.status ?? (type.includes("completed") || type.includes("failed") ? type : undefined);
    if (nextState) {
      const current = workers.get(worker.worker_id)!;
      const terminal = ["completed", "failed", "cancelled"].includes(current.state);
      const next = stateFor(nextState);
      if (!terminal || !["running", "pending"].includes(next)) {
        workers.set(worker.worker_id, { ...current, state: next });
      }
    }
    if (str(data.output ?? data.result)) workers.set(worker.worker_id, { ...workers.get(worker.worker_id)!, output: str(data.output ?? data.result) });
    append(workers.get(worker.worker_id)!, event, type);
  }
  return [...workers.values()];
}

function color(role: string) { return ROLE_COLORS[role.toLowerCase()] ?? "#94a3b8"; }
function phaseLabel(phase: string, workers: PioneerWorker[]) {
  if (!workers.length) return "Waiting for pioneers";
  if (workers.some((worker) => worker.state === "running")) return phase === "1" ? "Decomposing task" : `Phase ${phase} · pioneers working`;
  if (workers.every((worker) => worker.state === "completed")) return "Reviewing pioneer findings";
  if (workers.some((worker) => worker.state === "failed")) return "Recovering from pioneer failure";
  return `Phase ${phase} · assembling Rost`;
}

/** Summarize worker lifecycle separately from the overall assistant run. */
export function pioneerRunSummary(events: MessageEvent[], active: boolean): string {
  const workers = pioneersFromEvents(events);
  if (!workers.length) return active ? "No agents reported yet" : "No agents recorded";
  const running = workers.filter((worker) => worker.state === "running").length;
  const waiting = workers.filter((worker) => worker.state === "pending").length;
  const completed = workers.filter((worker) => worker.state === "completed").length;
  const failed = workers.filter((worker) => worker.state === "failed").length;
  const cancelled = workers.filter((worker) => worker.state === "cancelled").length;
  if (running) return `${running} agent${running === 1 ? "" : "s"} working${waiting ? ` · ${waiting} waiting` : ""}`;
  if (waiting) return `${waiting} agent${waiting === 1 ? "" : "s"} waiting`;
  if (active && completed + failed + cancelled === workers.length) return "Agents finished · coordinator still working";
  const parts = [completed && `${completed} completed`, failed && `${failed} failed`, cancelled && `${cancelled} cancelled`].filter(Boolean);
  return parts.join(" · ") || "No agents working";
}

const STATE_META: Record<PioneerState, { label: string; dot: string; text: string }> = {
  running: { label: "Working", dot: "bg-accent", text: "text-accent" },
  pending: { label: "Queued", dot: "bg-faint", text: "text-faint" },
  completed: { label: "Done", dot: "bg-emerald-400", text: "text-emerald-400" },
  failed: { label: "Failed", dot: "bg-rose-400", text: "text-rose-400" },
  cancelled: { label: "Stopped", dot: "bg-faint", text: "text-faint" },
};

function roleTitle(role: string) { return role ? role[0].toUpperCase() + role.slice(1) : "Pioneer"; }

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return "";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function elapsed(worker: PioneerWorker): string {
  const list = worker.activities;
  return list.length < 2 ? "" : duration(list.at(-1)!.at - list[0].at);
}

function toolCount(worker: PioneerWorker) { return worker.activities.filter((activity) => activity.kind === "tool").length; }

/** Collective summary of the crew, omitting empty buckets. */
export function crewSummary(workers: PioneerWorker[]): string {
  const count = (state: PioneerState) => workers.filter((worker) => worker.state === state).length;
  const parts = [
    count("running") && `${count("running")} working`,
    count("pending") && `${count("pending")} queued`,
    count("completed") && `${count("completed")} done`,
    count("failed") && `${count("failed")} failed`,
    count("cancelled") && `${count("cancelled")} stopped`,
  ].filter(Boolean);
  return parts.join(" · ") || "No crew yet";
}

/** One plain sentence for what a pioneer is doing right now, instead of the raw log line. */
export function nowLine(worker: PioneerWorker): string {
  if (worker.state === "pending") return "Waiting for a free seat";
  const last = worker.activities.at(-1);
  if (worker.state === "completed" && worker.output) return "Reported findings";
  if (!last) return worker.state === "running" ? "Getting oriented" : worker.output ? "Reported findings" : STATE_META[worker.state].label;
  if (last.kind === "thought") return "Thinking it through";
  if (last.kind === "result") return worker.state === "running" ? "Writing up findings" : "Reported findings";
  // Tool traces, whatever kind the runtime labelled them, read as the call, never its raw output.
  for (const activity of [...worker.activities].reverse()) {
    if (activity.kind === "thought") return "Thinking it through";
    if (!activity.event) continue;
    const tool = activityPresentation(activity.event);
    if (tool.tone === "tool") {
      const detail = tool.detail && tool.detail !== "Tool output" && tool.detail.length <= 60 ? ` · ${tool.detail}` : "";
      return `${tool.title.replace(/^Ran /, "Running ")}${detail}`;
    }
    if (tool.tone === "intent") return "Thinking it through";
    const text = activity.text.trim();
    if (text && text.length <= 120 && !text.includes("\n")) return text;
  }
  return worker.state === "running" ? "Working" : STATE_META[worker.state].label;
}

function Portrait({ worker, size = "md" }: { worker: Pick<PioneerWorker, "role" | "state">; size?: "sm" | "md" | "lg" }) {
  const accent = color(worker.role);
  const dims = size === "lg" ? "h-14 w-14 rounded-2xl" : size === "sm" ? "h-8 w-8 rounded-xl" : "h-10 w-10 rounded-xl";
  const icon = size === "lg" ? 26 : size === "sm" ? 14 : 18;
  const live = worker.state === "running";
  return <span aria-hidden className={`relative inline-flex ${dims} shrink-0 items-center justify-center`} style={{ color: accent }}>
    {live && <span className="pioneer-orbit absolute -inset-[2px] rounded-[inherit]" style={{ background: `conic-gradient(from 0deg, transparent 0 62%, ${accent} 100%)` }} />}
    <span className="absolute inset-0 rounded-[inherit] bg-surface2" />
    <span className="absolute inset-0 rounded-[inherit]" style={{ background: `${accent}18`, boxShadow: `inset 0 0 0 1px ${accent}55` }} />
    <span className="relative"><PioneerEmblem seat={worker.role} size={icon} /></span>
    {(worker.state === "completed" || worker.state === "failed") && <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface ${STATE_META[worker.state].dot}`} />}
  </span>;
}

function ArrivalBanner({ worker, onDone }: { worker: PioneerWorker; onDone: () => void }) {
  const accent = color(worker.role);
  useEffect(() => { const timer = window.setTimeout(onDone, 3200); return () => window.clearTimeout(timer); }, [onDone]);
  return <div className="fade-up mx-2.5 mt-2.5 flex shrink-0 items-center gap-3 rounded-xl border px-3 py-2" style={{ borderColor: `${accent}55`, background: `linear-gradient(90deg, ${accent}1f, transparent 80%)` }}>
    <Portrait worker={worker} />
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: accent }}>Joined the crew</div>
      <div className="truncate text-[12px] font-semibold text-text">{worker.pioneer_name} <span className="font-normal text-muted">· {worker.pioneer_full_name ?? roleTitle(worker.role)}</span></div>
      {worker.pioneer_motto && <div className="truncate text-[10.5px] italic text-muted">“{worker.pioneer_motto}”</div>}
    </div>
  </div>;
}

function AgentCard({ worker, selected, onClick, compact = false }: { worker: PioneerWorker; selected: boolean; onClick: () => void; compact?: boolean }) {
  const meta = STATE_META[worker.state];
  const accent = color(worker.role);
  const steps = toolCount(worker);
  const time = elapsed(worker);
  const stats = [steps && `${steps} step${steps === 1 ? "" : "s"}`, time].filter(Boolean).join(" · ");
  return <button type="button" onClick={onClick} aria-pressed={selected} className={`group flex w-full min-w-0 items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${selected ? "border-accent/50 bg-accent/10" : "border-border/60 bg-surface2/40 hover:border-border hover:bg-surface2"} ${worker.state === "cancelled" ? "opacity-60" : ""}`}>
    <Portrait worker={worker} size={compact ? "sm" : "md"} />
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2">
        <span className="truncate text-[12px] font-semibold text-text">{worker.pioneer_name}</span>
        <span className="shrink-0 text-[10.5px]" style={{ color: accent }}>{roleTitle(worker.role)}</span>
        <span className={`ml-auto flex shrink-0 items-center gap-1 text-[10.5px] ${meta.text}`}><span className={`h-1.5 w-1.5 rounded-full ${meta.dot} ${worker.state === "running" ? "status-dot-active" : ""}`} />{meta.label}</span>
      </span>
      {!compact && <span className="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-muted">{worker.task}</span>}
      <span className="mt-1 flex items-center gap-2 text-[10.5px]">
        <span className={`truncate ${worker.state === "running" ? "text-text/80" : "text-faint"}`}>{nowLine(worker)}</span>
        {stats && <span className="ml-auto shrink-0 tabular-nums text-faint">{stats}</span>}
      </span>
    </span>
  </button>;
}

type Beat = { kind: "tools"; items: PioneerActivity[] } | { kind: "single"; item: PioneerActivity };

/** Fold consecutive tool calls into one beat so the journey reads as steps, not a log. */
function beatsFor(activities: PioneerActivity[]): Beat[] {
  const out: Beat[] = [];
  for (const activity of activities) {
    const last = out.at(-1);
    if (activity.kind === "tool" && last?.kind === "tools") last.items.push(activity);
    else if (activity.kind === "tool") out.push({ kind: "tools", items: [activity] });
    else out.push({ kind: "single", item: activity });
  }
  return out;
}

function ToolRow({ activity }: { activity: PioneerActivity }) {
  const tool = activity.event ? activityPresentation(activity.event) : undefined;
  const detail = tool?.detail && tool.detail !== "Tool output" ? tool.detail : undefined;
  const hasPayload = Boolean(tool && (tool.input || tool.command || tool.output));
  const head = <><span className="text-text/90">{tool?.title ?? activity.text}</span>{detail && <span className="ml-1 text-faint">{detail}</span>}</>;
  if (!hasPayload || !tool) return <li className="truncate text-[10.5px] leading-5">{head}</li>;
  return <li className="text-[10.5px] leading-5"><details>
    <summary className="cursor-pointer truncate marker:text-faint">{head}</summary>
    <div className="mt-1 rounded-md border border-border/60 bg-surface2/40 px-2 py-1">
      {tool.input ? <ToolPayload label="Input" value={tool.input} /> : tool.command && <ToolPayload label="Input" value={tool.command} />}
      {tool.output && <ToolPayload label="Output" value={tool.output} />}
    </div>
  </details></li>;
}

function JourneyBeat({ beat, accent, latest }: { beat: Beat; accent: string; latest: boolean }) {
  const dot = <span className={`absolute -left-[5px] top-1.5 h-2 w-2 rounded-full border border-surface ${latest ? "status-dot-active" : ""}`} style={{ background: latest ? accent : `${accent}80` }} />;
  if (beat.kind === "tools") {
    const label = `Used ${beat.items.length} tool${beat.items.length === 1 ? "" : "s"}`;
    const rows = <ul className="mt-0.5 space-y-0.5">{beat.items.map((item) => <ToolRow key={item.id} activity={item} />)}</ul>;
    return <li className="relative pl-3">{dot}
      {beat.items.length > 3 && !latest
        ? <details><summary className="cursor-pointer text-[10.5px] font-medium text-muted">{label}</summary>{rows}</details>
        : <><div className="text-[10.5px] font-medium text-muted">{label}</div>{rows}</>}
    </li>;
  }
  const { item } = beat;
  if (item.event && thinkingText(item.event) !== undefined) return <li className="relative pl-3">{dot}<ModelThinking events={[item.event]} /></li>;
  if (item.kind === "result") return <li className="relative pl-3">{dot}<div className="text-[10.5px] font-medium text-muted">Drafting</div><div className="mt-0.5 whitespace-pre-wrap text-[11px] leading-4 text-text/85">{item.text}</div></li>;
  return <li className="relative pl-3 text-[11px] leading-4 text-muted">{dot}{item.text}</li>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="border-b border-border/60 px-3.5 py-3"><h4 className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-faint">{title}</h4>{children}</section>;
}

function Detail({ worker, onClose }: { worker: PioneerWorker; onClose: () => void }) {
  const accent = color(worker.role);
  const meta = STATE_META[worker.state];
  const beats = useMemo(() => beatsFor(worker.activities), [worker.activities]);
  const [visibleCount, setVisibleCount] = useState(12);
  useEffect(() => setVisibleCount(12), [worker.worker_id]);
  const visible = beats.slice(-visibleCount);
  return <div className="flex h-full min-w-0 flex-col border-l border-border/60 bg-surface">
    <div className="flex items-start gap-3 border-b border-border/60 px-3.5 py-3" style={{ background: `linear-gradient(180deg, ${accent}14, transparent)` }}>
      <Portrait worker={worker} size="lg" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-text">{worker.pioneer_name}</div>
        {worker.pioneer_full_name && worker.pioneer_full_name !== worker.pioneer_name && <div className="truncate text-[11px] text-muted">{worker.pioneer_full_name}</div>}
        <div className="mt-1 flex items-center gap-2 text-[10.5px]">
          <span className="rounded-md px-1.5 py-0.5" style={{ color: accent, background: `${accent}1a` }}>{roleTitle(worker.role)}</span>
          <span className={`flex items-center gap-1 ${meta.text}`}><span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />{meta.label}</span>
          {elapsed(worker) && <span className="tabular-nums text-faint">{elapsed(worker)}</span>}
        </div>
        {worker.pioneer_motto && <div className="mt-1.5 text-[10.5px] italic text-muted">“{worker.pioneer_motto}”</div>}
      </div>
      <button onClick={onClose} className="rounded-md px-1.5 text-faint hover:bg-surface2 hover:text-text" aria-label="Close pioneer details">×</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Section title="Assignment"><p className="text-[11.5px] leading-5 text-text">{worker.task}</p></Section>
      {worker.state === "running" && <Section title="Now"><p className="flex items-center gap-2 text-[11.5px] text-text"><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent status-dot-active" />{nowLine(worker)}</p></Section>}
      {worker.output && <Section title="Findings"><div className="whitespace-pre-wrap rounded-lg border border-border/60 bg-surface2/50 p-2.5 text-[11.5px] leading-5 text-text">{worker.output}</div></Section>}
      <section className="px-3.5 py-3">
        <h4 className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-faint">Journey</h4>
        {beats.length ? <>
          {beats.length > visible.length && <button type="button" onClick={() => setVisibleCount((count) => count + 12)} className="mb-2 text-[10.5px] text-accent hover:underline">Show {beats.length - visible.length} earlier steps</button>}
          <ol className="ml-1 space-y-2.5 border-l border-border/60">{visible.map((beat, index) => <JourneyBeat key={beat.kind === "tools" ? beat.items[0].id : beat.item.id} beat={beat} accent={accent} latest={worker.state === "running" && index === visible.length - 1} />)}</ol>
        </> : <p className="text-[11px] text-faint">{worker.state === "pending" ? `${worker.pioneer_name} is queued and hasn't started yet.` : `No updates yet. ${worker.pioneer_name} is getting oriented.`}</p>}
      </section>
    </div>
  </div>;
}

function OrgCard({ label, seat, detail, live, selected, onClick }: { label: string; seat: string; detail: string; accent?: string; live?: boolean; selected?: boolean; onClick?: () => void }) {
  return <button type="button" onClick={onClick} aria-pressed={selected} className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${selected ? "border-accent/50 bg-accent/10" : "border-border/60 bg-surface2/40 hover:bg-surface2"}`}>
    <Portrait worker={{ role: seat, state: live ? "running" : "pending" }} size="sm" />
    <span className="min-w-0"><span className="block truncate text-[11.5px] font-semibold text-text">{label}</span><span className="block truncate text-[10.5px] text-muted">{detail}</span></span>
  </button>;
}

const CONTROL_IDS = { coordinator: "__coordinator", system: "__system" } as const;

/** Keep the dock scoped to the latest assistant run instead of reviving workers
 * from an earlier Collective when a later Code or Chat run has no worker events. */
export function eventsForLatestAssistantRun(messages: Pick<ChatMessage, "role" | "events">[]): MessageEvent[] {
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  return latestAssistant?.events ?? [];
}

export function controlActivitiesFromEvents(events: MessageEvent[], control: keyof typeof CONTROL_IDS): PioneerActivity[] {
  const isCoordinator = control === "coordinator";
  return events.flatMap((event, index) => {
    const actor = String(event.agent_name ?? event.pioneer_name ?? event.data?.agent_name ?? event.data?.pioneer_name ?? "");
    const belongs = isCoordinator
      ? /coordinator/i.test(actor)
      : /system/i.test(actor) || (!actor && (rawType(event) === "status" || rawType(event) === "stream_complete" || rawType(event) === "cancelled"));
    if (!belongs || !event.content?.trim()) return [];
    return [{
      id: `${event.receivedAt ?? index}-${control}-${index}`,
      text: event.content.trim().slice(0, 240),
      kind: activityKind(rawType(event), str(event.data?.event_type)),
      at: event.receivedAt ?? 0,
    }];
  });
}

function ControlDetail({ label, seat, activities, onClose }: { label: string; seat: string; activities: PioneerActivity[]; onClose: () => void }) {
  const accent = color(seat);
  return <div className="flex h-full min-w-0 flex-col border-l border-border/60 bg-surface">
    <div className="flex items-center gap-3 border-b border-border/60 px-3.5 py-3">
      <Portrait worker={{ role: seat, state: "pending" }} />
      <div className="min-w-0 flex-1"><div className="text-[13px] font-semibold text-text">{label}</div><div className="text-[10.5px] text-muted">Runs the crew. Separate from pioneer work.</div></div>
      <button onClick={onClose} className="rounded-md px-1.5 text-faint hover:bg-surface2 hover:text-text" aria-label={`Close ${label} details`}>×</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
      {activities.length
        ? <ol className="ml-1 space-y-2.5 border-l border-border/60">{activities.slice(-40).map((activity) => <li key={activity.id} className="relative pl-3 text-[11px] leading-4 text-muted"><span className="absolute -left-[5px] top-1.5 h-2 w-2 rounded-full border border-surface" style={{ background: `${accent}90` }} />{activity.text}</li>)}</ol>
        : <p className="text-[11px] text-faint">No recorded activity yet.</p>}
    </div>
  </div>;
}

function WorkerTree({ workers, selected, onSelect, parentId, depth = 0 }: {
  workers: PioneerWorker[];
  selected: string | null;
  onSelect: (id: string) => void;
  parentId?: string;
  depth?: number;
}) {
  const ids = new Set(workers.map((worker) => worker.worker_id));
  const children = workers.filter((worker) => {
    const parent = worker.parent_worker_id;
    if (parentId) return parent === parentId;
    return !parent || !ids.has(parent);
  });
  if (!children.length) return null;
  return <div className={depth > 0 ? "ml-5 mt-2 space-y-2 border-l border-border/60 pl-2.5" : "space-y-2"}>{children.map((worker) => <div key={worker.worker_id} data-worker-id={worker.worker_id} data-parent-worker-id={worker.parent_worker_id}>
    <AgentCard worker={worker} selected={selected === worker.worker_id} onClick={() => onSelect(worker.worker_id)} />
    <WorkerTree workers={workers} selected={selected} onSelect={onSelect} parentId={worker.worker_id} depth={depth + 1} />
  </div>)}</div>;
}

function AgentDock({
  active, activeCount, totalCount, coordinatorDetail, systemDetail, spawnedAgents, subAgents,
  dockWidth, dockHeight, onWidthResizeStart, onHeightResizeStart, onFullPanel, onHide, onSelect,
}: {
  active: boolean;
  activeCount: number;
  totalCount: number;
  coordinatorDetail: string;
  systemDetail: string;
  spawnedAgents: PioneerWorker[];
  subAgents: PioneerWorker[];
  dockWidth: number;
  dockHeight: number;
  onWidthResizeStart: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onHeightResizeStart: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onFullPanel: () => void;
  onHide: () => void;
  onSelect: (workerId: string) => void;
}) {
  const live = [...spawnedAgents, ...subAgents];
  return <div aria-label="Agent Dock" style={{ width: dockWidth, height: dockHeight }} className="fixed bottom-[calc(var(--memex-composer-clearance,112px)+0.75rem)] right-3 z-30 max-h-[min(40vh,calc(100vh-var(--memex-composer-clearance,112px)-1.5rem))] max-w-[calc(100vw-1.5rem)] min-h-0 overflow-y-auto rounded-2xl border border-border/60 bg-surface/95 p-3 shadow-2xl backdrop-blur">
    <button type="button" aria-label="Resize Agent Dock width" title="Drag to resize Agent Dock width" onPointerDown={onWidthResizeStart} className="absolute -left-1 top-3 z-20 h-[calc(100%-1.5rem)] w-2 touch-none cursor-ew-resize rounded hover:bg-accent/20 focus:outline-none focus:bg-accent/20" />
    <button type="button" aria-label="Resize Agent Dock height" title="Drag to resize Agent Dock height" onPointerDown={onHeightResizeStart} className="absolute left-3 -top-1 z-20 h-2 w-[calc(100%-1.5rem)] touch-none cursor-ns-resize rounded hover:bg-accent/20 focus:outline-none focus:bg-accent/20" />
    <div className="mb-2 flex items-center gap-2">
      <span className={`h-2 w-2 rounded-full ${active ? "status-dot-active bg-accent" : "bg-emerald-400"}`} />
      <span className="text-[12px] font-semibold text-text"><Jargon term="pioneers">Pioneers</Jargon></span>
      <span className="truncate text-[10.5px] text-faint">{activeCount} working{totalCount !== activeCount ? ` of ${totalCount}` : ""}</span>
      <div className="ml-auto flex items-center gap-1.5">
        <button type="button" onClick={onFullPanel} className="rounded-md border border-border/60 px-2 py-0.5 text-[10.5px] text-muted hover:bg-surface2 hover:text-text">Full panel</button>
        <button type="button" onClick={onHide} className="rounded-md px-1.5 text-faint hover:bg-surface2 hover:text-text" aria-label="Hide Pioneers">×</button>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-2"><OrgCard label="Coordinator" seat="coordinator" detail={coordinatorDetail} live={active} onClick={() => onSelect(CONTROL_IDS.coordinator)} /><OrgCard label="System" seat="system" detail={systemDetail} live={active} onClick={() => onSelect(CONTROL_IDS.system)} /></div>
    {live.length
      ? <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">{live.map((worker) => <AgentCard key={worker.worker_id} worker={worker} selected={false} compact onClick={() => onSelect(worker.worker_id)} />)}</div>
      : <div className="py-2 text-[11px] text-faint">No pioneers are working right now.</div>}
  </div>;
}

export function PioneersView({
  events,
  active,
  workspaceKey = "global",
  embedded = false,
  onPopOut,
}: {
  events: MessageEvent[];
  active: boolean;
  workspaceKey?: string;
  embedded?: boolean;
  /** When provided, shows a Pop out action that opens this run in a separate native window. */
  onPopOut?: () => void;
}) {
  const workers = useMemo(() => pioneersFromEvents(events), [events]);
  const coordinatorActivities = useMemo(() => controlActivitiesFromEvents(events, "coordinator"), [events]);
  const systemActivities = useMemo(() => controlActivitiesFromEvents(events, "system"), [events]);
  const [panelOpen, setPanelOpen] = useState(() => {
    try { return localStorage.getItem(`memex.layout.pioneersPanel:${workspaceKey}`) !== "0"; } catch { return true; }
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [arrivalIndex, setArrivalIndex] = useState(0);
  const [dockMode, setDockMode] = useState(() => {
    try { return localStorage.getItem(`memex.layout.pioneersDockMode:${workspaceKey}`) === "1"; } catch { return false; }
  });
  const [panelWidth, setPanelWidth] = useState(() => {
    try { return Math.min(720, Math.max(330, Number(localStorage.getItem(`memex.layout.pioneersWidth:${workspaceKey}`)) || 460)); } catch { return 460; }
  });
  const [dockWidth, setDockWidth] = useState(() => {
    try { return Math.min(720, Math.max(300, Number(localStorage.getItem(`memex.layout.pioneersDockWidth:${workspaceKey}`)) || 560)); } catch { return 560; }
  });
  const [dockHeight, setDockHeight] = useState(() => {
    try { return Math.min(600, Math.max(120, Number(localStorage.getItem(`memex.layout.pioneersDockHeight:${workspaceKey}`)) || 220)); } catch { return 220; }
  });
  const [resizing, setResizing] = useState(false);
  const [dockResizing, setDockResizing] = useState<"width" | "height" | null>(null);
  const [composerClearance, setComposerClearance] = useState(112);
  const seenIds = useRef<string[]>([]);
  const currentIds = workers.map((worker) => worker.worker_id);
  useEffect(() => {
    const unseen = currentIds.filter((id) => !seenIds.current.includes(id));
    if (unseen.length) {
      seenIds.current = [...seenIds.current, ...unseen];
      setArrivalIndex((index) => Math.max(index, seenIds.current.length - unseen.length));
      // A user who hid Pioneers should not have the panel reopen itself every
      // time a worker arrives. The explicit visibility preference is the source
      // of truth; first-run sessions still open automatically when work starts.
      try {
        if (localStorage.getItem(`memex.layout.pioneersPanel:${workspaceKey}`) !== "0") setPanelOpen(true);
      } catch { setPanelOpen(true); }
    }
  }, [currentIds.join("|")]);
  useEffect(() => {
    try { const saved = Number(localStorage.getItem(`memex.layout.pioneersWidth:${workspaceKey}`)); if (saved) setPanelWidth(Math.min(720, Math.max(330, saved))); } catch { /* storage unavailable */ }
  }, [workspaceKey]);
  useEffect(() => {
    try {
      const savedWidth = Number(localStorage.getItem(`memex.layout.pioneersDockWidth:${workspaceKey}`));
      const savedHeight = Number(localStorage.getItem(`memex.layout.pioneersDockHeight:${workspaceKey}`));
      if (savedWidth) setDockWidth(Math.min(720, Math.max(300, savedWidth)));
      if (savedHeight) setDockHeight(Math.min(600, Math.max(120, savedHeight)));
    } catch { /* storage unavailable */ }
  }, [workspaceKey]);
  useEffect(() => {
    try {
      setPanelOpen(localStorage.getItem(`memex.layout.pioneersPanel:${workspaceKey}`) !== "0");
      setDockMode(localStorage.getItem(`memex.layout.pioneersDockMode:${workspaceKey}`) === "1");
    } catch { setPanelOpen(true); setDockMode(false); }
  }, [workspaceKey]);
  useEffect(() => {
    try { localStorage.setItem(`memex.layout.pioneersWidth:${workspaceKey}`, String(panelWidth)); } catch { /* storage unavailable */ }
  }, [panelWidth, workspaceKey]);
  useEffect(() => {
    try {
      localStorage.setItem(`memex.layout.pioneersDockWidth:${workspaceKey}`, String(dockWidth));
      localStorage.setItem(`memex.layout.pioneersDockHeight:${workspaceKey}`, String(dockHeight));
    } catch { /* storage unavailable */ }
  }, [dockWidth, dockHeight, workspaceKey]);
  useEffect(() => {
    try {
      localStorage.setItem(`memex.layout.pioneersPanel:${workspaceKey}`, panelOpen ? "1" : "0");
      localStorage.setItem(`memex.layout.pioneersDockMode:${workspaceKey}`, dockMode ? "1" : "0");
    } catch { /* storage unavailable */ }
  }, [panelOpen, dockMode, workspaceKey]);
  useEffect(() => {
    if (!resizing) return;
    const resizePanel = (event: PointerEvent) => setPanelWidth(Math.round(Math.min(720, Math.max(330, window.innerWidth - event.clientX))));
    const stop = () => setResizing(false);
    window.addEventListener("pointermove", resizePanel);
    window.addEventListener("pointerup", stop);
    return () => { window.removeEventListener("pointermove", resizePanel); window.removeEventListener("pointerup", stop); };
  }, [resizing]);
  useEffect(() => {
    if (!dockResizing) return;
    const resizeDock = (event: PointerEvent) => {
      if (dockResizing === "width") setDockWidth(dockWidthForPointer(event.clientX, window.innerWidth));
      else setDockHeight(dockHeightForPointer(event.clientY, window.innerHeight, composerClearance));
    };
    const stop = () => setDockResizing(null);
    window.addEventListener("pointermove", resizeDock);
    window.addEventListener("pointerup", stop);
    return () => { window.removeEventListener("pointermove", resizeDock); window.removeEventListener("pointerup", stop); };
  }, [dockResizing, composerClearance]);
  useEffect(() => {
    const composer = document.querySelector<HTMLElement>(".memex-composer");
    if (!composer) return;
    const update = () => {
      // Reserve the space from the viewport bottom to the composer's top edge,
      // not merely the composer's height. The composer can move upward when a
      // terminal/browser split opens, and height-only clearance lets the dock
      // overlap that lower pane or the prompt.
      const rect = composer.getBoundingClientRect();
      const clearance = composerClearanceForViewport(window.innerHeight, rect.top);
      setComposerClearance(clearance);
      document.documentElement.style.setProperty("--memex-composer-clearance", `${clearance}px`);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("memex:layout-change", update);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(composer);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("memex:layout-change", update);
      document.documentElement.style.removeProperty("--memex-composer-clearance");
    };
  }, [workspaceKey, events.length]);

  if (!workers.length && !coordinatorActivities.length && !systemActivities.length) {
    const status = active
      ? "Run active · no agent workers reported yet"
      : "No agent activity recorded for this run";
    if (embedded) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-muted" role="status">
          <p className="font-medium text-text">{status}</p>
          <p className="mt-1 text-[11px] text-faint">Agent activity appears here when the coordinator dispatches workers.</p>
        </div>
      );
    }
    if (active) return <div className="p-4 text-center text-xs text-muted" role="status">{status}</div>;
    return null;
  }

  const arrival = workers[arrivalIndex] ?? null;
  const selectedWorker = selected ? workers.find((worker) => worker.worker_id === selected) : null;
  const selectedControl = selected === CONTROL_IDS.coordinator ? "coordinator" : selected === CONTROL_IDS.system ? "system" : null;
  const phase = workers.map((worker) => Number(worker.phase) || 1).sort((a, b) => b - a)[0]?.toString() ?? "1";
  const activeCount = workers.filter((worker) => worker.state === "running").length;
  const visible = embedded || panelOpen;

  // Keep every active worker reachable. The dock is scrollable and should not
  // silently hide a fourth builder or a nested critic from the user.
  const liveWorkers = workers.filter((worker) => worker.state === "running");
  const spawnedAgents = liveWorkers.filter((worker) => !worker.parent_worker_id && !(worker.depth && worker.depth > 0));
  const subAgents = liveWorkers.filter((worker) => Boolean(worker.parent_worker_id) || Boolean(worker.depth && worker.depth > 0));
  const latestFor = (predicate: (event: MessageEvent) => boolean) => [...events].reverse().find((event) => predicate(event) && event.content?.trim())?.content.trim();
  const terminal = [...events].reverse().find((event) => event.data?.type === "stream_complete" || event.data?.type === "cancelled");
  const terminalDetail = !active ? terminal?.content : undefined;
  const coordinatorDetail = terminalDetail ?? latestFor((event) => /coordinator/i.test(String(event.agent_name ?? event.pioneer_name ?? event.data?.agent_name ?? ""))) ?? (active ? "Orchestrating the current run" : "No active run");
  const systemDetail = terminalDetail ?? latestFor((event) => /system/i.test(String(event.agent_name ?? event.data?.agent_name ?? "")) || rawType(event) === "status") ?? "Runtime connected";

  if (!visible && !embedded) {
    return (
      <button
        onClick={() => setPanelOpen(true)}
        className="fixed bottom-[calc(var(--memex-composer-clearance,112px)+0.75rem)] right-3 z-30 rounded-full border border-accent/40 bg-surface px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-accent shadow-lg"
      >
        Show Pioneers · {workers.length}
      </button>
    );
  }

  if (dockMode) {
    const dockEl = (
      <AgentDock
        active={active}
        activeCount={activeCount}
        totalCount={workers.length}
        coordinatorDetail={coordinatorDetail}
        systemDetail={systemDetail}
        spawnedAgents={spawnedAgents}
        subAgents={subAgents}
        dockWidth={dockWidth}
        dockHeight={dockHeight}
        onWidthResizeStart={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDockResizing("width"); }}
        onHeightResizeStart={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDockResizing("height"); }}
        onFullPanel={() => setDockMode(false)}
        onHide={() => { setDockMode(false); if (!embedded) setPanelOpen(false); }}
        onSelect={(workerId) => { setSelected(workerId); setDockMode(false); }}
      />
    );
    if (embedded) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-xs text-muted">
          <span>Pioneers docked in floating window.</span>
          <button onClick={() => setDockMode(false)} className="mt-3 px-3 py-1.5 rounded-md bg-surface2 border border-border/60 hover:bg-surface3 text-accent transition-colors">
            Restore to Side Panel
          </button>
          {dockEl}
        </div>
      );
    }
    return dockEl;
  }

  const content = (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${active ? "status-dot-active bg-accent" : "bg-emerald-400"}`} />
        <span className="text-[12px] font-semibold text-text"><Jargon term="pioneers">Pioneers</Jargon></span>
        <span className="min-w-0 truncate text-[11px] text-faint">{phaseLabel(phase, workers)}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => setDockMode(true)} className="rounded-md border border-border/60 px-2 py-0.5 text-[10.5px] text-muted hover:bg-surface2 hover:text-text">
            Agent Dock
          </button>
          {onPopOut && (
            <button type="button" onClick={onPopOut} title="Open this run in a separate window" className="rounded-md border border-border/60 px-2 py-0.5 text-[10.5px] text-muted hover:bg-surface2 hover:text-text">
              Pop out
            </button>
          )}
          {!embedded && (
            <button type="button" onClick={() => setPanelOpen(false)} className="rounded-md px-1.5 text-faint hover:bg-surface2 hover:text-text" aria-label="Hide Pioneers panel">×</button>
          )}
        </div>
      </div>
      {arrival && arrivalIndex < workers.length && active && (
        <ArrivalBanner key={arrival.worker_id} worker={arrival} onDone={() => setArrivalIndex((index) => Math.min(index + 1, workers.length))} />
      )}
      <div id="pioneers-tree" className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className={`min-w-0 overflow-y-auto ${(selectedWorker || selectedControl) ? "w-[50%]" : "w-full"}`}>
          <div className="grid grid-cols-2 gap-2 p-2.5">
            <OrgCard label="Coordinator" seat="coordinator" detail={coordinatorDetail} live={active} selected={selectedControl === "coordinator"} onClick={() => setSelected(selected === CONTROL_IDS.coordinator ? null : CONTROL_IDS.coordinator)} />
            <OrgCard label="System" seat="system" detail={systemDetail} live={active} selected={selectedControl === "system"} onClick={() => setSelected(selected === CONTROL_IDS.system ? null : CONTROL_IDS.system)} />
          </div>
          <div className="flex items-baseline justify-between px-3.5 pb-1.5 pt-1">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-faint">Crew</span>
            <span className="text-[10.5px] tabular-nums text-faint">{crewSummary(workers)}</span>
          </div>
          <div className="px-2.5 pb-3">
            <WorkerTree workers={workers} selected={selected} onSelect={(id) => setSelected(selected === id ? null : id)} />
          </div>
        </div>
        {selectedWorker && (
          <div className="w-[50%] min-w-0 overflow-hidden">
            <Detail worker={selectedWorker} onClose={() => setSelected(null)} />
          </div>
        )}
        {selectedControl && (
          <div className="w-[50%] min-w-0 overflow-hidden">
            <ControlDetail label={selectedControl === "coordinator" ? "Coordinator" : "System"} seat={selectedControl} activities={selectedControl === "coordinator" ? coordinatorActivities : systemActivities} onClose={() => setSelected(null)} />
          </div>
        )}
      </div>
    </>
  );

  if (embedded) {
    return <div className="flex h-full min-w-0 w-full flex-col overflow-hidden">{content}</div>;
  }

  return (
    <aside
      aria-label="Pioneers"
      style={{ width: panelWidth }}
      className={`relative flex h-full max-w-[calc(100vw-360px)] shrink-0 overflow-hidden border-l border-border/60 bg-surface ${resizing ? "select-none" : "transition-[width] duration-300"}`}
    >
      <button
        type="button"
        aria-label="Resize Pioneers panel"
        title="Drag to resize Pioneers"
        onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setResizing(true); }}
        className="absolute -left-1 top-0 z-20 h-full w-2 touch-none cursor-col-resize hover:bg-accent/20 focus:outline-none focus:bg-accent/20"
      />
      <div className="flex h-full min-w-0 w-full flex-col">{content}</div>
    </aside>
  );
}
