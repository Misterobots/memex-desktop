import { knownFriendlyError } from "../../lib/friendly-errors";
import { useEffect, useState } from "react";
import type { MessageEvent } from "../../types/memex";
import { CopyButton } from "./CopyButton";
import { activityEvents, activityLabel, activityPresentation, errorEvents } from "../../lib/workspace-outputs";

/** Plan J4: after this long with no event, a live run is shown as unknown rather than working. */
export const UNKNOWN_AFTER_S = 90;

function elapsedLabel(seconds: number) {
  return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
}

export function WorkTraceHeader({ events, active, expanded, onToggle }: {
  events: MessageEvent[]; active: boolean; expanded: boolean; onToggle: () => void;
}) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = events[0]?.receivedAt ?? Date.now();
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active, events]);
  const first = events[0]?.receivedAt;
  const last = events.at(-1)?.receivedAt;
  const recorded = first && last ? Math.max(0, Math.floor((last - first) / 1000)) : seconds;
  return <div className="flex items-center gap-2 border-b border-border/60 pb-2 text-xs text-muted" role="status">
    <span className={active ? "w-1.5 h-1.5 rounded-full bg-accent status-dot-active" : "w-1.5 h-1.5 rounded-full bg-muted"} />
    <span>{active ? "Working for" : "Worked for"} <span className="tabular-nums">{elapsedLabel(active ? seconds : recorded)}</span></span>
    <span className="text-faint">·</span>
    <span>{active ? "Live activity" : "Activity complete"}</span>
    <button type="button" aria-label={expanded ? "Collapse activity" : "Expand activity"} aria-expanded={expanded} onClick={onToggle} className="ml-auto rounded px-1 text-sm text-muted hover:bg-surface2 hover:text-text">
      <span className={`inline-block transition-transform ${expanded ? "rotate-90" : ""}`}>›</span>
    </button>
  </div>;
}

export type ActivityRow =
  | { kind: "tool-group"; events: MessageEvent[] }
  | { kind: "event"; event: MessageEvent };

export function ToolPayload({ label, value }: { label: string; value: string }) {
  const [visibleChars, setVisibleChars] = useState(12_000);
  const [copyState, setCopyState] = useState("");
  const visible = value.slice(0, visibleChars);
  const remaining = value.length - visible.length;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyState("Copied");
    } catch {
      setCopyState("Copy unavailable");
    }
  };
  return <section className="mt-1 min-w-0" aria-label={label}>
    <div className="flex items-center gap-2 text-[0.714rem] font-medium uppercase tracking-wide text-muted">
      <span>{label}</span>
      <span className="normal-case tracking-normal">{value.length.toLocaleString()} characters</span>
      <button type="button" onClick={() => void copy()} className="ml-auto rounded px-1.5 py-0.5 normal-case tracking-normal hover:bg-surface3 hover:text-text" aria-label={`Copy full tool ${label.toLowerCase()}`}>
        {copyState || `Copy full ${label.toLowerCase()}`}
      </button>
    </div>
    <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-terminal p-2 font-mono [font-size:var(--memex-code-font-size,0.8928rem)] leading-relaxed text-text/85">{visible}</pre>
    {remaining > 0 && <button type="button" onClick={() => setVisibleChars((count) => count + 12_000)} className="mt-1 text-[0.714rem] text-accent hover:underline">
      Show next {Math.min(12_000, remaining).toLocaleString()} characters ({remaining.toLocaleString()} remaining)
    </button>}
  </section>;
}

function ToolGroupDisclosure({ events, active }: { events: MessageEvent[]; active: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = events.map((event) => activityPresentation(event));
  const names = [...new Set(tools.map((item) => item.title.replace(/^(?:Running|Ran) /, "")))];
  const summary = names.length === 1 ? `${active ? "Running" : "Ran"} ${names[0]}` : `${active ? "Running" : "Ran"} commands`;
  const calls = tools.filter((item) => item.title.startsWith("Running ")).length;
  const results = tools.filter((item) => item.title.startsWith("Ran ")).length;
  return <details aria-label={summary} onToggle={(event) => setOpen(event.currentTarget.open)} className="group rounded-md border border-border/60 bg-surface2/40 px-2.5 py-1.5 text-xs leading-5">
    <summary className="flex cursor-pointer list-none items-center gap-2 text-text">
      <ActivityGlyph tone="tool" />
      <span className="font-medium">{summary}</span>
      {events.length > 1 && <span className="text-[0.714rem] text-muted">{calls} call{calls === 1 ? "" : "s"} · {results} result{results === 1 ? "" : "s"}</span>}
      <span className="ml-auto text-[0.714rem] text-muted transition-transform group-open:rotate-90">›</span>
    </summary>
    {open && <div className="ml-5 mt-1.5 space-y-1 border-l border-accent/35 pl-3">
      {tools.map((item, toolIndex) => <div key={toolIndex} className="min-w-0">
        <p className="break-words text-text/90">{item.title}{item.actor && <span className="ml-1.5 text-[0.714rem] text-muted">{item.actor}</span>}</p>
        {item.input && <ToolPayload label="Input" value={item.input} />}
        {!item.input && item.command && <ToolPayload label="Input" value={item.command} />}
        {item.output && <ToolPayload label="Output" value={item.output} />}
        {!item.output && !item.input && item.detail && <p className="text-muted">{item.detail}</p>}
      </div>)}
    </div>}
  </details>;
}

/** Group adjacent tool lifecycle events so long runs read like Codex's compact
 * command transcript instead of a wall of repeated rows. */
export function activityRows(events: MessageEvent[]): ActivityRow[] {
  const rows: ActivityRow[] = [];
  for (const event of events) {
    const rawType = String(event.data?.type ?? event.type);
    const eventType = String(event.data?.event_type ?? "");
    const isStart = event.type === "tool_call_start" || rawType === "tool_start";
    const isResult = event.type === "tool_call_result" || rawType === "tool_result" || eventType === "tool_result";
    const isTool = isStart || isResult
      || event.data?.type === "tool_start" || event.data?.type === "tool_result";
    const last = rows.at(-1);
    if (isTool && last?.kind === "tool-group") last.events.push(event);
    else if (isTool) {
      const row: Extract<ActivityRow, { kind: "tool-group" }> = { kind: "tool-group", events: [event] };
      rows.push(row);
    }
    else rows.push({ kind: "event", event });
  }
  return rows;
}

function ActivityGlyph({ tone }: { tone: "intent" | "tool" | "progress" | "issue" }) {
  const common = "h-3.5 w-3.5 shrink-0";
  if (tone === "tool") return <svg aria-hidden viewBox="0 0 16 16" className={`${common} text-pink-300`} fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" /><path d="m5 8 1.6 1.6L11 5.5" /></svg>;
  if (tone === "intent") return <svg aria-hidden viewBox="0 0 16 16" className={`${common} text-blue-300`} fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M8 2.25a5.75 5.75 0 0 0-3.5 10.3c.75.58 1.08.95 1.2 1.2h4.6c.12-.25.45-.62 1.2-1.2A5.75 5.75 0 0 0 8 2.25Z" /><path d="M6.25 15h3.5M6.5 10.25h3" /></svg>;
  if (tone === "issue") return <svg aria-hidden viewBox="0 0 16 16" className={`${common} text-red-300`} fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M8 2.25 14 13H2L8 2.25Z" /><path d="M8 5.75v3.5M8 11.25h.01" /></svg>;
  return <svg aria-hidden viewBox="0 0 16 16" className={`${common} text-emerald-300`} fill="none" stroke="currentColor" strokeWidth="1.4"><path d="m3 8.25 3.1 3L13 4.75" /></svg>;
}

/** A chronological, user-readable work trace based only on runtime events. */
export function LiveActivity({ events, active, waiting, verbose = false, brief = false, hideHeader = false }: {
  events: MessageEvent[]; active: boolean; waiting: boolean; verbose?: boolean; brief?: boolean; hideHeader?: boolean;
}) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = events[0]?.receivedAt ?? Date.now();
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const milestones = activityEvents(events, verbose);
  const presentationEvents = milestones.filter((event) => activityLabel(event.content) !== "Ready").reduce<MessageEvent[]>((result, event) => {
    const previous = result.at(-1);
    return previous && activityLabel(previous.content) === activityLabel(event.content) ? result : [...result, event];
  }, []);
  const latest = presentationEvents.at(-1) ? activityLabel(presentationEvents.at(-1)!.content) : (waiting ? "Waiting for the model…" : "Working…");
  const receipt = events.at(-1)?.receivedAt;
  const quietFor = receipt ? Math.max(0, Math.floor((Date.now() - receipt) / 1000)) : seconds;
  const recordedSeconds = events[0]?.receivedAt && receipt
    ? Math.max(0, Math.floor((receipt - events[0].receivedAt) / 1000))
    : seconds;
  const failed = errorEvents(events).length > 0;
  const stopped = events.some((event) => event.data?.type === "cancelled");
  const completed = events.some((event) => event.data?.type === "stream_complete");
  // A completed SSE stream can retain its useful chronology, but must never
  // look like background work is still progressing. Plan J4: never infer idle or done either. A stream that ended
  // without saying how, or a live run that has gone quiet for long, is reported as unknown.
  const ended = failed || stopped || completed;
  const silent = active && quietFor >= UNKNOWN_AFTER_S;
  const heading = active ? (silent ? "Status unknown" : "Working") : failed ? "Run failed" : stopped ? "Stopped" : completed ? "Completed activity" : "Ended without a final status";
  const timelineEvents = (verbose ? milestones : presentationEvents).filter((event) => activityLabel(event.content) !== "Ready");
  const rows = activityRows(timelineEvents);
  if (!active && milestones.length === 0) return null;
  return <section aria-label="Run activity" className="text-sm">
    {!hideHeader && <div className="flex items-center gap-2 text-xs text-muted" role="status">
      <span className={active ? "w-1.5 h-1.5 rounded-full bg-accent status-dot-active" : "w-1.5 h-1.5 rounded-full bg-muted"} />
      <span>{active || !ended ? heading : `Worked for ${elapsedLabel(recordedSeconds)}`}</span>
      {active && <span className="tabular-nums">{elapsedLabel(seconds)}</span>}
    </div>}
    {brief ? <p className="mt-2 text-xs text-muted break-words">{latest}</p> : (
      <div className={`${hideHeader ? "mt-0" : "mt-3"} space-y-2.5`}>
        {verbose && !hideHeader && <p className="border-b border-border pb-2 text-[0.714rem] font-medium uppercase tracking-wider text-muted">Reasoning and activity</p>}
        {rows.map((row, index) => {
          if (row.kind === "tool-group") {
            return <ToolGroupDisclosure key={`tools-${index}`} events={row.events} active={active} />;
          }
          const event = row.event;
          const item = activityPresentation(event);
          const label = item.tone === "intent" ? "Thinking" : item.tone === "tool" ? "Tool" : item.tone === "issue" ? "Issue" : "Activity";
          const textClass = item.tone === "intent" ? "text-text" : item.tone === "tool" ? "text-text" : item.tone === "issue" ? "text-red" : "text-text/90";
          const detailClass = item.tone === "issue" ? "text-red/80" : "text-muted";
          if (item.tone === "tool") return <details key={index} aria-label={`${label}: ${item.title}`} className="group text-xs leading-5">
            <summary className={`flex cursor-pointer list-none items-center gap-2 ${textClass}`}>
              <ActivityGlyph tone={item.tone} />
              <span className="font-medium">{item.title}</span>
              {item.actor && <span className="text-[0.714rem] text-muted">{item.actor}</span>}
              <span className="ml-auto text-[0.714rem] text-muted transition-transform group-open:rotate-90">›</span>
            </summary>
            {item.command && <div className="ml-5 mt-1.5 flex items-start gap-2 border-l border-accent/35 pl-3">
              <pre className="max-h-40 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words font-mono [font-size:var(--memex-code-font-size,0.8928rem)] text-text/80">{item.command}</pre>
              <CopyButton text={item.command} label="Copy command" />
            </div>}
            {!item.command && item.detail && <p className={`ml-5 mt-0.5 ${detailClass}`}>{item.detail}</p>}
          </details>;
          if (item.tone === "intent") return <details key={index} aria-label="Decision summary" className="group text-xs leading-5">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-text">
              <ActivityGlyph tone="intent" />
              <span className="font-medium">Decision summary</span>
              {item.actor && <span className="text-[0.714rem] text-muted">{item.actor}</span>}
              <span className="ml-auto text-[0.714rem] text-muted transition-transform group-open:rotate-90">›</span>
            </summary>
            <p className="ml-5 mt-1.5 border-l border-accent/35 pl-3 text-muted">{item.title}</p>
          </details>;
          return <article key={index} aria-label={`${label}: ${item.title}`} className="flex gap-2 text-xs leading-5">
            <ActivityGlyph tone={item.tone} />
            <div className="min-w-0">
              <p className={`break-words ${textClass}`}>{item.title}{item.actor && <span className="ml-1.5 text-[0.714rem] text-muted">{item.actor}</span>}</p>
              {(verbose || item.tone === "issue") && item.detail && item.detail !== item.title && (() => {
                const friendly = item.tone === "issue" ? knownFriendlyError(item.detail) : null;
                return <p className={`mt-0.5 break-words ${detailClass}`} title={friendly ? friendly.detail : undefined}>{friendly ? `${friendly.message}${friendly.action ? ` ${friendly.action}` : ""}` : item.detail}</p>;
              })()}
            </div>
          </article>;
        })}
      </div>
    )}
    {active && !hideHeader && quietFor >= 12 && !silent && <p role="status" className="mt-2 text-xs text-muted">Still waiting on the current operation · {elapsedLabel(quietFor)} since the last update</p>}
    {silent && !hideHeader && <p role="status" className="mt-2 text-xs text-yellow">No update for {elapsedLabel(quietFor)}. Memex can't tell whether this run is still working; it may be busy, stuck or disconnected.</p>}
    {!active && !ended && milestones.length > 0 && !hideHeader && <p role="status" className="mt-2 text-xs text-yellow">The stream stopped without a completion, failure or stop signal, so this run's outcome is unknown.</p>}
  </section>;
}
