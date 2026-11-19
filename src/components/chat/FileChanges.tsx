import type { MessageEvent } from "../../types/memex";

export interface FileChange {
  path: string;
  op: string;
  added: number;
  removed: number;
  diff: string;
}

function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

/** The file edits in a stretch of work, latest diff per file, in first-touched order. */
export function fileChangesOf(events: MessageEvent[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const e of events) {
    const data = (e.data ?? {}) as Record<string, unknown>;
    if (data.type !== "file_change") continue;
    const nested = (typeof data.content === "object" && data.content ? data.content : {}) as Record<string, unknown>;
    const path = String(data.path ?? nested.path ?? "");
    if (!path) continue;
    const diff = String(data.diff ?? nested.diff ?? "");
    const counted = countDiff(diff);
    const added = typeof (data.added ?? nested.added) === "number" ? Number(data.added ?? nested.added) : counted.added;
    const removed = typeof (data.removed ?? nested.removed) === "number" ? Number(data.removed ?? nested.removed) : counted.removed;
    const prior = byPath.get(path);
    byPath.set(path, {
      path,
      op: prior?.op === "created" ? "created" : String(data.op ?? nested.op ?? "modified"),
      added: (prior?.added ?? 0) + added,
      removed: (prior?.removed ?? 0) + removed,
      diff: prior?.diff ? `${prior.diff}\n${diff}` : diff,
    });
  }
  return [...byPath.values()];
}

export function ChangeCounts({ changes }: { changes: FileChange[] }) {
  const added = changes.reduce((n, c) => n + c.added, 0);
  const removed = changes.reduce((n, c) => n + c.removed, 0);
  return <span className="tabular-nums">
    {added > 0 && <span className="text-green">+{added}</span>}
    {added > 0 && removed > 0 && " "}
    {removed > 0 && <span className="text-red">-{removed}</span>}
  </span>;
}

/** Each changed file with its diff, collapsed per file. */
export function FileChanges({ changes }: { changes: FileChange[] }) {
  return <div className="space-y-1.5" aria-label="File changes">
    {changes.map((change) => <details key={change.path} open={changes.length === 1} className="group rounded-md border border-border/60 bg-surface2/30 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5">
        <span className="font-mono text-text/90 truncate">{change.path}</span>
        {change.op === "created" && <span className="text-[0.714rem] text-muted">new</span>}
        <span className="ml-auto"><ChangeCounts changes={[change]} /></span>
        <span aria-hidden className="text-faint transition-transform group-open:rotate-90">›</span>
      </summary>
      {change.diff && <pre className="max-h-80 overflow-auto border-t border-border/50 px-2.5 py-1.5 font-mono [font-size:var(--memex-code-font-size,0.8928rem)] leading-[1.45]">
        {change.diff.split("\n").filter((line) => !line.startsWith("+++") && !line.startsWith("---")).map((line, i) => <div key={i} className={
          line.startsWith("+") ? "bg-green/10 text-green"
            : line.startsWith("-") ? "bg-red/10 text-red"
            : line.startsWith("@@") ? "text-faint" : "text-text/70"
        }>{line || " "}</div>)}
      </pre>}
    </details>)}
  </div>;
}
