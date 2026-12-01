import { useEffect, useState } from "react";
import { getRunWorkItems, TERMINAL_WORK_ITEM_STATES, type WorkItem, type WorkItemState } from "../../lib/work-items-api";

const STATE_STYLE: Record<WorkItemState, string> = {
  open:       "border-border/60 text-muted",
  claimed:    "border-accent/50 text-accent",
  blocked:    "border-yellow/50 text-yellow",
  handed_off: "border-border/60 text-text/70",
  done:       "border-green/50 text-green",
  denied:     "border-red-400/50 text-red-400",
  canceled:   "border-border/60 text-muted",
  superseded: "border-border/60 text-muted",
  escalated:  "border-red-400/50 text-red-400",
};

const ORDER: WorkItemState[] = ["claimed", "blocked", "open", "escalated", "done", "handed_off", "denied", "canceled", "superseded"];

function when(at: number): string {
  if (!Number.isFinite(at)) return "";
  return new Date(at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const label = (state: string) => state.replace("_", " ");

/** Presentational list: one row per item, transitions and result block on expand. */
export function WorkItemListView({ items }: { items: WorkItem[] }) {
  if (!items.length) return <p className="text-xs text-muted">No work items for this run.</p>;
  const sorted = [...items].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.created_at - b.created_at);
  const counts = ORDER.filter((s) => items.some((i) => i.state === s)).map((s) => `${items.filter((i) => i.state === s).length} ${label(s)}`);
  return (
    <section aria-label="Work items" className="space-y-1.5">
      <p className="text-[11px] text-muted">{counts.join(" · ")} · <span className="text-faint">done is the worker's report, not acceptance</span></p>
      <ul className="space-y-1.5">
        {sorted.map((item) => (
          <li key={item.item_id}>
            <details className="group rounded-md border border-border/50 px-2.5 py-1.5">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-xs">
                <span className={`shrink-0 rounded-full border px-1.5 py-px text-[10px] uppercase tracking-wide ${STATE_STYLE[item.state] ?? STATE_STYLE.open}`}>{label(item.state)}</span>
                <span className="min-w-0 flex-1 truncate text-text/90" title={item.title}>{item.title}</span>
                <span className="shrink-0 text-[11px] text-muted">{item.destination}</span>
              </summary>
              <div className="mt-1.5 space-y-1.5 text-[11px] leading-4">
                {item.state === "blocked" && item.blocked_on && <p className="text-yellow">Blocked on: {item.blocked_on.replace(/^user:/, "your decision: ")}</p>}
                {item.closure_reason && <p className="text-muted">Closed: {item.closure_reason}</p>}
                {item.origin && item.origin !== "decomposer" && <p className="text-faint">Origin: {label(item.origin)}</p>}
                {item.result_block && (
                  <dl className="grid grid-cols-[auto,1fr] gap-x-2 gap-y-0.5">
                    {Object.entries(item.result_block).map(([field, value]) => (
                      <div key={field} className="contents"><dt className="text-muted">{field}</dt><dd className="break-words text-text/80">{value}</dd></div>
                    ))}
                  </dl>
                )}
                <ol aria-label={`Transitions for ${item.title}`} className="space-y-0.5 border-l border-border/60 pl-2">
                  {item.transitions.map((t) => (
                    <li key={t.seq} className="break-words text-text/75">
                      <span className="text-muted">{when(t.at)}</span> {t.from_state ? `${label(t.from_state)} → ` : ""}<span className="font-medium">{label(t.to_state)}</span>
                      <span className="text-muted"> · {t.actor} · {t.reason}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Loads a run's work items and polls while any of them can still change. */
export function WorkItemList({ runId, pollMs = 3000 }: { runId: string; pollMs?: number }) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await getRunWorkItems(runId);
      if (cancelled) return;
      if (result.ok) { setItems(result.items); setState("ready"); }
      else setState((prev) => prev === "ready" ? prev : "failed");
      const live = !result.ok || result.items.some((i) => !TERMINAL_WORK_ITEM_STATES.has(i.state));
      if (live && pollMs > 0) timer = setTimeout(() => void load(), pollMs);
    };
    setState("loading");
    void load();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [runId, pollMs]);

  if (state === "loading") return <p className="text-xs text-muted">Loading work items…</p>;
  if (state === "failed") return <p role="alert" className="text-xs text-red-300">Couldn't load this run's work items from the runtime. Retrying…</p>;
  return <WorkItemListView items={items} />;
}
