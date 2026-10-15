import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../lib/store";
import { desktop, isDesktop } from "../../lib/desktop";
import { STUDIO_KINDS } from "../../lib/studio";
import { FRIDAY_BODY_ROOT } from "../../lib/cad-print-api";
import { ConversationPane } from "../chat/ConversationPane";
import { InputBar } from "../layout/InputBar";
import { CadWorkspacePanel } from "../dev/CadWorkspacePanel";
import { PrintWorkflowPanel } from "../dev/PrintWorkflowPanel";
import { BrowserView } from "./BrowserView";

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

function StudioCreate() {
  const { studioKind: kindId, setStudioKind, activeSession, featureFlags } = useStore();
  const [prefillText, setPrefillText] = useState("");
  const kinds = useMemo(() => STUDIO_KINDS.filter((k) => featureFlags?.[k.feature] !== false), [featureFlags]);
  const kind = kinds.find((k) => k.id === kindId) ?? kinds[0];
  const session = kind ? activeSession(kind.experience) : undefined;
  const empty = !session || session.messages.length === 0;

  // A kind the backend no longer allows must not stay selected.
  useEffect(() => { if (kind && kind.id !== kindId) setStudioKind(kind.id); }, [kind, kindId, setStudioKind]);
  useEffect(() => { setPrefillText(""); }, [kindId]);

  if (!kind) return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">Studio is switched off for your account.</div>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="What are you making?" className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-4 py-2">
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
  const { featureFlags, setActiveTab, setCwd } = useStore();
  const [panel, setPanel] = useState<Panel>("create");
  const native = isDesktop();
  const makerAllowed = native && featureFlags?.art !== false;

  const tabClass = (id: Panel, disabled = false) =>
    `rounded-md px-2.5 py-1 text-xs transition-colors ${panel === id ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"} ${disabled ? "cursor-not-allowed opacity-50" : ""}`;
  const shown: Panel = (panel === "cad" || panel === "print") && !makerAllowed ? "create" : panel;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="Studio" className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-border/60 bg-surface px-4">
        <button role="tab" aria-selected={shown === "create"} onClick={() => setPanel("create")} className={tabClass("create")}>Create</button>
        <button role="tab" aria-selected={shown === "open-design"} onClick={() => setPanel("open-design")} className={tabClass("open-design")}>Open Design</button>
        {makerAllowed && <>
          <button role="tab" aria-selected={shown === "cad"} onClick={() => setPanel("cad")} className={tabClass("cad")}>3D &amp; CAD</button>
          <button role="tab" aria-selected={shown === "print"} onClick={() => setPanel("print")} className={tabClass("print")}>Print</button>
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
