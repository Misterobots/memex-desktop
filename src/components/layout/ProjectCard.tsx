import { useCallback, useEffect, useState } from "react";
import { desktop } from "../../lib/desktop";

type Summary = Awaited<ReturnType<NonNullable<ReturnType<typeof desktop>>["git"]["summary"]>>;

const basename = (path: string) => path.split(/[\/]/).filter(Boolean).pop() || path;
const REFRESH_MS = 30_000;

/** A three-line reference for the open project: where it is, what changed, what came last. */
export function ProjectCard({ path }: { path: string | null }) {
  const bridge = desktop();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (!bridge || !path) return;
    bridge.git.summary(path).then((next) => { setSummary(next); setFailed(false); }).catch(() => setFailed(true));
  }, [bridge, path]);

  useEffect(() => {
    setSummary(null); setFailed(false);
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", load); };
  }, [load]);

  if (!path) {
    return <div className="mx-2 mb-2 rounded-lg border border-border/40 px-3 py-2 text-xs text-muted">No project open. Pick or create one below.</div>;
  }

  const sync = summary?.isRepo && summary.ahead !== null && summary.behind !== null
    ? `↑${summary.ahead} ↓${summary.behind}` : summary?.isRepo ? "no upstream" : "";
  const changes = summary?.isRepo ? (summary.changed === 0 ? "clean" : `${summary.changed} changed`) : "";

  return (
    <div className="mx-2 mb-2 rounded-lg border border-border/40 bg-surface2/30 px-3 py-2 text-xs" aria-label="Project">
      <p className="truncate font-medium text-text" title={path}>
        {basename(path)}{summary?.isRepo && <span className="font-normal text-muted"> · {summary.branch ?? "detached"}</span>}
      </p>
      {failed ? <p className="mt-0.5 text-muted">Git status unavailable.</p>
        : !summary ? <p className="mt-0.5 text-muted">Reading…</p>
        : !summary.isRepo ? <p className="mt-0.5 text-muted">Not a git repository.</p>
        : <>
          <p className="mt-0.5 text-muted">{[sync, changes].filter(Boolean).join(" · ")}</p>
          <p className="truncate text-faint" title={summary.lastCommit?.subject}>
            {summary.lastCommit ? `${summary.lastCommit.subject} · ${summary.lastCommit.when}` : "No commits yet"}
          </p>
        </>}
    </div>
  );
}
