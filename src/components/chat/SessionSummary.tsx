import { useCallback, useMemo, useRef, useState } from "react";
import type { Session } from "../../types/memex";
import { useDismiss } from "../../lib/use-dismiss";
import { planFromEvents } from "../../lib/chat-narrative";
import { fileChangesOf, FileChanges, ChangeCounts } from "./FileChanges";
import { outputsFromEvents } from "../../lib/workspace-outputs";
import { MessageOutputs } from "./MessageOutputs";

/** Independent header popover. Never reads or changes agent-panel state. */
export function SessionSummary({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); trigger.current?.focus(); }, []);
  useDismiss(open, close, root);
  const data = useMemo(() => {
    if (!open) return { events: [], plan: null, changes: [], uploads: [], sources: [], outputs: [], unchecked: [], untracked: [] };
    const events = session.messages.flatMap(message => message.events ?? []);
    const plan = planFromEvents(events);
    const changes = fileChangesOf(events);
    const uploads = session.messages.flatMap(message => message.attachments ?? []);
    const calls = new Map<string, { name: string; url: string }>();
    const sources = new Map<string, string>();
    for (const event of events) {
      const d = event.data ?? {};
      const id = String(d.tool_call_id ?? "");
      if (event.type === "tool_call_start" || d.type === "tool_start") {
        const input = d.tool_input as Record<string, unknown> | undefined;
        const url = input?.url;
        if (d.tool_name === "web_fetch" && typeof url === "string" && /^https?:\/\//i.test(url)) calls.set(id, { name: "Fetched page", url });
      }
      if (event.type === "tool_call_result" || d.type === "tool_result") {
        const call = calls.get(id);
        const output = String(d.tool_output ?? d.output ?? event.content ?? "");
        if (call && !/^\s*(error|failed|denied)/i.test(output)) sources.set(call.url, call.name);
      }
    }
    const untracked = new Set<string>();
    for (const event of events) {
      const d = event.data ?? {};
      if (d.type === "work_item_error") untracked.add(String(d.content ?? event.content ?? "Work tracking failed."));
    }
    const unchecked = new Set<string>();
    for (const event of events) {
      const d = event.data ?? {};
      const block = d.type === "return_block" ? d.block as Record<string, unknown> | null | undefined : null;
      const value = typeof block?.["NOT CHECKED"] === "string" ? (block["NOT CHECKED"] as string).trim() : "";
      if (value && !/^(none|n\/a|-)\.?$/i.test(value)) unchecked.add(value);
    }
    return { events, plan, changes, uploads, sources: [...sources], outputs: outputsFromEvents(events), unchecked: [...unchecked], untracked: [...untracked] };
  }, [open, session.messages]);
  return <div ref={root} className="relative ml-auto shrink-0">
    <button ref={trigger} type="button" aria-label="Session details" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)} className="rounded-lg border border-border px-2 py-1 text-xs text-muted hover:bg-surface2">
      Session details {data.changes.length > 0 && <span>· {data.changes.length} files</span>}
    </button>
    {open && <section role="dialog" aria-label="Session details" className="absolute right-0 top-full z-40 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] max-h-[65vh] overflow-auto rounded-xl border border-border bg-surface p-4 text-sm shadow-xl">
      <div className="mb-3 flex items-start gap-2"><strong className="min-w-0 flex-1 break-words">{session.title || "Current session"}</strong><button type="button" aria-label="Close session details" onClick={close}>×</button></div>
      <details className="border-t border-border py-3"><summary className="cursor-pointer">Changes · This session <ChangeCounts changes={data.changes} /></summary>
        {data.changes.length ? <FileChanges changes={data.changes} /> : <p className="mt-2 text-xs text-muted">No recorded file changes.</p>}
      </details>
      <section className="border-t border-border py-3" aria-label="Task progress"><h3>Progress</h3>
        {data.plan ? <><p className="my-1 text-xs text-muted">{data.plan.items.filter(item => item.state === "done").length} of {data.plan.items.length} tasks reported complete · not independent verification</p><ol className="space-y-1">{data.plan.items.map((item, index) => <li key={`${item.task}-${index}`} className="text-xs"><span className="text-muted">{item.state} · </span>{item.task}</li>)}</ol></> : <p className="mt-1 text-xs text-muted">No structured task plan. Commands are activity, not completed tasks.</p>}
      </section>
      {data.unchecked.length > 0 && <section className="border-t border-border py-3" aria-label="Not checked"><h3>Not checked</h3>
        <p className="my-1 text-xs text-muted">Agents reported these as not verified.</p>
        <ul className="space-y-1">{data.unchecked.map(item => <li key={item} className="text-xs">{item}</li>)}</ul>
      </section>}
      {data.untracked.length > 0 && <section className="border-t border-border py-3" aria-label="Not tracked"><h3>Not tracked</h3>
        <p className="my-1 text-xs text-muted">These steps ran, but their task-board record failed to save after retries. They will not resume on their own after a restart.</p>
        <ul className="space-y-1">{data.untracked.map(item => <li key={item} className="break-words text-xs">{item}</li>)}</ul>
      </section>}
      <details className="border-t border-border py-3"><summary className="cursor-pointer">Outputs · {data.outputs.length}</summary>{data.outputs.length ? <MessageOutputs events={data.events} /> : <p className="mt-2 text-xs text-muted">No recorded outputs.</p>}</details>
      <section className="border-t border-border pt-3" aria-label="Session sources"><h3>Sources and inputs</h3>
        {data.uploads.map((item, index) => <p key={`${item.name}-${index}`} className="mt-1 break-words text-xs text-muted">Attached · {item.name}</p>)}
        {data.sources.map(([url]) => <a key={url} href={url} target="_blank" rel="noreferrer" className="mt-1 block break-all text-xs text-accent">{url}</a>)}
        {!data.uploads.length && !data.sources.length && <p className="mt-1 text-xs text-muted">No recorded uploads or fetched web pages.</p>}
      </section>
    </section>}
  </div>;
}
