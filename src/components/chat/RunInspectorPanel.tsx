import { useEffect, useState } from "react";
import { desktop, isDesktop }     from "../../lib/desktop";
import type { ArtifactRecord }   from "../../lib/desktop";
import type { RunRecord, RunEvent, RunEventType } from "../../types/memex";
import { ConsultThreads } from "./ConsultThreads";
import { modeLabel } from "../../types/memex";
import { AgentGraph } from "./AgentGraph";
import { ArtifactViewer } from "../artifacts/ArtifactViewer";
import { WorkItemList } from "../tasks/WorkItemList";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function duration(start: string, end?: string): string {
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  if (ms < 1000)  return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const EVENT_ICON: Record<RunEventType, string> = {
  message_chunk:  "▸",
  tool_call:      "⚙",
  permission:     "🔐",
  memory_read:    "🧠",
  memory_write:   "✏",
  file_write:     "📄",
  status:         "•",
  error:          "✕",
  done:           "✓",
};

const EVENT_COLOR: Record<RunEventType, string> = {
  message_chunk:  "text-text/50",
  tool_call:      "text-accent",
  permission:     "text-yellow-400",
  memory_read:    "text-purple-400",
  memory_write:   "text-purple-400",
  file_write:     "text-blue-400",
  status:         "text-text/50",
  error:          "text-red-400",
  done:           "text-green-400",
};

const STATUS_COLOR: Record<string, string> = {
  running:   "bg-yellow-400/20 text-yellow-300 border-yellow-400/30",
  done:      "bg-green-400/20  text-green-300  border-green-400/30",
  error:     "bg-red-400/20    text-red-300    border-red-400/30",
  cancelled: "bg-muted/20      text-muted      border-border/40",
};

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
interface Props {
  runId: string;
  onClose: () => void;
}

const INSPECTOR_TABS = ["timeline", "graph", "work", "consults", "artifacts", "payload"] as const;
const TAB_LABEL: Partial<Record<(typeof INSPECTOR_TABS)[number], string>> = { work: "work items" };

/** The runtime coordination id a run's events carry, if it was a coordinated run (plan C4). */
export function coordinationIdFromEvents(events: RunEvent[]): string | null {
  for (const event of events) {
    const p = event.payload ?? {};
    for (const key of ["coordination_id", "run_id"]) {
      const value = p[key];
      if (typeof value === "string" && /^coord-[\w-]+$/.test(value.trim())) return value.trim();
    }
  }
  return null;
}
type InspectorTab = (typeof INSPECTOR_TABS)[number];

/** The tab an arrow/Home/End key moves to, or null for any other key. Wraps at both ends. */
export function nextInspectorTab(current: InspectorTab, key: string): InspectorTab | null {
  const i = INSPECTOR_TABS.indexOf(current);
  if (key === "ArrowRight") return INSPECTOR_TABS[(i + 1) % INSPECTOR_TABS.length];
  if (key === "ArrowLeft") return INSPECTOR_TABS[(i - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length];
  if (key === "Home") return INSPECTOR_TABS[0];
  if (key === "End") return INSPECTOR_TABS[INSPECTOR_TABS.length - 1];
  return null;
}

export function RunInspectorPanel({ runId, onClose }: Props) {
  const [run,       setRun]       = useState<RunRecord | null>(null);
  const [events,    setEvents]    = useState<RunEvent[]>([]);
  const [artifs,    setArtifs]    = useState<ArtifactRecord[]>([]);
  const [tab,       setTab]       = useState<InspectorTab>("timeline");
  const [viewing,   setViewing]   = useState<ArtifactRecord | null>(null);
  // "loading" until the first read settles; "missing" when it answered without this run
  // (the list only reaches the 200 most recent runs); "failed" when the read itself threw.
  const [loadState, setLoadState] = useState<"loading" | "ready" | "missing" | "failed">("loading");
  const [loadError, setLoadError] = useState("");
  const [attempt,   setAttempt]   = useState(0);

  const bridge = desktop();
  // Windows/Linux use a native title-bar overlay on the right edge. Keep the
  // inspector close action inside the renderer's safe area so it cannot sit
  // underneath the minimize/maximize/close controls.
  const nativeWindowControls = isDesktop() && typeof navigator !== "undefined" && !/Mac/.test(navigator.userAgent);

  useEffect(() => {
    if (!bridge) return;

    let cancelled = false;
    setLoadState("loading");
    setLoadError("");

    const load = async () => {
      try {
        const [recent, evts, arts] = await Promise.all([
          bridge.runs.getRecent(200),
          bridge.runs.getEvents(runId),
          bridge.artifacts?.forRun(runId) ?? Promise.resolve([]),
        ]);
        if (cancelled) return;
        const found = recent.find((r) => r.id === runId) ?? null;
        setRun(found);
        setEvents(evts);
        setArtifs(arts);
        setLoadState(found ? "ready" : "missing");
      } catch (err) {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoadState("failed");
      }
    };

    void load();

    // Poll while run is still in progress
    const interval = setInterval(async () => {
      try {
        const evts = await bridge.runs.getEvents(runId);
        if (cancelled) return;
        setEvents(evts);
        const recent = await bridge.runs.getRecent(200);
        if (cancelled) return;
        const found = recent.find((r) => r.id === runId) ?? null;
        setRun(found);
        setLoadState(found ? "ready" : "missing");
        if (found?.status !== "running") clearInterval(interval);
      } catch {
        // A missed poll keeps what is already on screen; the next tick tries again.
      }
    }, 2000);

    return () => { cancelled = true; clearInterval(interval); };
  }, [runId, attempt]);

  // Count events by type
  const counts: Partial<Record<RunEventType, number>> = {};
  for (const e of events) {
    counts[e.type] = (counts[e.type] ?? 0) + 1;
  }
  const coordinationId = coordinationIdFromEvents(events);
  const toolCalls   = counts.tool_call   ?? 0;
  const fileWrites  = counts.file_write  ?? 0;
  const permissions = counts.permission  ?? 0;
  const memReads    = counts.memory_read ?? 0;
  const memWrites   = counts.memory_write ?? 0;
  const errors      = counts.error       ?? 0;

  return (
    <div className="flex h-full w-full max-w-full flex-col border-l border-border/40 bg-canvas flex-shrink-0 sm:w-[min(28rem,calc(100vw-1rem))]">

      {/* Header */}
      <div className={`flex items-center justify-between px-4 py-3 border-b border-border/40 flex-shrink-0 ${nativeWindowControls ? "pr-[140px]" : ""}`}>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-muted uppercase tracking-wide">Run Inspector</span>
          {run && (
            <span className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full border
              ${STATUS_COLOR[run.status] ?? STATUS_COLOR.cancelled}`}>
              {run.status}
            </span>
          )}
        </div>
        <button aria-label="Close run inspector" title="Close inspector (Esc)" onClick={onClose} className="text-muted hover:text-text p-0.5">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 3l10 10M13 3L3 13" />
          </svg>
        </button>
      </div>

      {!run ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-muted text-sm">
          {!bridge ? "Run details are only available in the Memex desktop app."
            : loadState === "loading" ? "Loading run details…"
            : loadState === "failed" ? (
              <>
                <p>Couldn't load this run's details.</p>
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className="rounded-md border border-border/60 px-2.5 py-1 text-xs text-text hover:border-accent/60">Try again</button>
                {loadError && <details className="text-[10px] text-faint"><summary className="cursor-pointer">Details</summary><p className="mt-1 font-mono break-all">{loadError}</p></details>}
              </>
            ) : (
              <>
                <p>This run isn't in the recent history anymore.</p>
                <p className="text-xs text-faint">Only the most recent runs are kept in the inspector, so older ones can't be opened.</p>
              </>
            )}
        </div>
      ) : (
        <>
          {/* Run metadata */}
          <div className="px-4 py-3 border-b border-border/40 space-y-1 flex-shrink-0">
            <div className="text-xs text-muted font-mono truncate" title={run.id}>{run.id.slice(0, 24)}…</div>
            <div className="text-xs text-text/80 truncate">{run.message || "—"}</div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 mt-2">
              {[
                ["Mode",    modeLabel(run.mode)],
                ["Model",   run.model],
                ["Profile", run.profile],
                ["Started", fmt(run.startedAt)],
                ["Duration", duration(run.startedAt, run.endedAt)],
                ["Events",  String(events.length)],
              ].map(([k, v]) => (
                <div key={k} className="flex gap-1">
                  <span className="text-[11px] text-muted min-w-[52px]">{k}</span>
                  <span className="text-[11px] text-text/80 truncate">{v}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Stats chips */}
          {(toolCalls + fileWrites + permissions + memReads + memWrites + errors) > 0 && (
            <div className="flex flex-wrap gap-1.5 px-4 py-2 border-b border-border/40 flex-shrink-0">
              {toolCalls   > 0 && <Chip label={`${toolCalls} tool`}       color="text-accent" />}
              {fileWrites  > 0 && <Chip label={`${fileWrites} write`}     color="text-blue-400" />}
              {permissions > 0 && <Chip label={`${permissions} perm`}     color="text-yellow-400" />}
              {memReads    > 0 && <Chip label={`${memReads} mem↑`}        color="text-purple-400" />}
              {memWrites   > 0 && <Chip label={`${memWrites} mem↓`}       color="text-purple-400" />}
              {errors      > 0 && <Chip label={`${errors} error`}         color="text-red-400" />}
            </div>
          )}

          {/* Tab bar: roving tabindex, Left/Right/Home/End move and select */}
          <div role="tablist" aria-label="Run inspector" className="flex border-b border-border/40 flex-shrink-0"
            onKeyDown={(event) => {
              const next = nextInspectorTab(tab, event.key);
              if (!next) return;
              event.preventDefault();
              setTab(next);
              document.getElementById(`run-inspector-tab-${next}`)?.focus();
            }}>
            {INSPECTOR_TABS.map((t) => (
              <button key={t}
                id={`run-inspector-tab-${t}`}
                role="tab"
                type="button"
                aria-selected={tab === t}
                aria-controls="run-inspector-tabpanel"
                tabIndex={tab === t ? 0 : -1}
                onClick={() => setTab(t)}
                className={`flex-1 py-1.5 text-[11px] capitalize transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent
                  ${tab === t ? "text-accent border-b border-accent" : "text-muted hover:text-text"}`}
              >
                {TAB_LABEL[t] ?? t}{t === "artifacts" && artifs.length > 0 ? ` (${artifs.length})` : ""}
              </button>
            ))}
          </div>

          {/* Content */}
          <div id="run-inspector-tabpanel" role="tabpanel" aria-labelledby={`run-inspector-tab-${tab}`} className="flex-1 overflow-y-auto">
            {tab === "timeline" && (
              <ol className="py-2">
                {events.map((e, i) => (
                  <li key={i} className="flex gap-2 px-4 py-1.5 hover:bg-surface2/20 group">
                    <span className={`w-4 text-center flex-shrink-0 text-xs mt-0.5 ${EVENT_COLOR[e.type] ?? "text-muted"}`}>
                      {EVENT_ICON[e.type] ?? "•"}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[11px] font-medium text-text/80">{e.type.replace("_", " ")}</span>
                        <span className="text-[10px] text-muted ml-auto">{fmt(e.ts)}</span>
                      </div>
                      <EventSummary event={e} />
                    </div>
                  </li>
                ))}
                {events.length === 0 && (
                  <li className="px-4 py-6 text-center text-xs text-muted">No events recorded</li>
                )}
              </ol>
            )}
            {tab === "graph" && (
              <AgentGraph events={events} />
            )}
            {tab === "work" && (
              <div className="p-4">
                {coordinationId
                  ? <WorkItemList runId={coordinationId} pollMs={run.status === "running" ? 3000 : 0} />
                  : <p className="text-xs text-muted">This run wasn't coordinated, so it has no work items.</p>}
              </div>
            )}
            {tab === "consults" && <ConsultThreads events={events} />}
            {tab === "artifacts" && (
              <div className="py-2">
                {artifs.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted">No artifacts for this run</p>
                ) : (
                  artifs.map((a) => <ArtifactRow key={a.id} artifact={a} onView={() => setViewing(a)} />)
                )}
              </div>
            )}
            {tab === "payload" && (
              <div className="p-4">
                <pre className="text-[10px] text-text/70 font-mono whitespace-pre-wrap break-all">
                  {JSON.stringify(run, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </>
      )}

      {viewing && <ArtifactViewer artifact={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------
function Chip({ label, color }: { label: string; color: string }) {
  return (
    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full border border-current/20 bg-current/10 ${color}`}>
      {label}
    </span>
  );
}

const ARTIFACT_ICON: Record<string, string> = {
  file: "📄", diff: "±", diagram: "⬡", report: "📋", log: "📜", image: "🖼",
};

function ArtifactRow({ artifact: a, onView }: { artifact: ArtifactRecord; onView: () => void }) {
  const bridge = desktop();
  const label = a.path ? a.path.split(/[/\\]/).pop() ?? a.name : a.name;
  const meta = [
    a.type,
    a.sizeBytes ? `${(a.sizeBytes / 1024).toFixed(1)} KB` : null,
  ].filter(Boolean).join(" · ");
  return (
    <div className="flex items-start gap-2 px-4 py-2 hover:bg-surface2/20 group">
      <span className="text-base flex-shrink-0 mt-0.5">{ARTIFACT_ICON[a.type] ?? "📦"}</span>
      <div className="flex-1 min-w-0">
        <div className="text-xs text-text/80 truncate font-medium">{label}</div>
        <div className="text-[10px] text-muted">{meta}</div>
        <div className="flex gap-3 mt-0.5">
          {a.content && (
            <button onClick={onView} className="text-[10px] text-accent hover:underline">View</button>
          )}
          {a.path && (
            <button
              onClick={() => bridge?.shell.openExternal(`file://${a.path}`)}
              className="text-[10px] text-accent hover:underline"
            >Open file</button>
          )}
        </div>
      </div>
    </div>
  );
}

function EventSummary({ event }: { event: RunEvent }) {
  const p = event.payload;
  if (!p || Object.keys(p).length === 0) return null;

  const summary =
    event.type === "tool_call"     ? (p.name    as string | undefined)?.slice(0, 40) :
    event.type === "file_write"    ? (p.path    as string | undefined)?.slice(-40) :
    event.type === "error"         ? (p.message as string | undefined)?.slice(0, 60) :
    event.type === "permission"    ? `${p.action} — ${(p.subject as string)?.slice(-30)}` :
    event.type === "memory_read"   ? `"${(p.query as string)?.slice(0, 40)}"` :
    event.type === "memory_write"  ? `${(p.content as string)?.slice(0, 40)}` :
    null;

  if (!summary) return null;
  return <div className="text-[10px] text-muted truncate">{summary}</div>;
}
