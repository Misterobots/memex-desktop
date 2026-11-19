import { useShallow } from "zustand/react/shallow";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../lib/store";
import { desktop, isDesktop } from "../../lib/desktop";
import { STUDIO_KINDS, studioKindForExperience } from "../../lib/studio";
import { libraryItems, type LibraryItem } from "../../lib/studio-library";
import { FRIDAY_BODY_ROOT } from "../../lib/cad-print-api";
import { ConversationPane } from "../chat/ConversationPane";
import { InputBar } from "../layout/InputBar";
import { CadWorkspacePanel } from "../dev/CadWorkspacePanel";
import { PrintWorkflowPanel } from "../dev/PrintWorkflowPanel";
import { BrowserView } from "./BrowserView";
import { SessionList } from "../sidebar/SessionList";
import { MessageOutputs } from "../chat/MessageOutputs";

type Panel = "create" | "open-design" | "cad" | "print";

const OPEN_DESIGN_KEY = "memex.studio.openDesignUrl";
// Open Design's own default for its Docker/desktop install.
export const OPEN_DESIGN_DEFAULT_URL = "http://127.0.0.1:7456";
const OPEN_DESIGN_HOME = "https://github.com/nexu-io/open-design";

const readStoredUrl = () => {
  try { return localStorage.getItem(OPEN_DESIGN_KEY) || OPEN_DESIGN_DEFAULT_URL; } catch { return OPEN_DESIGN_DEFAULT_URL; }
};

/** http(s) only: this URL is handed to the native browser pane. */
export function parseOpenDesignUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch { return null; }
}

/**
 * Open Design (https://github.com/nexu-io/open-design) is a separate local app. Memex shows its
 * own UI in the sandboxed native pane when it is running, and never installs or starts it.
 */
export function OpenDesignPane() {
  const bridge = desktop();
  const [url, setUrl] = useState(readStoredUrl);
  const [draft, setDraft] = useState(url);
  const [status, setStatus] = useState<"checking" | "up" | "down">("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    setStatus("checking");
    // A no-cors request resolves (opaquely) when something answers and rejects when nothing does.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    fetch(url, { mode: "no-cors", signal: controller.signal })
      .then(() => { if (active) setStatus("up"); })
      .catch(() => { if (active) setStatus("down"); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [bridge, url, attempt]);

  if (!bridge) {
    return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">Open Design is available in Memex Desktop.</div>;
  }
  if (status === "up") return <BrowserView initialUrl={url} lockAddress />;

  const apply = () => {
    const parsed = parseOpenDesignUrl(draft);
    if (!parsed) return;
    try { localStorage.setItem(OPEN_DESIGN_KEY, parsed); } catch { /* storage unavailable */ }
    setUrl(parsed); setDraft(parsed); setAttempt((n) => n + 1);
  };
  const draftValid = parseOpenDesignUrl(draft) !== null;

  return (
    <section className="flex flex-1 items-center justify-center p-6 text-sm" aria-live="polite">
      {status === "checking" ? <p className="text-muted">Looking for Open Design…</p> : (
        <div className="max-w-md space-y-3 text-center">
          <p className="text-text">Open Design isn't running at this address.</p>
          <p className="text-xs text-muted">
            Open Design is a separate local app with its own design systems, skills and exports (HTML, PDF, PPTX, MP4).
            Start it, then retry. Memex does not install or start it for you.
          </p>
          <label className="block text-left text-xs text-muted" htmlFor="open-design-url">Address</label>
          <input
            id="open-design-url"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") apply(); }}
            className="w-full rounded-lg border border-border/60 bg-surface2 px-3 py-1.5 font-mono text-xs text-text focus:outline-none focus:ring-1 focus:ring-accent/60"
          />
          {!draftValid && <p role="alert" className="text-left text-xs text-red-300">Enter an http:// or https:// address.</p>}
          <div className="flex justify-center gap-2">
            <button onClick={apply} disabled={!draftValid} className="rounded-md bg-accent/10 px-3 py-1.5 text-accent hover:bg-accent/20 disabled:opacity-40">Retry</button>
            <button onClick={() => void bridge.shell.openExternal(OPEN_DESIGN_HOME)} className="rounded-md border border-border px-3 py-1.5 text-muted hover:text-text">About Open Design</button>
          </div>
        </div>
      )}
    </section>
  );
}

const RAIL_KEY = "memex.studio.railOpen";
const readRailOpen = () => { try { return localStorage.getItem(RAIL_KEY) !== "0"; } catch { return true; } };

const when = (timestamp: number) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(timestamp);

/** Everything Studio has made, across all kinds, with a way back to the conversation that made it. */
export function StudioLibrary({ onOpen }: { onOpen: (item: LibraryItem) => void }) {
  const sessions = useStore((s) => s.sessions);
  const items = useMemo(() => libraryItems(sessions), [sessions]);
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const shown = query.trim()
    ? items.filter((i) => `${i.name} ${i.sessionTitle} ${i.type}`.toLowerCase().includes(query.trim().toLowerCase()))
    : items;

  if (items.length === 0) {
    return <p className="px-3 py-4 text-xs text-muted">Nothing made yet. Pages, images and other results appear here as you create them.</p>;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-2">
        <label className="sr-only" htmlFor="studio-library-search">Search library</label>
        <input
          id="studio-library-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search library"
          className="w-full rounded-md border border-border/60 bg-canvas/40 px-2.5 py-1.5 text-xs text-text placeholder-faint focus:border-accent/60 focus:outline-none"
        />
      </div>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2" aria-label="Library">
        {shown.length === 0 && <li className="px-2 py-2 text-xs text-muted">No matches.</li>}
        {shown.map((item) => (
          <li key={item.id} className="rounded-lg border border-border/40 bg-surface2/30 p-2">
            <p className="truncate text-xs font-medium text-text" title={item.name}>{item.name}</p>
            <p className="truncate text-[11px] text-muted" title={item.sessionTitle}>{item.type} · {item.sessionTitle} · {when(item.timestamp)}</p>
            <div className="mt-1.5 flex gap-1.5">
              <button onClick={() => onOpen(item)} className="rounded-md bg-accent/10 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/20">Open thread</button>
              <button
                aria-expanded={previewId === item.id}
                onClick={() => setPreviewId(previewId === item.id ? null : item.id)}
                className="rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted hover:text-text"
              >{previewId === item.id ? "Hide" : "Preview"}</button>
            </div>
            {previewId === item.id && <div className="mt-2"><MessageOutputs events={[item.event]} /></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StudioCreate() {
  const { studioKind: kindId, setStudioKind, setActiveSession, featureFlags } = useStore(useShallow((s) => ({ studioKind: s.studioKind, setStudioKind: s.setStudioKind, setActiveSession: s.setActiveSession, featureFlags: s.featureFlags })));
  const [railOpen, setRailOpen] = useState(readRailOpen);
  const [railTab, setRailTab] = useState<"threads" | "library">("threads");
  const toggleRail = () => setRailOpen((open) => {
    try { localStorage.setItem(RAIL_KEY, open ? "0" : "1"); } catch { /* storage unavailable */ }
    return !open;
  });
  const [prefillText, setPrefillText] = useState("");
  const kinds = useMemo(() => STUDIO_KINDS.filter((k) => featureFlags?.[k.feature] !== false), [featureFlags]);
  const kind = kinds.find((k) => k.id === kindId) ?? kinds[0];
  const session = useStore((s) => (kind ? s.activeSession(kind.experience) : undefined));
  const empty = !session || session.messages.length === 0;

  // A kind the backend no longer allows must not stay selected.
  useEffect(() => { if (kind && kind.id !== kindId) setStudioKind(kind.id); }, [kind, kindId, setStudioKind]);
  useEffect(() => { setPrefillText(""); }, [kindId]);

  if (!kind) return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">Studio is switched off for your account.</div>;

  const openFromLibrary = (item: LibraryItem) => {
    // Kinds that share a bucket keep the one already chosen, so the picker does not jump.
    const shared = kinds.find((k) => k.id === kindId && k.experience === item.experience);
    const target = shared?.id ?? studioKindForExperience(item.experience);
    if (target && kinds.some((k) => k.id === target)) setStudioKind(target);
    setActiveSession(item.sessionId, item.experience);
    setRailTab("threads");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="What are you making?" className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-4 py-2">
        <button
          onClick={toggleRail}
          aria-expanded={railOpen}
          aria-controls="studio-rail"
          className="mr-2 rounded-md border border-border/40 px-2 py-1 text-[11px] text-muted hover:text-text"
        >{railOpen ? "Hide threads" : "Threads & library"}</button>
        <span className="mr-1 text-[11px] text-muted">Making</span>
        {kinds.map((k) => (
          <button
            key={k.id}
            aria-pressed={k.id === kind.id}
            onClick={() => setStudioKind(k.id)}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${k.id === kind.id
              ? "border-accent/50 bg-accent/10 text-accent"
              : "border-border/40 text-muted hover:text-text"}`}
          >{k.label}</button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1">
        {railOpen && (
          <aside id="studio-rail" aria-label="Studio threads and library" className="flex w-64 flex-shrink-0 flex-col border-r border-border/60">
            <div role="tablist" aria-label="Threads or library" className="flex flex-shrink-0 gap-1 border-b border-border/40 px-3 py-2">
              {(["threads", "library"] as const).map((id) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={railTab === id}
                  onClick={() => setRailTab(id)}
                  className={`rounded-md px-2.5 py-1 text-xs capitalize transition-colors ${railTab === id ? "bg-surface2 text-text" : "text-muted hover:text-text"}`}
                >{id}</button>
              ))}
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              {railTab === "threads"
                ? <SessionList experience={kind.experience} newLabel={`New ${kind.label.toLowerCase()}`} />
                : <StudioLibrary onOpen={openFromLibrary} />}
            </div>
          </aside>
        )}
        <main className="flex min-w-0 flex-1 flex-col min-h-0">
          {empty ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center select-none">
              <div className="max-w-2xl">
                <h1 className="text-2xl font-medium text-text">{kind.title}</h1>
                <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-muted">{kind.blurb}</p>
                <div className="mt-7 grid gap-2.5 text-left sm:grid-cols-2">
                  {kind.examples.map((example) => (
                    <button
                      key={example}
                      onClick={() => setPrefillText(example)}
                      className="rounded-xl border border-border/60 bg-surface px-4 py-3 text-xs text-left text-muted transition-colors hover:bg-surface2 hover:text-text"
                    >{example}</button>
                  ))}
                </div>
              </div>
            </div>
          ) : <ConversationPane experience={kind.experience} />}
          <InputBar
            key={kind.id}
            experience={kind.experience}
            lockMode={kind.lockMode}
            lockModeLabel={kind.lockModeLabel}
            placeholder={kind.placeholder}
            prefillText={prefillText}
          />
        </main>
      </div>
    </div>
  );
}

/** One workspace for making things: Create, Open Design, and the 3D & CAD / Print tools. */
export function StudioView() {
  const { featureFlags, setActiveTab, setCwd } = useStore(useShallow((s) => ({ featureFlags: s.featureFlags, setActiveTab: s.setActiveTab, setCwd: s.setCwd })));
  const [panel, setPanel] = useState<Panel>("create");
  const native = isDesktop();
  const makerAllowed = native && featureFlags?.art !== false;

  const tabClass = (id: Panel, disabled = false) =>
    `rounded-md px-2.5 py-1 text-xs transition-colors ${panel === id ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"} ${disabled ? "cursor-not-allowed opacity-50" : ""}`;
  const shown: Panel = (panel === "cad" || panel === "print") && !makerAllowed ? "create" : panel;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Studio tools" className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-border/60 bg-surface px-4">
        <button type="button" aria-pressed={shown === "create"} onClick={() => setPanel("create")} className={tabClass("create")}>Create</button>
        <button type="button" aria-pressed={shown === "open-design"} onClick={() => setPanel("open-design")} className={tabClass("open-design")}>Open Design</button>
        {makerAllowed && <>
          <button type="button" aria-pressed={shown === "cad"} onClick={() => setPanel("cad")} className={tabClass("cad")}>3D &amp; CAD</button>
          <button type="button" aria-pressed={shown === "print"} onClick={() => setPanel("print")} className={tabClass("print")}>Print</button>
        </>}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 [&>*]:min-h-0 [&>*]:min-w-0 [&>*]:flex-1">
        {shown === "create" && <StudioCreate />}
        {shown === "open-design" && <OpenDesignPane />}
        {shown === "cad" && <CadWorkspacePanel onOpenSource={() => { setCwd(FRIDAY_BODY_ROOT); setActiveTab("dev"); }} onGoToPrint={() => setPanel("print")} />}
        {shown === "print" && <PrintWorkflowPanel />}
      </div>
    </div>
  );
}
