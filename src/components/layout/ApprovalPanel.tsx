import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { decideApproval, type ApprovalScope, type PendingApproval } from "../../lib/approvals";

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const first = (input: Record<string, unknown>, keys: string[]): string => {
  for (const key of keys) { const v = str(input[key]); if (v) return v; }
  return "";
};

/** What the tool will do, in the shape a person reads at a glance. */
export type ApprovalSummary =
  | { kind: "command"; command: string; cwd?: string }
  | { kind: "file"; path: string; removed: string; added: string; content: string }
  | { kind: "url"; url: string }
  | { kind: "json"; json: string };

export function summarizeApproval(toolName: string, input: Record<string, unknown>): ApprovalSummary {
  const command = first(input, ["command", "cmd", "script"]);
  if (command) return { kind: "command", command, cwd: first(input, ["cwd", "workdir", "working_directory"]) || undefined };
  const url = first(input, ["url", "uri"]);
  if (url) return { kind: "url", url };
  const path = first(input, ["path", "file_path", "filepath", "filename", "file"]);
  const removed = first(input, ["old_string", "old_text", "old"]);
  const added = first(input, ["new_string", "new_text", "new"]);
  const content = first(input, ["content", "text", "contents", "diff", "patch"]);
  if (path && (removed || added || content)) return { kind: "file", path, removed, added, content };
  void toolName;
  let json = "";
  try { json = JSON.stringify(input, null, 2) ?? ""; } catch { json = String(input); }
  return { kind: "json", json: json.length > 4000 ? `${json.slice(0, 4000)}\n…` : json };
}

const INSTALL_FIELDS: Array<[key: string, label: string]> = [
  ["name", "Tool"], ["purpose", "Intended use"], ["project_relevance", "How it applies to the project"],
  ["source", "Source"], ["command", "Command"],
];

function clip(text: string, lines = 24): string {
  const all = text.split("\n");
  return all.length > lines ? `${all.slice(0, lines).join("\n")}\n… ${all.length - lines} more lines` : text;
}

function Preview({ summary }: { summary: ApprovalSummary }) {
  const pre = "max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-canvas/70 px-3 py-2 font-mono text-[12px] leading-snug text-text/90";
  if (summary.kind === "command") {
    return <div>
      <pre data-testid="approval-command" className={pre}><span className="text-faint select-none">$ </span>{summary.command}</pre>
      {summary.cwd && <p className="mt-1 text-[11px] text-faint">in {summary.cwd}</p>}
    </div>;
  }
  if (summary.kind === "url") return <pre data-testid="approval-url" className={pre}>{summary.url}</pre>;
  if (summary.kind === "file") {
    return <div>
      <p className="mb-1 break-all font-mono text-[12px] text-text" data-testid="approval-path">{summary.path}</p>
      {(summary.removed || summary.added) ? (
        <pre data-testid="approval-diff" className={pre}>
          {summary.removed && clip(summary.removed, 12).split("\n").map((l, i) => <span key={`r${i}`} className="block text-red-300">- {l}</span>)}
          {summary.added && clip(summary.added, 12).split("\n").map((l, i) => <span key={`a${i}`} className="block text-emerald-300">+ {l}</span>)}
        </pre>
      ) : <pre data-testid="approval-content" className={pre}>{clip(summary.content)}</pre>}
    </div>;
  }
  return <pre data-testid="approval-json" className={pre}>{summary.json}</pre>;
}

function InstallReview({ input }: { input: Record<string, unknown> }) {
  return <dl data-testid="install-review" className="space-y-1.5 text-[12px]">
    {INSTALL_FIELDS.map(([key, label]) => (
      <div key={key}>
        <dt className="text-[11px] font-medium uppercase tracking-wide text-faint">{label}</dt>
        <dd className={`break-words text-text ${key === "command" ? "font-mono" : ""}`}>{(String(input?.[key] ?? "").trim() || "(not given)").slice(0, 600)}</dd>
      </div>
    ))}
    <p className="text-[11px] text-muted">Approve to install it now, or reject to stop. Rejecting ends this run, and the agent confirms what was rejected.</p>
  </dl>;
}

/**
 * The composer's approval panel: replaces the text box while the agent waits on a
 * tool approval. Enter approves, Esc denies, 1/2/3 pick approve / always (session) /
 * always (workspace). The draft lives in InputBar and is back when the queue empties.
 */
export function ApprovalPanel({ items, now }: { items: PendingApproval[]; now?: number }) {
  const item = items[0];
  const rootRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  const [tick, setTick] = useState(() => now ?? Date.now());
  const callId = item?.callId;

  useEffect(() => { setNote(""); rootRef.current?.focus(); }, [callId]);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!item) return null;

  const isInstall = item.toolName === "install_tool";
  const expired = item.status === "expired";
  const busy = item.status === "sending";
  const waited = Math.max(0, Math.floor((tick - item.receivedAt) / 1000));
  const summary = isInstall ? null : summarizeApproval(item.toolName, item.toolInput);

  const approve = (scope: ApprovalScope) => { if (!expired && !busy) void decideApproval(item.callId, true, scope); };
  const deny = () => { if (!expired && !busy) void decideApproval(item.callId, false, "once", note); };

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (expired) return;
    const target = e.target as HTMLElement;
    if (e.key === "Escape") { e.preventDefault(); deny(); return; }
    if (target.tagName === "TEXTAREA") {
      // In the note box Enter sends the denial with its instruction; Shift+Enter breaks a line.
      if (e.key === "Enter" && !e.shiftKey && note.trim()) { e.preventDefault(); deny(); }
      return;
    }
    if (target.tagName === "BUTTON") return; // Enter/Space activate the focused button.
    if (e.key === "Enter") { e.preventDefault(); approve("once"); }
    else if (e.key === "1") { e.preventDefault(); approve("once"); }
    else if (e.key === "2" && !isInstall) { e.preventDefault(); approve("session"); }
    else if (e.key === "3" && !isInstall) { e.preventDefault(); approve("workspace"); }
  }

  const btn = "h-8 rounded-lg px-3 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="group"
      aria-label="Tool approval"
      data-testid="approval-panel"
      onKeyDown={onKeyDown}
      className="relative rounded-2xl border border-amber-400/40 bg-surface px-3 pb-3 pt-3 shadow-lg shadow-black/10 focus:outline-none focus-visible:border-amber-300/70"
    >
      <div className="flex items-center gap-2 text-[12px]">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-amber-300" />
        <span className="font-medium text-text">{isInstall ? `Install ${str(item.toolInput?.name) || "a tool"}?` : `Allow ${item.toolName.replace(/_/g, " ")}?`}</span>
        <span className="ml-auto flex items-center gap-2 tabular-nums text-faint">
          {items.length > 1 && <span data-testid="approval-queue">1 of {items.length}</span>}
          <span>{waited}s</span>
        </span>
      </div>

      <div className="mt-2">
        {expired
          ? <p role="status" data-testid="approval-expired" className="rounded-lg bg-canvas/70 px-3 py-2 text-[12px] text-muted">This approval expired before you answered, so the step was skipped. The run continues.</p>
          : isInstall ? <InstallReview input={item.toolInput} /> : <Preview summary={summary!} />}
      </div>
      {item.error && !expired && <p role="alert" className="mt-1.5 text-[11px] text-red-300">{item.error}</p>}

      {!expired && <>
        <textarea
          ref={noteRef}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={1}
          aria-label="Tell it what to do instead"
          placeholder="Or tell it what to do instead… (Enter to deny with this note)"
          style={{ fieldSizing: "content" } as React.CSSProperties}
          className="mt-2 w-full resize-none rounded-lg border border-border/60 bg-transparent px-2.5 py-1.5 text-[12px] text-text placeholder-faint focus:border-accent/50 focus:outline-none max-h-24"
        />
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button type="button" disabled={busy} onClick={() => approve("once")} className={`${btn} bg-accent text-canvas hover:bg-accentdim`} title="Approve this call (Enter or 1)">
            {isInstall ? "Approve install" : "Approve"} <kbd className="ml-1 opacity-70">↵</kbd>
          </button>
          {!isInstall && <>
            <button type="button" disabled={busy} onClick={() => approve("session")} className={`${btn} border border-border/60 text-text hover:bg-surface2`} title="Approve now and for the rest of this session (2)">
              Always allow this session <kbd className="ml-1 opacity-60">2</kbd>
            </button>
            <button type="button" disabled={busy} onClick={() => approve("workspace")} className={`${btn} border border-border/60 text-text hover:bg-surface2`} title="Approve now and for this workspace (3)">
              Always allow in workspace <kbd className="ml-1 opacity-60">3</kbd>
            </button>
          </>}
          <button type="button" disabled={busy} onClick={deny} className={`${btn} ml-auto border border-border/60 text-muted hover:bg-surface2 hover:text-text`} title="Deny (Esc)">
            {isInstall ? "Reject" : "Deny"} <kbd className="ml-1 opacity-60">Esc</kbd>
          </button>
        </div>
      </>}
    </div>
  );
}
