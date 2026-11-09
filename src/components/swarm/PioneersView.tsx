import { ModelThinking, thinkingText } from "../chat/ModelThinking";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, MessageEvent } from "../../types/memex";
import { composerClearanceForViewport, dockHeightForPointer, dockWidthForPointer } from "./pioneers-layout";
import { activityPresentation, isPrivateThought } from "../../lib/workspace-outputs";
import { ToolPayload } from "../chat/LiveActivity";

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
    const id = aliases.get(key(rawId))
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
    const isTool = ["tool_start", "tool_progress", "tool_result", "tool_approval_needed"].includes(type) || event.type === "tool_call_start" || event.type === "tool_call_result" || ["tool", "tool_use", "tool_result", "tool_progress", "tool_approval_needed"].includes(eventType ?? "");
    const text = (thinking ?? event.content?.trim())
      || (isTool ? `${String(payload.tool_name ?? "Tool")} ${type === "tool_result" || event.type === "tool_call_result" ? "result" : "call"}` : "");
    if (!text && !isTool) return;
    const activity: PioneerActivity = {
      id: `${event.receivedAt ?? Date.now()}-${worker.worker_id}-${worker.activities.length}`,
      text: text.length > 240 ? `${text.slice(0, 237)}…` : text,
      kind: thinking !== undefined ? "thought" : activityKind(type, eventType),
      at: event.receivedAt ?? Date.now(),
      event,
    };
    const previous = worker.activities.at(-1);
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
    const worker = ensure({ ...data, worker_id: aliasId ?? knownWorker }, event);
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

function Portrait({ worker, large = false }: { worker: PioneerWorker; large?: boolean }) {
  const accent = color(worker.role);
  const initials = worker.pioneer_name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  return <div className={`${large ? "h-16 w-16 text-xl" : "h-10 w-10 text-xs"} relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 font-black`} style={{ borderColor: `${accent}99`, color: accent, background: `${accent}18`, boxShadow: `0 0 22px ${accent}25` }}>
    <span>{initials || "P"}</span>
    <span className="absolute inset-0 opacity-20" style={{ background: `repeating-linear-gradient(135deg, transparent 0 4px, ${accent} 5px 6px)` }} />
  </div>;
}

function LanyardCard({ worker, onDone }: { worker: PioneerWorker; onDone: () => void }) {
  const accent = color(worker.role);
  useEffect(() => { const timer = window.setTimeout(onDone, 4200); return () => window.clearTimeout(timer); }, [onDone]);
  return <div className="pioneer-lanyard flex h-full flex-col items-center justify-center py-4">
    <div className="h-10 w-px bg-white/30" />
    <div className="relative w-[min(270px,90%)] overflow-hidden rounded-xl border bg-surface shadow-2xl" style={{ borderColor: `${accent}70`, boxShadow: `0 20px 50px #0008, 0 0 0 1px ${accent}20` }}>
      <div className="h-1" style={{ background: `linear-gradient(90deg, transparent, ${accent}, white, ${accent}, transparent)` }} />
      <div className="border-b px-4 py-2" style={{ borderColor: `${accent}30`, background: `${accent}12` }}><div className="flex items-center justify-between text-[9px] font-black uppercase tracking-[0.25em] text-faint"><span>Memex</span><span style={{ color: accent }}>Pioneer Division</span></div><div className="mt-1 text-[8px] font-mono text-faint">AGENT CREDENTIAL · ACTIVE SESSION</div></div>
      <div className="flex gap-3 px-4 py-4"><div><Portrait worker={worker} large /><div className="mt-1 text-center text-[7px] font-mono text-faint">PHOTO ID</div></div><div className="min-w-0 flex-1"><div className="text-sm font-black text-text">{worker.pioneer_name}</div><div className="mt-0.5 truncate text-[10px] text-muted">{worker.pioneer_full_name ?? worker.role}</div><span className="mt-2 inline-flex rounded px-2 py-0.5 text-[9px] font-bold uppercase" style={{ color: accent, background: `${accent}20`, border: `1px solid ${accent}50` }}>{worker.role}</span><div className="mt-3 text-[8px] font-mono uppercase text-faint">Clearance · active</div><div className="mt-1 text-[8px] font-mono uppercase text-faint">Phase · {worker.phase}</div></div></div>
      {worker.pioneer_motto && <div className="mx-4 mb-3 border-l-2 px-2 py-1.5 text-[9px] italic text-muted" style={{ borderColor: `${accent}70`, background: `${accent}0d` }}>“{worker.pioneer_motto}”</div>}
      <div className="flex items-center justify-between border-t px-4 py-2 text-[8px] font-mono text-faint" style={{ borderColor: `${accent}25` }}><span>{worker.worker_id.slice(-10).toUpperCase()}</span><span style={{ color: accent }}>● ACTIVE</span></div>
    </div>
  </div>;
}

function Badge({ worker, selected, onClick }: { worker: PioneerWorker; selected: boolean; onClick: () => void }) {
  const accent = color(worker.role);
  return <button onClick={onClick} className={`group relative flex w-full items-center gap-3 border-b px-4 py-3 text-left transition-colors hover:bg-surface2 ${selected ? "bg-surface2" : ""}`}><span className="h-9 w-0.5 rounded-full" style={{ background: worker.state === "running" ? accent : worker.state === "completed" ? "#34d399" : worker.state === "failed" ? "#fb7185" : "#64748b" }} /><Portrait worker={worker} /><span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-xs font-bold text-text">{worker.pioneer_name}</span><span className="text-[9px] uppercase tracking-widest" style={{ color: accent }}>{worker.role}</span></span><span className="mt-0.5 block truncate text-[10px] text-muted">{worker.task}</span><span className="mt-1 block text-[9px] uppercase tracking-widest" style={{ color: worker.state === "running" ? accent : undefined }}>{worker.state === "running" ? "Working" : worker.state}</span></span><span className="text-xs text-faint transition-transform group-hover:translate-x-0.5">›</span></button>;
}

function Detail({ worker, onClose }: { worker: PioneerWorker; onClose: () => void }) {
  const accent = color(worker.role);
  const [visibleActivityCount, setVisibleActivityCount] = useState(20);
  useEffect(() => setVisibleActivityCount(20), [worker.worker_id]);
  const visibleActivities = worker.activities.slice(-visibleActivityCount);
  return <div className="flex h-full min-w-0 flex-col border-l border-border/60 bg-surface">
    <div className="flex items-center justify-between border-b border-border/60 px-3 py-2"><span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: accent }}>{worker.role}</span><button onClick={onClose} className="text-faint hover:text-text" aria-label="Close pioneer details">×</button></div>
    <div className="overflow-y-auto">
      <div className="flex flex-col items-center border-b border-border/60 px-3 py-4" style={{ background: `${accent}0d` }}><Portrait worker={worker} large /><div className="mt-2 text-center text-sm font-black text-text">{worker.pioneer_full_name ?? worker.pioneer_name}</div><div className="mt-1 text-[9px] uppercase tracking-widest text-faint">{worker.state}</div>{worker.pioneer_motto && <div className="mt-2 text-center text-[10px] italic text-muted">“{worker.pioneer_motto}”</div>}</div>
      <div className="border-b border-border/60 px-3 py-3"><div className="mb-1 text-[9px] font-black uppercase tracking-widest text-faint">Task</div><div className="text-[11px] leading-5 text-text">{worker.task}</div></div>
      <div className="px-3 py-3"><div className="mb-2 text-[9px] font-black uppercase tracking-widest text-faint">Activity</div>{worker.activities.length ? <>
        {worker.activities.length > visibleActivities.length && <button type="button" onClick={() => setVisibleActivityCount((count) => count + 20)} className="mb-2 text-[10px] text-accent hover:underline">Show {worker.activities.length - visibleActivities.length} earlier updates</button>}
        <ol className="space-y-2">{visibleActivities.map((activity) => {
        const tool = activity.event ? activityPresentation(activity.event) : undefined;
        const isTool = tool?.tone === "tool";
        return <li key={activity.id} className="border-l-2 pl-2 text-[10px] leading-4 text-muted" style={{ borderColor: `${accent}70` }}>
          <span className="mr-1 text-[8px] uppercase tracking-widest" style={{ color: accent }}>{activity.kind}</span>
          {activity.event && thinkingText(activity.event) !== undefined ? <ModelThinking events={[activity.event]} /> : isTool && tool ? <details className="mt-0.5 rounded-md border border-border/60 bg-surface2/40 px-2 py-1">
            <summary className="cursor-pointer">{activity.text}</summary>
            {tool.input ? <ToolPayload label="Input" value={tool.input} /> : tool.command && <ToolPayload label="Input" value={tool.command} />}
            {tool.output && <ToolPayload label="Output" value={tool.output} />}
            {tool.detail && tool.detail !== "Tool output" && <p className="mt-1">{tool.detail}</p>}
          </details> : activity.text}
        </li>;
      })}</ol>
      </> : <div className="text-[10px] text-faint">Waiting for the first update…</div>}</div>
      {worker.output && <div className="border-t border-border/60 px-3 py-3"><div className="mb-1 text-[9px] font-black uppercase tracking-widest text-faint">Findings</div><div className="whitespace-pre-wrap text-[10px] leading-4 text-muted">{worker.output}</div></div>}
    </div>
  </div>;
}

function OrgCard({ label, detail, accent, live, selected, onClick }: { label: string; detail: string; accent: string; live?: boolean; selected?: boolean; onClick?: () => void }) {
  return <button type="button" onClick={onClick} aria-pressed={selected} className={`min-w-0 flex-1 rounded-lg border border-border/60 bg-surface2 px-2 py-2 text-left ${onClick ? "hover:border-accent/50 focus:outline-none focus:ring-1 focus:ring-accent/60" : ""} ${selected ? "border-accent/60 bg-accent/10" : ""}`}><span className="flex items-center gap-2"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[10px] font-black" style={{ borderColor: `${accent}90`, color: accent, background: `${accent}18` }}>{label.slice(0, 1)}</span><span className="min-w-0"><span className="flex items-center gap-1.5"><span className="truncate text-[10px] font-bold text-text">{label}</span>{live && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full" style={{ background: accent }} />}</span><span className="block truncate text-[8px] text-muted">{detail}</span></span></span></button>;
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

function ControlDetail({ label, accent, activities, onClose }: { label: string; accent: string; activities: PioneerActivity[]; onClose: () => void }) {
  return <div className="flex h-full min-w-0 flex-col border-l border-border/60 bg-surface"><div className="flex items-center justify-between border-b border-border/60 px-3 py-2"><span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: accent }}>{label}</span><button onClick={onClose} className="text-faint hover:text-text" aria-label={`Close ${label} details`}>×</button></div><div className="overflow-y-auto px-3 py-3"><p className="mb-3 text-[10px] leading-4 text-muted">Control-plane activity for this run. It is separate from Pioneer work.</p>{activities.length ? <ol className="space-y-2">{activities.slice(-40).map((activity) => <li key={activity.id} className="border-l-2 pl-2 text-[10px] leading-4 text-muted" style={{ borderColor: `${accent}70` }}><span className="mr-1 text-[8px] uppercase tracking-widest" style={{ color: accent }}>{activity.kind}</span>{activity.text}</li>)}</ol> : <p className="text-[10px] text-faint">No recorded activity yet.</p>}</div></div>;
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
  return <>{children.map((worker) => <div key={worker.worker_id} data-worker-id={worker.worker_id} data-parent-worker-id={worker.parent_worker_id} className={depth > 0 ? "border-l border-border/60 pl-2" : ""} style={depth > 0 ? { marginLeft: Math.min(depth, 4) * 8 } : undefined}>
    <Badge worker={worker} selected={selected === worker.worker_id} onClick={() => onSelect(worker.worker_id)} />
    <WorkerTree workers={workers} selected={selected} onSelect={onSelect} parentId={worker.worker_id} depth={depth + 1} />
  </div>)}</>;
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
  return <div aria-label="Agent Dock" style={{ width: dockWidth, height: dockHeight }} className="fixed bottom-[calc(var(--memex-composer-clearance,112px)+0.75rem)] right-3 z-30 max-h-[min(40vh,calc(100vh-var(--memex-composer-clearance,112px)-1.5rem))] max-w-[calc(100vw-1.5rem)] min-h-0 overflow-y-auto rounded-xl border border-border/60 bg-surface/95 p-3 shadow-2xl backdrop-blur">
    <button type="button" aria-label="Resize Agent Dock width" title="Drag to resize Agent Dock width" onPointerDown={onWidthResizeStart} className="absolute -left-1 top-3 z-20 h-[calc(100%-1.5rem)] w-2 touch-none cursor-ew-resize rounded hover:bg-accent/20 focus:outline-none focus:bg-accent/20" />
    <button type="button" aria-label="Resize Agent Dock height" title="Drag to resize Agent Dock height" onPointerDown={onHeightResizeStart} className="absolute left-3 -top-1 z-20 h-2 w-[calc(100%-1.5rem)] touch-none cursor-ns-resize rounded hover:bg-accent/20 focus:outline-none focus:bg-accent/20" />
    <div className="mb-2 flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${active ? "animate-pulse bg-accent" : "bg-emerald-400"}`} /><span className="text-xs font-bold uppercase tracking-widest text-text">AgentDock</span><span className="text-[10px] text-faint">Org view · {activeCount} active{totalCount !== activeCount ? ` · ${totalCount} total` : ""}</span><div className="ml-auto flex items-center gap-2"><button type="button" onClick={onFullPanel} className="rounded border border-accent/40 px-2 py-1 text-[9px] font-bold uppercase tracking-widest text-accent hover:bg-accent/10">Full panel</button><button type="button" onClick={onHide} className="text-faint hover:text-text" aria-label="Hide Pioneers">×</button></div></div>
    <div className="grid grid-cols-2 gap-2"><OrgCard label="Coordinator" detail={coordinatorDetail} accent="#a78bfa" live={active} onClick={() => onSelect(CONTROL_IDS.coordinator)} /><OrgCard label="System" detail={systemDetail} accent="#94a3b8" live={active} onClick={() => onSelect(CONTROL_IDS.system)} /></div>
    <div className="my-2 h-px bg-border/60" /><div className="mb-1 px-1 text-[9px] font-black uppercase tracking-[0.2em] text-faint">Spawned agents</div>
    {spawnedAgents.length ? <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{spawnedAgents.map((worker) => <button key={worker.worker_id} onClick={() => onSelect(worker.worker_id)} className="flex min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-surface2 px-2 py-2 text-left hover:border-accent/50"><Portrait worker={worker} /><span className="min-w-0 flex-1"><span className="block truncate text-[10px] font-bold text-text">{worker.pioneer_name}</span><span className="mt-1 block truncate text-[9px] text-muted">{worker.activities.at(-1)?.text ?? worker.task}</span></span></button>)}</div> : <div className="py-2 text-[10px] text-faint">No agents are actively running.</div>}
    {subAgents.length > 0 && <><div className="mb-1 mt-2 border-t border-border/60 px-1 pt-2 text-[9px] font-black uppercase tracking-[0.2em] text-faint">Sub-agents</div><div className="grid grid-cols-1 gap-2 pl-3 sm:grid-cols-3">{subAgents.map((worker) => <button key={worker.worker_id} onClick={() => onSelect(worker.worker_id)} className="flex min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-surface2 px-2 py-2 text-left hover:border-accent/50"><Portrait worker={worker} /><span className="min-w-0 flex-1"><span className="block truncate text-[10px] font-bold text-text">{worker.pioneer_name}</span><span className="mt-1 block truncate text-[9px] text-muted">{worker.activities.at(-1)?.text ?? worker.task}</span></span></button>)}</div></>}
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
  const queuedWorkers = workers.filter((worker) => worker.state === "pending");
  const finishedWorkers = workers.filter((worker) => worker.state === "completed" || worker.state === "failed" || worker.state === "cancelled");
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
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2 bg-surface2/30">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`h-2 w-2 shrink-0 rounded-full ${active ? "animate-pulse bg-accent" : "bg-emerald-400"}`} />
          <span className="text-xs font-bold uppercase tracking-widest text-text">Pioneers</span>
          <span className="truncate text-[10px] text-faint">{phaseLabel(phase, workers)}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] text-faint">{activeCount} active · {queuedWorkers.length} queued · {finishedWorkers.length} finished · {workers.length} total</span>
          <button type="button" onClick={() => setDockMode(true)} className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-accent hover:bg-accent/20">
            Agent Dock
          </button>
          {onPopOut && (
            <button type="button" onClick={onPopOut} title="Open this run in a separate window" className="rounded border border-border/60 bg-surface2 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-muted hover:text-text">
              Pop out
            </button>
          )}
          {!embedded && (
            <button type="button" onClick={() => setPanelOpen(false)} className="ml-1 text-faint hover:text-text" aria-label="Hide Pioneers panel">×</button>
          )}
        </div>
      </div>
      {arrival && arrivalIndex < workers.length && active && (
        <div className="h-[220px] shrink-0 border-b border-border/60">
          <LanyardCard worker={arrival} onDone={() => setArrivalIndex((index) => Math.min(index + 1, workers.length))} />
        </div>
      )}
      <div id="pioneers-tree" className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className={`min-w-0 overflow-y-auto ${(selectedWorker || selectedControl) ? "w-[52%]" : "w-full"}`}>
          <div className="grid grid-cols-2 gap-2 border-b border-border/60 p-2.5">
            <OrgCard label="Coordinator" detail={coordinatorDetail} accent="#a78bfa" live={active} selected={selectedControl === "coordinator"} onClick={() => setSelected(selected === CONTROL_IDS.coordinator ? null : CONTROL_IDS.coordinator)} />
            <OrgCard label="System" detail={systemDetail} accent="#94a3b8" live={active} selected={selectedControl === "system"} onClick={() => setSelected(selected === CONTROL_IDS.system ? null : CONTROL_IDS.system)} />
          </div>
          <div className="border-b border-border/60 px-3 py-1.5 text-[9px] font-black uppercase tracking-[0.25em] text-faint">
            Rost · Pioneer hierarchy
          </div>
          <WorkerTree workers={workers} selected={selected} onSelect={(id) => setSelected(selected === id ? null : id)} />
        </div>
        {selectedWorker && (
          <div className="w-[48%] min-w-0 overflow-y-auto">
            <Detail worker={selectedWorker} onClose={() => setSelected(null)} />
          </div>
        )}
        {selectedControl && (
          <div className="w-[48%] min-w-0 overflow-y-auto">
            <ControlDetail label={selectedControl === "coordinator" ? "Coordinator" : "System"} accent={selectedControl === "coordinator" ? "#a78bfa" : "#94a3b8"} activities={selectedControl === "coordinator" ? coordinatorActivities : systemActivities} onClose={() => setSelected(null)} />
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
