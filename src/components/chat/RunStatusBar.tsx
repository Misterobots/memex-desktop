import { useEffect, useState } from "react";
import type { MessageEvent } from "../../types/memex";
import { currentActivity, formatElapsed, planFromEvents } from "../../lib/chat-narrative";
import { agentNow, agentWorkFromEvents } from "./AgentWorkTrace";
import { PlanChecklist } from "./PlanChecklist";

/**
 * One pinned line for a live run: what is happening now, plan progress, agents at
 * work, elapsed time, and how long since the last update. Replaces the scattered
 * "Still waiting…" rows and the separate task-list dock. The plan opens from here.
 */
export function RunStatusBar({ events, waitingSince }: { events: MessageEvent[]; waitingSince?: number }) {
  const [now, setNow] = useState(() => Date.now());
  const [planOpen, setPlanOpen] = useState(false);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);

  const started = events.find((e) => typeof e.receivedAt === "number")?.receivedAt;
  const last = [...events].reverse().find((e) => typeof e.receivedAt === "number")?.receivedAt;
  const quiet = last ? Math.floor((now - last) / 1000) : 0;
  const plan = planFromEvents(events);
  const done = plan?.items.filter((i) => i.state === "done" || i.state === "failed").length ?? 0;
  const currentItem = plan?.items.find((i) => i.state === "working") ?? plan?.items.find((i) => i.state === "pending");
  const working = agentWorkFromEvents(events).filter((a) => a.state === "working");
  const own = currentActivity(events) || "Working";
  const headline = waitingSince ? "Waiting for your approval" : working.length && (own === "Thinking" || own === "Working" || /Pioneer/.test(own))
    ? `${working[0].name}: ${agentNow(working[0].events)}` : own;

  // Docked to the top edge of the composer: the plan list opens upward from the strip.
  return <div aria-label="Run status" role="status" className="relative mx-2 rounded-t-xl border border-b-0 border-border bg-surface2/70">
    {planOpen && plan && <div data-testid="run-status-plan" className="absolute inset-x-0 bottom-full mb-1 max-h-56 overflow-y-auto rounded-xl border border-border bg-surface px-3 py-2 shadow-lg"><PlanChecklist events={events} /></div>}
    <div className="flex min-w-0 items-center gap-2.5 px-3 py-2 text-[0.857rem]">
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-accent status-dot-active" />
      <span className="min-w-0 truncate text-text">{headline}</span>
      {waitingSince && <span data-testid="run-status-waiting" className="shrink-0 text-[0.786rem] tabular-nums text-amber-300">{formatElapsed(Math.max(0, now - waitingSince))}</span>}
      {plan && plan.items.length > 0 && <button type="button" onClick={() => setPlanOpen((open) => !open)} aria-expanded={planOpen}
        className="flex min-w-0 shrink items-center gap-1.5 rounded-md border border-border/60 px-2 py-0.5 text-[0.786rem] text-muted hover:bg-surface2 hover:text-text">
        <span className="tabular-nums">{done}/{plan.items.length}</span>
        {currentItem && <span className="max-w-[16rem] truncate">{currentItem.task}</span>}
      </button>}
      {working.length > 0 && <span className="shrink-0 text-[0.786rem] text-muted">{working.length} agent{working.length === 1 ? "" : "s"} working</span>}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-[0.786rem] tabular-nums text-faint">
        {quiet >= 20 && <span className={quiet >= 90 ? "text-amber-300" : ""} title="Time since the runtime last reported anything">quiet {formatElapsed(quiet * 1000)}</span>}
        {started && <span>{formatElapsed(now - started)}</span>}
      </span>
    </div>
  </div>;
}
