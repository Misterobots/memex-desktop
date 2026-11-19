import { Dialog } from "../shared/Dialog";
import { CoordinatorRecovery } from "./CoordinatorRecovery";
import type { ChatDisplayMode, ChatMessage, ExperienceId } from "../../types/memex";
import { memo, useEffect, useRef, useState } from "react";
import { RunInspectorPanel } from "./RunInspectorPanel";
import { ResponseActions } from "./ResponseActions";
import { LiveActivity } from "./LiveActivity";
import { SteeringCard } from "./SteeringCard";
import { MessageOutputs } from "./MessageOutputs";
import { MessageContent } from "./MessageContent";
import { ModelThinking, thinkingText } from "./ModelThinking";
import { GauntletHandoffCard } from "./GauntletHandoffCard";
import { AgentWorkTrace } from "./AgentWorkTrace";
import { UnrealEngineSetup } from "../setup/UnrealEngineSetup";
import { needsUnrealSetup } from "../../lib/capability-recovery";
import { friendlyError } from "../../lib/friendly-errors";
import { CONTINUE_RESPONSE_PROMPT } from "../../lib/code-continuation";
import { activityEvents, errorEvents, isActivityEvent, outputsFromEvents } from "../../lib/workspace-outputs";
import { currentActivity, formatElapsed, isNarration, isPipelineStep, isPlan, isWaitNotice, withLiveText, workSummary } from "../../lib/chat-narrative";
import { PlanChecklist } from "./PlanChecklist";
import { ChangeCounts, FileChanges, fileChangesOf } from "./FileChanges";
import { ToolTerminal, terminalSessionsFromEvents, type TerminalSession } from "./ToolTerminal";

/** The current time, ticking each second while `active` so live elapsed time moves. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function ElapsedBadge({ startedAt, active }: { startedAt?: number; active: boolean }) {
  const now = useNow(active);
  if (typeof startedAt !== "number") return null;
  const elapsed = formatElapsed(now - startedAt);
  if (!elapsed) return null;
  return <span className="tabular-nums text-faint">{elapsed}</span>;
}

// Lazy import to avoid hard dep on ChatView context when used outside it
import { useInspector } from "../views/ChatView";

interface Props {
  message: ChatMessage;
  /** True only for the single message currently being streamed. */
  isActive?: boolean;
  displayMode?: ChatDisplayMode;
  sessionId?: string;
  experience?: ExperienceId;
  workspaceKey?: string;
  /** Original user request, used to offer a safe prefilled retry after a transport failure. */
  retryPrompt?: string;
}

function RunButton({ runId }: { runId: string }) {
  const inspector = useInspector(); // returns null when outside ChatView
  const [localOpen, setLocalOpen] = useState(false);
  const isActive = inspector ? inspector.activeRunId === runId : localOpen;

  useEffect(() => {
    if (!localOpen || inspector) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLocalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [localOpen, inspector]);

  return (<>
    <button
      onClick={() => inspector ? inspector.open(runId) : setLocalOpen(true)}
      title="Inspect run"
      className={`flex items-center gap-1 text-[0.714rem] px-2 py-0.5 rounded-full border transition-colors
        ${isActive
          ? "border-accent/50 bg-accent/10 text-accent"
          : "border-border/40 bg-surface2/30 text-muted hover:text-text hover:border-border/70"}`}
    >
      <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="6" cy="6" r="4.5" />
        <path d="M6 3.5v3l2 1" />
      </svg>
      Run
    </button>
    {localOpen && <Dialog label="Run inspector" onClose={() => setLocalOpen(false)} closeOnBackdrop={false} overlayClassName="fixed inset-x-0 bottom-0 top-8 z-50 flex justify-end bg-canvas/95" className="flex justify-end h-full">
      <RunInspectorPanel runId={runId} onClose={() => setLocalOpen(false)} />
    </Dialog>}
  </>);
}

type TimelineEntry =
  | { kind: "thinking"; events: import("../../types/memex").MessageEvent[] }
  | { kind: "response"; content: string }
  | { kind: "activity"; events: import("../../types/memex").MessageEvent[] }
  | { kind: "narration"; content: string }
  | { kind: "plan" };

function isWorkerEvent(event: import("../../types/memex").MessageEvent): boolean {
  const data = (event.data ?? {}) as Record<string, unknown>;
  const id = data.worker_id ?? data.workerId ?? data.agent_id;
  return typeof id === "string" && !!id.trim() && !/^(coordinator|system|sessionagent|orchestrator)$/i.test(id.trim());
}

function isEmptyRuntimeUpdate(event: import("../../types/memex").MessageEvent): boolean {
  if (!["log", "status", "narration"].includes(String(event.data?.type ?? event.type)) || isNarration(event)) return false;
  const body = (event.content ?? "").trim();
  return !body || /^(working|runtime update)\.?$/i.test(body);
}

/** Preserve the runtime event order: narrative text, then the work it describes. */
export function responseTimeline(events: import("../../types/memex").MessageEvent[], detailed: boolean): TimelineEntry[] {
  const keptActivity = new Set(activityEvents(events, detailed));
  const entries: TimelineEntry[] = [];
  let response = "";
  let activity: import("../../types/memex").MessageEvent[] = [];
  const flushResponse = () => {
    if (response) entries.push({ kind: "response", content: response });
    response = "";
  };
  const flushActivity = () => {
    if (activity.length) entries.push({ kind: "activity", events: activity });
    activity = [];
  };
  let planShown = false;
  const said = new Set<string>();
  for (const event of events) {
    // A sub-agent's own work belongs to its row in Agents (and the Pioneers panel),
    // not the main transcript: showing it here drew every call twice.
    if (!detailed && isWorkerEvent(event)) continue;
    // Bare "Runtime update / Working" rows and wait notices say nothing; the status bar
    // carries liveness.
    if (!detailed && (isWaitNotice(event) || isEmptyRuntimeUpdate(event))) continue;
    if (isNarration(event)) {
      // The runtime can repeat a narration (once streamed, once final); say it once.
      const key = event.content.replace(/\s+/g, " ").trim();
      if (said.has(key)) continue;
      said.add(key);
      flushResponse();
      flushActivity();
      entries.push({ kind: "narration", content: event.content });
      continue;
    }
    if (isPlan(event)) {
      if (!planShown) { flushResponse(); flushActivity(); entries.push({ kind: "plan" }); }
      planShown = true;
      continue;
    }
    // Router bookkeeping arrives as thoughts; it is activity, not the model thinking.
    const thinking = thinkingText(event) !== undefined && (detailed || !isPipelineStep(event));
    if (thinking) {
      flushResponse();
      flushActivity();
      const previous = entries.at(-1);
      if (previous?.kind === "thinking") previous.events.push(event);
      else entries.push({ kind: "thinking", events: [event] });
    } else if (event.type === "message" || event.type === "response") {
      flushActivity();
      response += event.content;
    } else if (isActivityEvent(event, detailed) && keptActivity.has(event)) {
      flushResponse();
      activity.push(event);
    }
  }
  flushResponse();
  flushActivity();
  return entries;
}

function LiveThinkingContainer({ events, startedAt, active }: { events: import("../../types/memex").MessageEvent[]; startedAt?: number; active: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [events]);
  return (
    <div aria-label="Live model thinking" className="rounded-lg border border-border/40 bg-surface2/30 p-3 text-xs">
      <div className="flex items-center gap-2 mb-1.5 font-sans font-medium text-text text-xs">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent status-dot-active" />
        <span>Thinking…</span>
        <ElapsedBadge startedAt={startedAt} active={active} />
      </div>
      <div ref={containerRef} className="max-h-64 overflow-y-auto font-mono text-[0.825rem] text-muted whitespace-pre-wrap break-words">
        <ModelThinking events={events} inline />
      </div>
    </div>
  );
}

/** Open only while it is the newest thing streaming; once the answer or a tool
 * follows it folds away, so reasoning never reads as a second copy of the answer.
 * A reader's own toggle wins either way. */
function ThinkingStep({ events, live }: { events: import("../../types/memex").MessageEvent[]; live: boolean }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? live;
  return <details aria-label="Live model thinking" open={open} onToggle={(event) => { if (event.currentTarget.open !== open) setUserOpen(event.currentTarget.open); }} className="rounded-lg border border-border/40 p-3">
    <summary className="cursor-pointer text-xs text-muted">Model thinking</summary>
    {/* Folded content is not rendered: a long run streams thousands of deltas and
        redrawing every hidden block on each batch froze typing in the composer. */}
    {open && <ModelThinking events={events} inline />}
  </details>;
}

function ResponseTimeline({ events, active, waiting, verbose, fallback, hideActivity }: {
  events: import("../../types/memex").MessageEvent[];
  active: boolean;
  waiting: boolean;
  verbose: boolean;
  fallback: string;
  hideActivity?: boolean;
}) {
  const stream = withLiveText(events);
  const entries = responseTimeline(stream, verbose);
  const [expanded, setExpanded] = useState(false);
  const presentedLive = useRef(active);
  if (active) presentedLive.current = true;
  const hasText = entries.some((entry) => entry.kind === "response" || entry.kind === "narration");
  const renderEntry = (entry: TimelineEntry, key: string) => entry.kind === "plan" ? <PlanChecklist key={key} events={stream} />
    : entry.kind === "narration" || entry.kind === "response" ? <MessageContent key={key} content={entry.content} />
    : entry.kind === "thinking" ? <ModelThinking key={key} events={entry.events} inline />
    : <LiveActivity key={key} events={entry.events} active={active} waiting={waiting} verbose={verbose} hideHeader />;
  // The plan is one living checklist, not a moment in the transcript: draw it once at
  // the end, and pin it above the composer while the run is working so progress stays
  // visible however far the work below it has scrolled.
  const hasPlan = entries.some((entry) => entry.kind === "plan");
  const planDock = hasPlan ? <div aria-label="Task list" className={active ? "sticky bottom-16 z-10 max-h-56 overflow-y-auto rounded-lg bg-canvas/95 shadow-lg backdrop-blur" : ""}><PlanChecklist events={stream} /></div> : null;
  const placeholder = !hasText && (fallback || waiting)
    ? <div className={waiting ? "cursor-blink" : ""}><MessageContent content={fallback} /></div> : null;

  // Keep live entries in arrival order. Moving finished calls into earlier
  // summary blocks remounted disclosures and changed what the reader had open.
  if (presentedLive.current && !verbose) {
    // Only stretches of work that later work has followed fold away; the newest stays
    // open during and after the run, so the last command's output is never hidden.
    const lastActivityIndex = entries.map((entry) => entry.kind).lastIndexOf("activity");
    return <div aria-label="Live response timeline" className="space-y-3">
      {entries.map((entry, index) => {
        if ((entry.kind === "activity" || entry.kind === "thinking") && hideActivity) return null;
        if (entry.kind === "plan") return null;
        if (entry.kind === "thinking") return <ThinkingStep key={`live-${index}`} events={entry.events} live={active && index === entries.length - 1} />;
        if (entry.kind === "activity") {
          const sessions = terminalSessionsFromEvents(entry.events);
          const running = sessions.some((session) => session.status === "running" || session.status === "approval");
          return <LiveWorkStep key={`live-${index}`} summary={workSummary(entry.events)} live={running || index === lastActivityIndex}>
            {() => sessions.length > 0
              ? sessions.map(session => <div key={session.id} aria-label={session.status === "running" || session.status === "approval" ? "Live terminal" : "Completed terminal"}><ToolTerminal session={session} live={session.status === "running" || session.status === "approval"} /></div>)
              : <LiveActivity events={entry.events} active={index === entries.length - 1} waiting={false} verbose={false} hideHeader />}
          </LiveWorkStep>;
        }
        return renderEntry(entry, `live-${index}`);
      })}
      {placeholder}
      {!active && planDock}
    </div>;
  }

  // Thought view is for debugging: the whole trace, in order, nothing collapsed.
  if (verbose) {
    return <div className="space-y-2.5">{entries.map((entry, index) => renderEntry(entry, `v${index}`))}{placeholder}</div>;
  }

  // Normal view reads like Claude Code: each thing the assistant says, followed by one
  // collapsed line for the work it did next ("Read 3 files, ran 2 commands"). While a tool
  // or command is actively running, its simulated terminal is shown open inline; as soon as
  // that tool completes, it folds into the "Ran a command" work step.
  const blocks = conversationBlocks(entries);
  let trailing: WorkBlock | null = null;
  let liveSessions: TerminalSession[] = [];
  if (active && blocks.at(-1)?.kind === "work") {
    const lastWork = blocks.at(-1) as WorkBlock;
    const allTrailingSessions = terminalSessionsFromEvents(lastWork.events);
    liveSessions = allTrailingSessions.filter((s) => s.status === "running" || s.status === "approval");
    const completedSessions = allTrailingSessions.filter((s) => s.status === "done" || s.status === "failed");
    if (allTrailingSessions.length === 0) {
      trailing = blocks.pop() as WorkBlock;
    } else if (liveSessions.length > 0 && completedSessions.length === 0) {
      trailing = blocks.pop() as WorkBlock;
    } else if (liveSessions.length > 0 && completedSessions.length > 0) {
      const splitIdx = liveSessions[0].eventIndex ?? 0;
      if (splitIdx > 0) {
        const completedEvents = lastWork.events.slice(0, splitIdx);
        const liveEvents = lastWork.events.slice(splitIdx);
        const completedSet = new Set(completedEvents);
        const liveSet = new Set(liveEvents);
        blocks[blocks.length - 1] = {
          kind: "work",
          events: completedEvents,
          entries: lastWork.entries
            .map((e) => (e.kind === "activity" || e.kind === "thinking"
              ? { ...e, events: e.events.filter((ev) => completedSet.has(ev)) }
              : e))
            .filter((e) => (e.kind === "activity" || e.kind === "thinking" ? e.events.length > 0 : true)),
        };
        trailing = {
          kind: "work",
          events: liveEvents,
          entries: lastWork.entries
            .map((e) => (e.kind === "activity" || e.kind === "thinking"
              ? { ...e, events: e.events.filter((ev) => liveSet.has(ev)) }
              : e))
            .filter((e) => (e.kind === "activity" || e.kind === "thinking" ? e.events.length > 0 : true)),
        };
      } else {
        trailing = blocks.pop() as WorkBlock;
      }
    }
  }
  const liveThinkingEvents = active && trailing
    ? trailing.events.filter((e) => thinkingText(e) !== undefined)
    : [];
  const trailingNonThinking = trailing
    ? {
        ...trailing,
        entries: trailing.entries.filter((e) => e.kind !== "thinking"),
        events: trailing.events.filter((e) => thinkingText(e) === undefined),
      }
    : null;
  const hasTrailingNonThinking = Boolean(trailingNonThinking && trailingNonThinking.events.length > 0);
  const startedAt = stream.find((e) => typeof e.receivedAt === "number")?.receivedAt;
  const renderWork = (block: WorkBlock) => {
    const blockSessions = terminalSessionsFromEvents(block.events);
    if (blockSessions.length === 0) {
      return block.entries.map((entry, index) => entry.kind === "activity"
        ? <LiveActivity key={index} events={entry.events} active={false} waiting={false} verbose={false} hideHeader />
        : renderEntry(entry, `t${index}`));
    }
    return block.entries.map((entry, index) => {
      if (entry.kind !== "activity") return renderEntry(entry, `t${index}`);
      const entryEventSet = new Set(entry.events);
      const matchingSessions = blockSessions.filter((s) => s.startEvent && entryEventSet.has(s.startEvent));
      if (matchingSessions.length > 0) {
        return <div key={`term-${index}`} className="space-y-2">
          {matchingSessions.map((session) => <ToolTerminal key={session.id} session={session} />)}
        </div>;
      }
      return null;
    });
  };
  return <div className="space-y-2.5">
    {blocks.map((block, index) => block.kind === "text"
      ? renderEntry(block.entry, `c${index}`)
      : hideActivity ? null : <WorkStep key={`g${index}`} block={block}>{renderWork(block)}</WorkStep>)}
    {placeholder}
    {planDock}
    {!hideActivity && active && liveThinkingEvents.length > 0 && (
      <LiveThinkingContainer events={liveThinkingEvents} startedAt={startedAt} active={active} />
    )}
    {!hideActivity && active && liveSessions.length > 0 && (
      <div aria-label="Live terminal" className="space-y-2">
        {liveSessions.map((session) => <ToolTerminal key={session.id} session={session} live />)}
      </div>
    )}
    {!hideActivity && active && <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)} aria-label="Current step" className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.928rem] text-muted hover:text-text">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent status-dot-active" />
        <span>{currentActivity(stream) || "Working"}</span>
        <ElapsedBadge startedAt={startedAt} active={active} />
        <span aria-hidden className="text-faint transition-transform group-open:rotate-90">›</span>
      </summary>
      {trailing && (hasTrailingNonThinking && trailingNonThinking ? <div className="mt-2 ml-1 space-y-2 border-l border-border/50 pl-3">{renderWork(trailingNonThinking)}</div> : (!liveThinkingEvents.length && <div className="mt-2 ml-1 space-y-2 border-l border-border/50 pl-3">{renderWork(trailing)}</div>))}
    </details>}
  </div>;
}

/** A stretch of tool work in the live timeline. Open while it is running or newest,
 * folded to its one-line summary ("Ran 3 commands") once later work arrives. It stays
 * in place (no remount), and a reader's own toggle wins either way. */
function LiveWorkStep({ summary, live, children }: { summary: string; live: boolean; children: () => React.ReactNode }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? live;
  return <details aria-label="Tool activity" open={open} onToggle={(event) => { if (event.currentTarget.open !== open) setUserOpen(event.currentTarget.open); }} className="group">
    <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[0.928rem] text-muted hover:text-text">
      <span>{summary}</span>
      <span aria-hidden className="text-faint transition-transform group-open:rotate-90">›</span>
    </summary>
    {open && <div className="mt-2 ml-1 space-y-2 border-l border-border/50 pl-3">{children()}</div>}
  </details>;
}

/** One finished stretch of work: "Edited 2 files, ran a command +42 -3 · View changes". */
function WorkStep({ block, children }: { block: WorkBlock; children: React.ReactNode }) {
  const [open, setOpen] = useState<"none" | "work" | "changes">("none");
  const changes = fileChangesOf(block.events);
  const toggle = (what: "work" | "changes") => setOpen((current) => current === what ? "none" : what);
  return <div aria-label="Work step">
    <div className="flex flex-wrap items-center gap-1.5 text-[0.928rem] text-muted">
      <button type="button" onClick={() => toggle("work")} aria-expanded={open === "work"} className="flex items-center gap-1.5 hover:text-text">
        <span>{workSummary(block.events)}</span>
      </button>
      {changes.length > 0 && <>
        <ChangeCounts changes={changes} />
        <span aria-hidden className="text-faint">·</span>
        <button type="button" onClick={() => toggle("changes")} aria-expanded={open === "changes"} className="underline underline-offset-2 hover:text-text">View changes</button>
      </>}
      <button type="button" onClick={() => toggle("work")} aria-label="Show work" className={`text-faint transition-transform ${open === "work" ? "rotate-90" : ""}`}>›</button>
    </div>
    <div hidden={open !== "work"} className="mt-2 ml-1 space-y-2 border-l border-border/50 pl-3">{children}</div>
    {open === "changes" && <div className="mt-2"><FileChanges changes={changes} /></div>}
  </div>;
}

type WorkBlock = { kind: "work"; entries: TimelineEntry[]; events: import("../../types/memex").MessageEvent[] };
type ConversationBlock = { kind: "text"; entry: TimelineEntry } | WorkBlock;

/** Text in order, with each stretch of work between two texts gathered into one block.
 * Wait notices are dropped: they only ever described the live line. */
export function conversationBlocks(entries: TimelineEntry[]): ConversationBlock[] {
  const blocks: ConversationBlock[] = [];
  for (const entry of entries) {
    if (entry.kind === "plan") continue;
    if (entry.kind === "narration" || entry.kind === "response") { blocks.push({ kind: "text", entry }); continue; }
    const events = entry.events.filter((event) => !isWaitNotice(event));
    if (!events.length) continue;
    const kept: TimelineEntry = { ...entry, events };
    const last = blocks.at(-1);
    if (last?.kind === "work") { last.entries.push(kept); last.events.push(...events); }
    else blocks.push({ kind: "work", entries: [kept], events: [...events] });
  }
  return blocks;
}

/** A run error in plain words, with the raw text one click away. */
export function ErrorNotice({ raw }: { raw: string }) {
  const f = friendlyError(raw);
  const showDetails = f.detail && f.detail !== f.message;
  return (
    <div role="alert" className="text-sm text-red-400">
      <p>{f.message}{f.action ? <span className="text-red-300/80"> {f.action}</span> : null}</p>
      {showDetails && (
        <details className="mt-0.5 text-xs text-faint">
          <summary className="cursor-pointer">Details</summary>
          <p className="mt-1 whitespace-pre-wrap break-words font-mono">{f.detail}</p>
        </details>
      )}
    </div>
  );
}

export const MessageBubble = memo(function MessageBubble({ message, isActive = false, displayMode = "normal", sessionId, experience, workspaceKey, retryPrompt }: Props) {
  const isUser = message.role === "user";
  // Waiting for the first token on the message that's actively streaming.
  const isWaiting = isActive && !message.content;

  const events = message.events ?? [];
  const errors = errorEvents(events);
  const showActivity = displayMode !== "summary" && displayMode !== "none";
  const showThoughts = displayMode === "thought";
  const clarification = events.find((e) => e.type === "clarification_card");
  const outputs = outputsFromEvents(events);
  const stopped = events.some((event) => event.data?.type === "cancelled");
  const earlySynthesis = events.find((event) => event.data?.type === "synthesis_triggered");
  const gauntletCheckpoint = events.find((event) => event.data?.type === "gauntlet_checkpoint");
  const gauntletHandoffId = typeof gauntletCheckpoint?.data?.handoffId === "string" ? gauntletCheckpoint.data.handoffId : undefined;
  const disconnected = !isActive && !stopped && !clarification && errors.length === 0 && (
    events.some((event) => event.data?.type === "stream_started")
      ? !events.some((event) => event.data?.type === "stream_complete")
      : events.length > 0 && !message.content && outputs.length === 0
  );

  if (isUser) {
    return (
      <div className="flex justify-end fade-up group">
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch-reveal transition-opacity pr-2">
          <button aria-label="Copy message" className="p-1.5 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors" onClick={() => navigator.clipboard.writeText(message.content)} title="Copy">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
          </button>
          <button aria-label="Reuse message" className="p-1.5 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors" onClick={() => window.dispatchEvent(new CustomEvent("chat:prefill", { detail: message.content }))} title="Reuse this message in the composer to edit and send again">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
          </button>
        </div>
        <div className="bg-userbubble rounded-2xl rounded-tr-md px-4 py-2.5 max-w-[85%] text-text text-[1rem] leading-relaxed whitespace-pre-wrap">
          {message.content}
          {message.attachments?.length ? (
            <div className="mt-2 flex flex-wrap gap-1.5 border-t border-white/10 pt-2 text-xs text-text/75" aria-label="Attached files">
              {message.attachments.map((attachment) => <span key={`${attachment.name}:${attachment.size}`} className="rounded bg-black/10 px-1.5 py-0.5">{attachment.name} · {attachment.size < 1024 ? `${attachment.size} B` : `${Math.ceil(attachment.size / 1024)} KB`}</span>)}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3 fade-up">
      {/* Assistant avatar */}
      <div className="flex-shrink-0 w-7 h-7 rounded-full bg-accent/15 border border-accent/30 flex items-center justify-center mt-0.5">
        <span className="sr-only">Assistant</span>
        <span aria-hidden className="text-accent text-sm leading-none">◈</span>
      </div>

      <div className="flex-1 min-w-0 space-y-2.5">
        {errors.map((event, index) => <ErrorNotice key={index} raw={event.content} />)}
        {disconnected && <p role="status" className="text-sm text-amber-300">The connection dropped before this reply finished. Memex may still be working on it. What arrived is kept below; use Retry response to ask again.</p>}
        {earlySynthesis && <p role="status" className="text-sm text-amber-300">Synthesized early because recent tool calls added no new evidence. Continue this request to gather more evidence.</p>}
        {!isActive && sessionId && (disconnected || stopped || errors.length > 0) && (() => {
          const run = [...events].reverse().find(event => event.data?.type === "collective_run");
          const id = run?.data?.coordination_id;
          return typeof id === "string" ? <CoordinatorRecovery coordinationId={id} sessionId={sessionId} /> : null;
        })()}
        {!isActive && !stopped && retryPrompt?.trim() && (disconnected || errors.length > 0) && (
          <button
            type="button"
            className="rounded-md border border-border/60 bg-surface2/50 px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/60 hover:text-text"
            onClick={() => window.dispatchEvent(new CustomEvent("chat:prefill", { detail: retryPrompt }))}
          >
            Retry response
          </button>
        )}
        {!isActive && (stopped || disconnected) && message.content.trim() && (
          <button
            type="button"
            className="rounded-md border border-border/60 bg-surface2/50 px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-accent/60 hover:text-text"
            onClick={() => window.dispatchEvent(new CustomEvent("chat:prefill", { detail: CONTINUE_RESPONSE_PROMPT }))}
            title="Puts a continue request in the composer. The reply so far is already part of the conversation."
          >
            Continue this response
          </button>
        )}
        {!isActive && events.some((event) => event.data?.type === "cancelled") && <p role="status" className="text-sm text-muted">Stopped. Any partial output is preserved below.</p>}
        {(message.content || isWaiting || events.length > 0) && (
          <ResponseTimeline events={events} active={isActive} waiting={isWaiting} verbose={showThoughts} fallback={message.content} hideActivity={!showActivity} />
        )}
        {showActivity && <AgentWorkTrace events={events} active={isActive} collapsed={displayMode !== "thought" && events.some(isPlan)} />}

        {!isActive && needsUnrealSetup(message.content) && <UnrealEngineSetup compact onContinue={(install) => {
          window.dispatchEvent(new CustomEvent("chat:prefill", { detail:
            `Unreal Engine ${install.version} is configured locally. Continue the original Unreal task using ${install.commandPath}; do not treat the desktop as a sandbox or ask me to provide the engine directory again.`
          }));
        }} />}

        {gauntletHandoffId && <GauntletHandoffCard handoffId={gauntletHandoffId} />}

        <MessageOutputs events={events} />
        {!isActive && message.content && <ResponseActions content={message.content} retryPrompt={retryPrompt} />}
        {!isActive && message.mode === "design" && /design ready/i.test(message.content) && outputs.length === 0 && (
          <p role="alert" className="text-sm text-amber-300">The run reported a ready design but delivered no preview. Ask for the HTML output again.</p>
        )}

        {clarification?.clarification && sessionId && (
          <SteeringCard card={clarification.clarification} messageId={message.id} sessionId={sessionId} experience={experience} workspaceKey={workspaceKey} gauntletHandoffId={gauntletHandoffId} />
        )}

        {/* Run inspector button — only shown when run is attached and not mid-stream */}
        {message.runId && !isActive && (
          <div className="pt-0.5">
            <RunButton runId={message.runId} />
          </div>
        )}
      </div>
    </div>
  );
});
