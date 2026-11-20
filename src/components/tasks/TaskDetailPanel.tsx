import { Jargon } from "../shared/Jargon";
import { useCallback, useEffect, useState } from "react";
import type { MessageEvent, Task, TaskWorker } from "../../types/memex";
import { getTask, getTaskDiff, getTaskEventsDetailed, setTaskApproval, stopTask, taskEventsToMessageEvents, type TaskDiff } from "../../lib/tasks-api";
import { WebDiffViewer } from "./WebDiffViewer";
import { PushPreviewModal } from "./PushPreviewModal";
import { LiveActivity } from "../chat/LiveActivity";
import { WorkItemList } from "./WorkItemList";
import { JudgmentCard } from "../chat/JudgmentCard";

const WORKER_DOT: Record<string, string> = {
  running: "bg-yellow", completed: "bg-green", failed: "bg-red-400", pending: "bg-muted",
};

export function TaskDetailPanel({ id, onClose, onChange }: {
  id: string; onClose: () => void; onChange?: () => void;
}) {
  const [run,      setRun]      = useState<Task | null>(null);
  const [workers,  setWorkers]  = useState<TaskWorker[]>([]);
  const [events,   setEvents]   = useState<MessageEvent[]>([]);
  const [diff,     setDiff]     = useState<TaskDiff | null>(null);
  const [diffMsg,  setDiffMsg]  = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Gated GitHub push/PR (Phase F). Local-only: a page refresh losing the
  // shown PR link is acceptable — push/status exists for a defensive re-fetch
  // but isn't needed for the core flow since confirmPush's own response
  // already carries pr_url.
  const [pushModalOpen, setPushModalOpen] = useState(false);
  const [pushedPrUrl,   setPushedPrUrl]   = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [res, taskEvents] = await Promise.all([getTask(id), getTaskEventsDetailed(id)]);
      if (!res) {
        setLoadError("Could not load this task or refresh its latest state. Check the runtime connection and retry.");
        return;
      }
      setRun(res.run);
      setWorkers(res.workers);
      if (taskEvents.ok) {
        setEvents(taskEventsToMessageEvents(taskEvents.events));
        setLoadError(null);
      } else {
        setLoadError("Task details refreshed, but activity could not be refreshed. Check the runtime connection and retry.");
      }
    } catch {
      setLoadError("Could not load this task or refresh its latest state. Check the runtime connection and retry.");
    }
  }, [id]);

  const loadDiff = useCallback(async (isCurrent: () => boolean = () => true) => {
    setDiffMsg(null);
    try {
      const { diff: nextDiff, status } = await getTaskDiff(id);
      if (!isCurrent()) return;
      if (nextDiff) { setDiff(nextDiff); setDiffMsg(null); }
      else if (status === 409) setDiffMsg("Diff still being prepared…");
      else if (status === 0) setDiffMsg("Could not load the diff. Check the runtime connection and retry.");
      else setDiffMsg("No diff available.");
    } catch {
      if (!isCurrent()) return;
      setDiffMsg("Could not load the diff. Check the runtime connection and retry.");
    }
  }, [id]);

  useEffect(() => {
    setRun(null); setWorkers([]); setEvents([]); setDiff(null); setDiffMsg(null); setLoadError(null); setActionError(null);
    setPushModalOpen(false); setPushedPrUrl(null);
    void load();
  }, [load]);

  // Poll detail while the run is still in flight.
  useEffect(() => {
    if (run?.status !== "running") return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [run?.status, load]);

  // Fetch the diff once the run is done.
  useEffect(() => {
    if (!run || run.status === "running") return;
    if (!run.has_diff) { setDiffMsg("No file changes recorded for this run."); return; }
    let alive = true;
    void loadDiff(() => alive);
    return () => { alive = false; };
  }, [run?.status, run?.has_diff, loadDiff]);

  const stop = async () => {
    if (!run || run.status !== "running") return;
    setStopping(true);
    setActionError(null);
    try {
      if (await stopTask(id)) { await load(); onChange?.(); }
      else setActionError("Could not stop this task. Check the runtime connection and retry.");
    } catch {
      setActionError("Could not stop this task. Check the runtime connection and retry.");
    } finally { setStopping(false); }
  };
  const decide = async (decision: "approve" | "deny") => {
    setApproving(true);
    setActionError(null);
    try {
      if (await setTaskApproval(id, decision)) { await load(); onChange?.(); }
      else setActionError(`Could not ${decision} this task. Check the runtime connection and retry.`);
    } catch {
      setActionError(`Could not ${decision} this task. Check the runtime connection and retry.`);
    } finally { setApproving(false); }
  };

  if (!run && loadError) {
    return (
      <div className="fixed inset-0 z-40 bg-canvas flex flex-col items-center justify-center gap-3 px-6 text-center md:static md:z-auto md:flex-1">
        <p role="alert" className="max-w-sm text-sm text-red-300">{loadError}</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => void load()} className="rounded-md border border-border/60 px-3 py-1.5 text-xs text-text hover:bg-surface2">Retry</button>
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-muted hover:bg-surface2 hover:text-text">Close</button>
        </div>
      </div>
    );
  }

  if (!run) {
    return (
      <div className="fixed inset-0 z-40 bg-canvas flex items-center justify-center text-muted text-sm md:static md:z-auto md:flex-1">
        Loading…
      </div>
    );
  }

  const needsInput = run.status === "needs_input";
  const done = run.status === "completed" || run.status === "failed" || run.status === "cancelled";
  const decided = run.approval_state === "approved" || run.approval_state === "denied";

  return (
    <div className="fixed inset-0 z-40 bg-canvas flex flex-col overflow-hidden md:static md:z-auto md:flex-1">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 flex-shrink-0">
        <div className="min-w-0">
          <div className="text-sm font-medium text-text truncate">{run.title || run.coordination_id}</div>
          <div className="text-[10px] text-muted">
            {run.status} · {run.phase_name || "—"} {run.phase}/5 · {run.workers_completed}/{run.workers_total} workers
            {run.workers_failed ? ` · ${run.workers_failed} failed` : ""}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => void load()} title="Refresh task details" aria-label="Refresh task details" className="text-muted hover:text-text p-1 flex-shrink-0">↻</button>
          <button type="button" onClick={onClose} title="Close task details" aria-label="Close task details" className="text-muted hover:text-text p-1 flex-shrink-0">
            <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M2 2l8 8M10 2L2 10" />
            </svg>
          </button>
        </div>
      </div>

      {loadError && <div role="alert" className="border-b border-red-400/30 bg-red-400/10 px-4 py-2 text-xs text-red-200">
        {loadError} <button type="button" onClick={() => void load()} className="ml-2 underline hover:text-text">Retry</button>
      </div>}
      {actionError && <div role="alert" className="border-b border-red-400/30 bg-red-400/10 px-4 py-2 text-xs text-red-200">{actionError}</div>}

      {run.status === "running" && (
        <div className="flex-shrink-0 border-b border-border/40 px-4 py-3">
          <button onClick={stop} disabled={stopping}
            className="w-full px-3 py-2 text-xs rounded-lg border border-red-400/40 text-red-400 hover:bg-red-400/10 disabled:opacity-50">
            {stopping ? "Stopping…" : "Stop task"}
          </button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {needsInput && (
          <div className="rounded-lg border border-accent2/40 bg-accent2/10 px-3 py-2.5 text-xs text-text/90 leading-relaxed">
            ⏳ <span className="font-medium">Waiting for your input.</span> This build asked a clarifying
            question — open the <span className="text-accent2">Chat</span> tab and answer the card to let it proceed.
          </div>
        )}
        <div>
          <div className="text-[10px] text-muted uppercase tracking-wide mb-1.5"><Jargon term="pioneers">Pioneers</Jargon></div>
          <div className="space-y-1.5">
            {workers.map((w) => (
              <div key={w.worker_id} className="flex items-center gap-2 text-xs min-w-0">
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${WORKER_DOT[w.status] ?? "bg-muted"}`} />
                <span className="text-text/80 font-medium flex-shrink-0">{w.pioneer_name || w.role}</span>
                <span className="text-muted truncate">· {w.role} · {w.task}</span>
              </div>
            ))}
            {workers.length === 0 && <div className="text-xs text-muted">No workers yet.</div>}
          </div>
        </div>

        <JudgmentCard runId={run.coordination_id} onJudged={() => { void load(); onChange?.(); }} />

        <div>
          <div className="text-[10px] text-muted uppercase tracking-wide mb-1.5">Work items</div>
          <WorkItemList runId={run.coordination_id} />
        </div>

        <div>
          <div className="text-[10px] text-muted uppercase tracking-wide mb-1.5">Activity</div>
          {events.length ? (
            <LiveActivity
              events={events}
              active={run.status === "running"}
              waiting={run.status === "queued" || run.status === "needs_input"}
              verbose
              hideHeader
            />
          ) : (
            <p className="text-xs text-muted">No runtime activity recorded yet.</p>
          )}
        </div>

        {run.summary && (
          <div>
            <div className="text-[10px] text-muted uppercase tracking-wide mb-1">Summary</div>
            <p className="text-xs text-text/80 whitespace-pre-wrap leading-relaxed">{run.summary}</p>
          </div>
        )}
        {run.error && (
          <div>
            <div className="text-[10px] text-red-400 uppercase tracking-wide mb-1">Error</div>
            <p className="text-xs text-red-400/90 whitespace-pre-wrap">{run.error}</p>
          </div>
        )}

        {done && (
          <div>
            <div className="text-[10px] text-muted uppercase tracking-wide mb-1">
              Changes{diff?.truncated ? " (truncated)" : ""}
            </div>
            {diff ? <WebDiffViewer diff={diff.diff_text} /> : <div className="text-xs text-muted">{diffMsg ?? "Loading diff…"}{diffMsg?.startsWith("Could not load") && <button type="button" onClick={() => void loadDiff()} className="ml-2 underline hover:text-text">Retry</button>}</div>}
          </div>
        )}
      </div>

      {done && (
        <div className="flex-shrink-0 border-t border-border/40 p-3">
          {decided ? (
            <div className={`text-center text-xs ${run.approval_state === "approved" ? "text-green" : "text-red-400"}`}>
              {run.approval_state === "approved" ? "✓ Approved" : "✕ Denied"}
            </div>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => decide("deny")} disabled={approving}
                className="flex-1 px-3 py-2 text-sm rounded-lg border border-red-400/40 text-red-400 hover:bg-red-400/10 disabled:opacity-50">
                Deny
              </button>
              <button onClick={() => decide("approve")} disabled={approving}
                className="flex-1 px-3 py-2 text-sm rounded-lg bg-accent text-canvas hover:bg-accentdim disabled:opacity-50">
                {approving ? "…" : "Approve"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Gated push/PR — only for tasks created against a linked repo
         (New Task composer). Chat-originated tasks have no repo_url and this
         renders nothing, gracefully. */}
      {run.approval_state === "approved" && run.repo_url && (
        <div className="flex-shrink-0 border-t border-border/40 p-3">
          {pushedPrUrl ? (
            <a
              href={pushedPrUrl}
              target="_blank"
              rel="noreferrer"
              className="block text-center text-xs text-accent2 hover:text-accent2/80 underline truncate"
            >
              ✓ Pull request opened — {pushedPrUrl}
            </a>
          ) : (
            <button
              onClick={() => setPushModalOpen(true)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-accent2/40 text-accent2 hover:bg-accent2/10 transition-colors"
            >
              Open Pull Request →
            </button>
          )}
        </div>
      )}

      {pushModalOpen && (
        <PushPreviewModal
          coordinationId={id}
          diff={diff}
          onClose={() => setPushModalOpen(false)}
          onPushed={(prUrl) => { setPushedPrUrl(prUrl); setPushModalOpen(false); }}
        />
      )}
    </div>
  );
}
