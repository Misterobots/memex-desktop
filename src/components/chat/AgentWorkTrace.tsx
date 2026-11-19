import { ModelThinking, thinkingText, groupThinkingEvents } from "./ModelThinking";
import { useState } from "react";
import type { MessageEvent } from "../../types/memex";
import { activityPresentation, isPrivateThought } from "../../lib/workspace-outputs";
import { ToolPayload } from "./LiveActivity";

type AgentState = "working" | "complete" | "failed" | "waiting";

export interface AgentWork {
  id: string;
  name: string;
  role?: string;
  task?: string;
  parentId?: string;
  state: AgentState;
  events: MessageEvent[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function stateFor(value: unknown): AgentState {
  const status = String(value ?? "working").toLowerCase();
  if (/(fail|error|blocked|cancel)/.test(status)) return "failed";
  if (/(complete|done|pass|accepted)/.test(status)) return "complete";
  if (/(wait|queue|pending)/.test(status)) return "waiting";
  return "working";
}

function workerId(candidate: Record<string, unknown>): string | undefined {
  return text(candidate.worker_id ?? candidate.id ?? candidate.agent_id ?? candidate.pioneer_name ?? candidate.agent_name ?? candidate.role);
}

function isControlWorkerId(id: string): boolean {
  return /^(coordinator|system|sessionagent|orchestrator)$/i.test(id.trim());
}

/**
 * Preserve the coordinator's worker plan and attach subsequent worker-only
 * execution updates to it. Plain response chunks remain in the assistant
 * message: copying them here would show the same response once per worker.
 */
export function agentWorkFromEvents(events: MessageEvent[]): AgentWork[] {
  const agents = new Map<string, AgentWork>();
  const upsert = (candidate: Record<string, unknown>, event?: MessageEvent) => {
    const id = workerId(candidate);
    if (!id) return;
    const prior = agents.get(id);
    const reportedState = stateFor(candidate.status ?? candidate.state ?? candidate.event_type ?? prior?.state);
    const terminal = prior?.state === "complete" || prior?.state === "failed";
    const work: AgentWork = {
      id,
      name: text(candidate.pioneer_name ?? candidate.agent_name ?? candidate.name) ?? prior?.name ?? text(candidate.role) ?? "Worker",
      role: text(candidate.role) ?? prior?.role,
      task: text(candidate.task ?? candidate.current_task ?? candidate.phase_name) ?? prior?.task,
      parentId: text(candidate.parent_worker_id ?? candidate.parentWorkerId ?? candidate.parent_id) ?? prior?.parentId,
      // Late worker traces can arrive after the runtime's typed terminal event.
      // Keep terminal state monotonic so old tool/thought packets cannot make a
      // finished Pioneer look active again.
      state: terminal && (reportedState === "working" || reportedState === "waiting")
        ? prior.state : reportedState,
      events: prior?.events ?? [],
    };
    if (event && !work.events.includes(event)) work.events = [...work.events, event];
    agents.set(id, work);
  };

  let hasRealWorkers = false;
  for (const event of events) {
    const data = record(event.data);
    const rawType = String(data.type ?? event.type);
    if (rawType === "swarm_task_list") {
      const workers = Array.isArray(data.workers) ? data.workers : Array.isArray(data.tasks) ? data.tasks : [];
      workers.forEach((worker) => {
        const wid = workerId(record(worker));
        if (wid && wid !== "coordinator") hasRealWorkers = true;
        upsert(record(worker));
      });
      continue;
    }
    // Only typed worker creation, an explicit worker identity, or a worker
    // trace with that identity belongs in this roster. Coordinator and System
    // narration is control-plane activity; treating agent_name as an identity
    // made it count as a Pioneer and left the header at "N working" after all
    // real workers had completed.
    const workerUpdate = rawType === "swarm_worker_created"
      || Boolean(data.worker_id ?? data.workerId ?? data.agent_id);
    if (workerUpdate) {
      const id = workerId(data);
      if (id && !isControlWorkerId(id)) {
        hasRealWorkers = true;
        upsert({ ...data, pioneer_name: event.pioneer_name ?? data.pioneer_name, agent_name: event.agent_name ?? data.agent_name }, event);
      }
    }
  }
  
  if (!hasRealWorkers) {
    agents.delete("coordinator");
  }
  return [...agents.values()];
}

/** What a working sub-agent is doing, in a few words, from its newest event. */
export function agentNow(events: MessageEvent[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const item = activityPresentation(events[i]);
    if (item.tone === "tool") {
      const detail = item.detail && item.detail !== "Tool output" && item.detail.length < 60 ? ` ${item.detail}` : "";
      return `${item.title}${detail}`;
    }
    if (item.tone === "intent") return "Thinking";
  }
  return "Starting";
}

const dot: Record<AgentState, string> = {
  working: "bg-accent status-dot-active",
  complete: "bg-green",
  failed: "bg-red",
  waiting: "bg-yellow",
};

function WorkerEventList({ events }: { events: MessageEvent[] }) {
  const [visibleCount, setVisibleCount] = useState(12);
  const shown = groupThinkingEvents(events).filter((event) => {
    if (thinkingText(event) !== undefined) return true;
    if (isPrivateThought(event)) return false;
    const data = record(event.data);
    const rawType = String(data.type ?? event.type);
    const eventType = String(data.event_type ?? data.kind ?? "");
    const tool = ["tool_start", "tool_progress", "tool_result", "tool_approval_needed", "tool_call_start", "tool_call_result"].includes(rawType)
      || ["tool", "tool_start", "tool_progress", "tool_use", "tool_result", "tool_approval_needed"].includes(eventType);
    return Boolean(event.content?.trim() || tool);
  });
  const visible = shown.slice(-visibleCount);
  return <>
    {shown.length > visible.length && <button type="button" onClick={() => setVisibleCount((count) => count + 12)} className="mb-1 text-[0.714rem] text-accent hover:underline">Show {shown.length - visible.length} earlier updates</button>}
    <ol className="ml-3.5 border-l border-border/60 pl-2.5 pb-1.5 text-muted">
      {visible.length ? visible.map((event, index) => {
        if (thinkingText(event) !== undefined) return <li key={index}><ModelThinking events={[event]} /></li>;
        const rawType = String(event.data?.type ?? event.type);
        const eventType = String(event.data?.event_type ?? event.data?.kind ?? "");
        const isSafeSummary = (event.type === "thought" || rawType === "thought" || rawType === "thinking" || eventType === "thought" || eventType === "thinking")
          && event.data?.safe_summary === true;
        if (isSafeSummary) return <li key={index} className="py-0.5 leading-5">
          <details className="text-xs">
            <summary className="cursor-pointer text-text">Progress summary</summary>
            <p className="ml-2 mt-1 border-l border-accent/35 pl-2 text-muted">{event.content}</p>
          </details>
        </li>;
        const tool = activityPresentation(event);
        if (tool.tone !== "tool") return <li key={index} className="py-0.5 leading-5">{event.content}</li>;
        return <li key={index} className="py-0.5 leading-5">
          <details className="rounded-md border border-border/60 bg-surface2/40 px-2 py-1">
            <summary className="cursor-pointer">{tool.title}</summary>
            {tool.input ? <ToolPayload label="Input" value={tool.input} />
              : tool.command && <ToolPayload label="Input" value={tool.command} />}
            {tool.output && <ToolPayload label="Output" value={tool.output} />}
            {tool.detail && tool.detail !== "Tool output" && <p className="mt-1 text-muted">{tool.detail}</p>}
          </details>
        </li>;
      }) : <li className="py-0.5">Awaiting its first work update.</li>}
    </ol>
  </>;
}

export function AgentWorkTrace({ events, active, collapsed = false }: { events: MessageEvent[]; active: boolean; /** The plan checklist already shows progress; keep the roster closed. */ collapsed?: boolean }) {
  const agents = agentWorkFromEvents(events);
  if (!agents.length) return null;
  const working = agents.filter((agent) => agent.state === "working").length;
  const knownIds = new Set(agents.map((agent) => agent.id));
  const childrenOf = (parentId: string) => agents.filter((agent) => agent.parentId === parentId);
  const renderAgent = (agent: AgentWork, depth: number, ancestry: Set<string>): React.ReactNode => {
    // A malformed runtime event must not create an infinite render loop.
    const nextAncestry = new Set(ancestry).add(agent.id);
    const children = nextAncestry.size > agents.length ? [] : childrenOf(agent.id).filter((child) => !nextAncestry.has(child.id));
    return (
      // One line per agent: who, and what it is doing now. Its full history opens on
      // request (and lives in the Pioneers panel), instead of streaming into the chat.
      <details key={agent.id} className={`group pl-1 ${depth > 0 ? "ml-3 border-l border-border/60" : ""}`}>
        <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 py-1 text-text/90 hover:text-text">
          <span aria-label={agent.state} className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot[agent.state]}`} />
          <span className="shrink-0 font-medium">{agent.name}</span>
          {agent.role && <span className="shrink-0 text-muted">· {agent.role}</span>}
          <span className="min-w-0 truncate text-muted">— {agent.state === "working" ? agentNow(agent.events) : agent.state === "complete" ? "done" : agent.state}</span>
          <span className="ml-auto shrink-0 text-muted transition-transform group-open:rotate-90">›</span>
        </summary>
        {agent.task && <p className="ml-3.5 pb-1 text-muted">{agent.task}</p>}
        <p className="ml-3.5 pb-1 text-muted">{agent.state === "working" && !active ? "Run ended; worker completion was not reported" : agent.state}
          {agent.events.at(-1)?.receivedAt ? <time className="ml-2" dateTime={new Date(agent.events.at(-1)!.receivedAt!).toISOString()}>Last update {new Date(agent.events.at(-1)!.receivedAt!).toLocaleTimeString()}</time> : null}
        </p>
        <WorkerEventList events={agent.events} />
        {children.length > 0 && <div className="mt-1 space-y-1">{children.map((child) => renderAgent(child, depth + 1, nextAncestry))}</div>}
      </details>
    );
  };
  const roots = agents.filter((agent) => !agent.parentId || !knownIds.has(agent.parentId));

  return (
    <details className="mt-3 border-t border-border/60 pt-2 text-xs" open={active && !collapsed}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-muted hover:text-text">
        <span className="text-[0.714rem] font-medium uppercase tracking-wider">Agents</span>
        <span>{working ? `${working} working` : `${agents.length} recorded`}</span>
        <span className="ml-auto text-muted">›</span>
      </summary>
      <div className="mt-2 space-y-1.5">
        {roots.map((agent) => renderAgent(agent, 0, new Set()))}
      </div>
    </details>
  );
}
