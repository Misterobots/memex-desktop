import type { MessageEvent } from "../../types/memex";
import { planFromEvents, type PlanItemState } from "../../lib/chat-narrative";

const mark: Record<PlanItemState, { glyph: string; className: string; label: string }> = {
  pending: { glyph: "○", className: "text-faint", label: "Waiting" },
  working: { glyph: "◐", className: "text-accent", label: "In progress" },
  done: { glyph: "✓", className: "text-green", label: "Done" },
  failed: { glyph: "✕", className: "text-red", label: "Didn't finish" },
};

/** The coordinator's plan, ticking off as each worker finishes. */
export function PlanChecklist({ events }: { events: MessageEvent[] }) {
  const plan = planFromEvents(events);
  if (!plan?.items.length) return null;
  return (
    <ol aria-label="Plan" className="space-y-1 rounded-lg border border-border/50 bg-surface2/30 px-3 py-2 text-xs">
      {plan.items.map((item, index) => {
        const m = mark[item.state];
        return (
          <li key={index} className="flex gap-2 leading-5">
            <span aria-label={m.label} className={`w-3 shrink-0 text-center ${m.className}`}>{m.glyph}</span>
            <span className={item.state === "done" ? "text-muted" : "text-text/90"}>
              {item.worker && <span className="font-medium text-text">{item.worker} </span>}
              {item.role && <span className="text-muted">({item.role}) </span>}{item.task}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
