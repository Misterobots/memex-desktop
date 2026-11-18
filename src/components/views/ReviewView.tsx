import { useShallow } from "zustand/react/shallow";
import { useCallback, useEffect, useRef, useState } from "react";
import { desktop } from "../../lib/desktop";
import { useStore } from "../../lib/store";
import { MODE_FLAGS } from "../../types/memex";
import { runRoleModels, runRoleRoutes, streamChat } from "../../lib/sse-stream";
import { buildReviewPrompt, type ReviewFile } from "../../lib/review-prompt";
import { MessageContent } from "../chat/MessageContent";
import { PullRequestsView } from "./PullRequestsView";

type Change = { path: string; status: string };
const MAX_FILES_PER_REVIEW = 30;

const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
const STATUS_LABEL: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflict: "!", other: "?" };

function DiffText({ diff }: { diff: string }) {
  return (
    <pre className="min-w-0 overflow-auto p-3 text-[11px] leading-snug">
      {diff.split("\n").map((line, index) => (
        <div
          key={index}
          className={line.startsWith("+") && !line.startsWith("+++") ? "text-green"
            : line.startsWith("-") && !line.startsWith("---") ? "text-red-300"
            : line.startsWith("@@") ? "text-accent" : "text-muted"}
        >{line || " "}</div>
      ))}
    </pre>
  );
}

/**
 * Review: the open project's uncommitted changes, and an AI read of them. It only reads. The
 * model is given the diffs as text in a plain chat turn, so it cannot edit files or run anything.
 */
function ChangesReview() {
  const bridge = desktop();
  const { cwd, selectedModel } = useStore(useShallow((s) => ({ cwd: s.cwd, selectedModel: s.selectedModel })));
  const project = cwd || null;
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ diff: string; truncated: boolean } | null>(null);
  const [error, setError] = useState("");
  const [review, setReview] = useState("");
  const [partial, setPartial] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  const load = useCallback(() => {
    if (!bridge || !project) return;
    setError("");
    bridge.git.changes(project)
      .then((list) => { setChanges(list); setSelected((current) => list.some((c) => c.path === current) ? current : null); })
      .catch(() => { setChanges([]); setError("Could not read this project's changes. Is it a git repository?"); });
  }, [bridge, project]);

  useEffect(() => { setChanges(null); setSelected(null); setDiff(null); setReview(""); setPartial([]); load(); }, [load]);
  useEffect(() => () => cancelRef.current?.(), []);

  const open = (change: Change) => {
    if (!bridge || !project) return;
    setSelected(change.path); setDiff(null);
    bridge.git.fileDiff(project, change.path, change.status === "untracked")
      .then(setDiff)
      .catch(() => setError("Could not read that file's diff."));
  };

  const runReview = async (targets: Change[]) => {
    if (!bridge || !project || !targets.length || running) return;
    setError(""); setReview(""); setPartial([]); setRunning(true);
    let files: ReviewFile[];
    try {
      files = [];
      for (const change of targets.slice(0, MAX_FILES_PER_REVIEW)) {
        const read = await bridge.git.fileDiff(project, change.path, change.status === "untracked");
        files.push({ path: change.path, status: change.status, diff: read.diff, truncated: read.truncated });
      }
    } catch {
      setRunning(false);
      setError("Could not read the changes to review.");
      return;
    }
    const skipped = targets.slice(MAX_FILES_PER_REVIEW).map((c) => c.path);
    const { prompt, omitted } = buildReviewPrompt(basename(project), files);
    setPartial([...omitted, ...skipped]);
    try {
      let text = "";
      cancelRef.current = streamChat({
        messages: [{ role: "user", content: prompt }],
        mode: "chat",
        modeFlags: MODE_FLAGS.chat,
        model: selectedModel,
        roleModels: await runRoleModels(),
        roleRoutes: await runRoleRoutes(),
        onEvent: (event) => {
          if (event.type === "message" || event.type === "response") { text += event.content; setReview(text); }
        },
        onDone: () => { cancelRef.current = null; setRunning(false); },
        onError: (err) => { cancelRef.current = null; setRunning(false); setError(err.message); },
      });
    } catch (error) {
      setRunning(false);
      setError(error instanceof Error ? error.message : "Could not start the AI review.");
    }
  };
  const stop = () => { cancelRef.current?.(); cancelRef.current = null; setRunning(false); };

  if (!bridge) return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">Review is available in Memex Desktop.</div>;
  if (!project) {
    return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">Open a project to review its changes.</div>;
  }

  const current = changes?.find((c) => c.path === selected) ?? null;

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-64 flex-shrink-0 flex-col border-r border-border/60" aria-label="Changed files">
        <div className="flex items-center justify-between border-b border-border/40 px-3 py-2.5">
          <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted" title={project}>{basename(project)}</span>
          <button onClick={load} className="text-xs text-accent hover:text-accent/80">Refresh</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {changes === null ? <p className="px-3 py-2 text-xs text-muted">Reading…</p>
            : changes.length === 0 ? <p className="px-3 py-2 text-xs text-muted">No uncommitted changes.</p>
            : changes.map((change) => (
              <button
                key={change.path}
                onClick={() => open(change)}
                aria-current={selected === change.path ? "true" : undefined}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${selected === change.path ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}
              >
                <span className="w-4 flex-shrink-0 font-mono text-[10px] text-accent" title={change.status}>{STATUS_LABEL[change.status] ?? "?"}</span>
                <span className="truncate" title={change.path}>{change.path}</span>
              </button>
            ))}
        </div>
        <div className="space-y-1.5 border-t border-border/40 p-2">
          <button
            disabled={!changes?.length || running}
            onClick={() => void runReview(changes ?? [])}
            className="w-full rounded-md bg-accent/10 px-3 py-1.5 text-xs text-accent hover:bg-accent/20 disabled:opacity-40"
          >Review all changes with AI</button>
          <button
            disabled={!current || running}
            onClick={() => current && void runReview([current])}
            className="w-full rounded-md border border-border/60 px-3 py-1.5 text-xs text-muted hover:text-text disabled:opacity-40"
          >Review this file</button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {error && <p role="alert" className="border-b border-border/40 px-4 py-2 text-xs text-red-300">{error}</p>}
        {(review || running) && (
          <section aria-label="AI review" className="max-h-[55%] flex-shrink-0 overflow-y-auto border-b border-border/60 px-5 py-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-medium text-text">AI review</h2>
              {running && <button onClick={stop} className="text-xs text-muted hover:text-text">Stop</button>}
            </div>
            {partial.length > 0 && <p className="mb-2 text-xs text-yellow">Partial review: {partial.length} file{partial.length === 1 ? "" : "s"} did not fit and {partial.length === 1 ? "was" : "were"} left out ({partial.join(", ")}).</p>}
            {review ? <MessageContent content={review} /> : <p className="text-xs text-muted">Reading the changes…</p>}
            <p className="mt-2 text-[11px] text-faint">Generated by {selectedModel || "the selected model"} from the diffs only. It did not run the code or tests; treat it as a second pair of eyes.</p>
          </section>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {current ? (diff ? <>
            {diff.truncated && <p className="px-4 pt-2 text-xs text-yellow">This diff is very large and is shown cut short.</p>}
            {diff.diff ? <DiffText diff={diff.diff} /> : <p className="p-4 text-xs text-muted">No textual changes (a binary file, a mode change, or an empty file).</p>}
          </> : <p className="p-4 text-xs text-muted">Reading…</p>)
            : <p className="p-4 text-xs text-muted">Pick a changed file to see its diff, or review everything at once.</p>}
        </div>
      </main>
    </div>
  );
}

/** Code review: the project's uncommitted changes with an AI reviewer, and its pull requests. */
export function ReviewView() {
  const [section, setSection] = useState<"changes" | "pulls">("changes");
  const tab = (id: "changes" | "pulls", label: string) => (
    <button
      role="tab"
      aria-selected={section === id}
      onClick={() => setSection(id)}
      className={`rounded-md px-2.5 py-1 text-xs transition-colors ${section === id ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}
    >{label}</button>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="tablist" aria-label="Review" className="flex h-10 flex-shrink-0 items-center gap-1 border-b border-border/60 bg-surface px-4">
        {tab("changes", "Changes")}
        {tab("pulls", "Pull requests")}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 [&>*]:min-h-0 [&>*]:min-w-0 [&>*]:flex-1">
        {section === "changes" ? <ChangesReview /> : <PullRequestsView />}
      </div>
    </div>
  );
}
