import { CoordinatorRecovery } from "./CoordinatorRecovery";
import type { ChatDisplayMode, ChatMessage, ExperienceId } from "../../types/memex";
import { useEffect, useState } from "react";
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
import { activityEvents, errorEvents, isActivityEvent, outputsFromEvents } from "../../lib/workspace-outputs";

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
      className={`flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border transition-colors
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
    {localOpen && <div role="dialog" aria-modal="true" aria-label="Run inspector" className="fixed inset-x-0 bottom-0 top-8 z-50 flex justify-end bg-canvas/95">
      <RunInspectorPanel runId={runId} onClose={() => setLocalOpen(false)} />
    </div>}
  </>);
}

type TimelineEntry =
  | { kind: "thinking"; events: import("../../types/memex").MessageEvent[] }
  | { kind: "response"; content: string }
  | { kind: "activity"; events: import("../../types/memex").MessageEvent[] };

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
  for (const event of events) {
    const thinking = thinkingText(event) !== undefined;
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

function ResponseTimeline({ events, active, waiting, verbose, fallback, hideActivity }: {
  events: import("../../types/memex").MessageEvent[];
  active: boolean;
  waiting: boolean;
  verbose: boolean;
  fallback: string;
  hideActivity?: boolean;
}) {
  const entries = responseTimeline(events, verbose);
  const [expanded, setExpanded] = useState(active && !hideActivity);
  useEffect(() => { setExpanded(active && !hideActivity); }, [active, hideActivity]);
  // The last response block is the final answer; earlier narration stays with work.
  let finalIndex = -1;
  entries.forEach((entry, index) => { if (entry.kind === "response") finalIndex = index; });
  if (entries.slice(finalIndex + 1).some((entry) => entry.kind === "thinking" || (entry.kind === "activity" && entry.events.some((event) => event.type === "tool_call_start" || event.type === "tool_call_result")))) finalIndex = -1;
  const hasResponse = entries.some((entry) => entry.kind === "response");
  const final = finalIndex >= 0 ? entries[finalIndex] : undefined;
  const history = entries.filter((_, index) => index !== finalIndex);
  const thinkingCount = history.filter((entry) => entry.kind === "thinking").length;
  return <div className="space-y-2.5">
    {history.length > 0 && <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)} aria-label="Work history">
      <summary className="cursor-pointer text-xs text-muted">{active ? "Work in progress" : "Previous work"}{thinkingCount > 0 ? ` · ${thinkingCount} thinking section${thinkingCount === 1 ? "" : "s"}` : ""}</summary>
      <div className="mt-3 space-y-2.5">
        {history.map((entry, index) => entry.kind === "thinking"
          ? <ModelThinking key={index} events={entry.events} inline />
          : entry.kind === "response" ? <MessageContent key={index} content={entry.content} />
          : <LiveActivity key={index} events={entry.events} active={active} waiting={waiting} verbose={verbose} hideHeader />)}
      </div>
    </details>}
    {final?.kind === "response" ? <MessageContent content={final.content} />
      : (!hasResponse && (fallback || waiting)) ? <div className={waiting ? "cursor-blink" : ""}><MessageContent content={fallback} /></div> : null}
  </div>;
}

export function MessageBubble({ message, isActive = false, displayMode = "normal", sessionId, experience, workspaceKey, retryPrompt }: Props) {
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
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity pr-2">
          <button aria-label="Copy message" className="p-1.5 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors" onClick={() => navigator.clipboard.writeText(message.content)} title="Copy">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
          </button>
          <button aria-label="Edit message" className="p-1.5 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors" onClick={() => window.dispatchEvent(new CustomEvent("chat:prefill", { detail: message.content }))} title="Edit">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
          </button>
          <button aria-label="Resubmit message" className="p-1.5 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors" onClick={() => window.dispatchEvent(new CustomEvent("chat:prefill", { detail: message.content }))} title="Resubmit">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.92-12.28l5.07 5.07"></path></svg>
          </button>
        </div>
        <div className="bg-userbubble rounded-2xl rounded-tr-md px-4 py-2.5 max-w-[85%] text-text text-sm whitespace-pre-wrap">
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
        {errors.map((event, index) => <p key={index} role="alert" className="text-sm text-red-400">{event.content}</p>)}
        {disconnected && <p role="status" className="text-sm text-amber-300">No completed response was received in this view. The connection may have been interrupted; the runtime may still be working. Any received output is preserved below.</p>}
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
        {!isActive && events.some((event) => event.data?.type === "cancelled") && <p role="status" className="text-sm text-muted">Stopped. Any partial output is preserved below.</p>}
        {(message.content || isWaiting || events.length > 0) && (
          <ResponseTimeline events={events} active={isActive} waiting={isWaiting} verbose={showThoughts} fallback={message.content} hideActivity={!showActivity} />
        )}
        {showActivity && <AgentWorkTrace events={events} active={isActive} />}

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
}
