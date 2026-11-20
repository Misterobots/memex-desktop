/**
 * Expert consult threads of a run (plan G4): who asked which expert what, the clarifying questions, and the
 * answer block (or that it failed). Built from the run's `expert_consult` events, which arrive as status
 * events whose payload carries `type: "expert_consult"`. Debate advisors show as consults by "debate".
 */
import type { RunEvent } from "../../types/memex";

const FIELDS = ["ASSESSMENT", "GUIDANCE", "REFERENCES", "RISKS", "CONFIDENCE", "OUTSIDE MY DOMAIN"] as const;

export interface ConsultThread {
  consultId: string;
  expert: string;
  caller: string;
  question: string;
  clarifications: string[];
  status: "asked" | "clarifying" | "answered" | "failed";
  block: Record<string, string> | null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Consult threads in the order they started. Pure, so it is tested without rendering. */
export function consultThreads(events: RunEvent[]): ConsultThread[] {
  const byId = new Map<string, ConsultThread>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const p = e.payload ?? {};
    if (p.type !== "expert_consult") continue;
    const id = str(p.consult_id);
    if (!id) continue;
    const t = byId.get(id) ?? { consultId: id, expert: str(p.expert), caller: str(p.caller), question: "", clarifications: [], status: "asked", block: null };
    const status = str(p.status);
    if (status === "asked" || (!t.question && status !== "clarifying")) t.question = t.question || str(p.question);
    if (status === "clarifying" && str(p.question)) t.clarifications.push(str(p.question));
    if (status === "answered" && p.block && typeof p.block === "object") t.block = p.block as Record<string, string>;
    if (status === "asked" || status === "clarifying" || status === "answered" || status === "failed") t.status = status;
    byId.set(id, t);
  }
  return [...byId.values()];
}

const STATUS_STYLE: Record<ConsultThread["status"], string> = {
  asked: "text-muted", clarifying: "text-yellow", answered: "text-green", failed: "text-red",
};

export function ConsultThreads({ events }: { events: RunEvent[] }) {
  const threads = consultThreads(events);
  if (threads.length === 0) return <p className="p-4 text-xs text-muted">No expert was consulted in this run.</p>;
  return (
    <ul className="space-y-3 p-4" aria-label="Expert consults">
      {threads.map((t) => (
        <li key={t.consultId} className="rounded-lg border border-border/60 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-text">{t.caller === "debate" ? "Debate" : t.caller || "A worker"} → {t.expert}</span>
            <span className={STATUS_STYLE[t.status]}>{t.status}</span>
            <code className="ml-auto text-[10px] text-faint">{t.consultId}</code>
          </div>
          {t.question && <p className="mt-1 text-text/90">{t.question}</p>}
          {t.clarifications.map((q, i) => (
            <p key={i} className="mt-1 border-l-2 border-yellow/40 pl-2 text-muted">Expert asked: {q}</p>
          ))}
          {t.block && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {FIELDS.filter((f) => t.block?.[f]).map((f) => (
                <div key={f} className="contents">
                  <dt className="text-[10px] uppercase tracking-wider text-faint">{f.toLowerCase()}</dt>
                  <dd className="whitespace-pre-wrap text-text/90">{t.block![f]}</dd>
                </div>
              ))}
            </dl>
          )}
          {t.status === "failed" && <p className="mt-1 text-red">The expert didn't give a usable answer; the caller was told not to rely on it.</p>}
        </li>
      ))}
    </ul>
  );
}
