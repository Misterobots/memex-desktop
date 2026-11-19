import { Dialog } from "../shared/Dialog";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../../lib/store";
import { SettingsMenu } from "./SettingsMenu";
import { toggleSidebarForLayout, isNarrowViewport, SIDEBAR_OVERLAY_STATE_EVENT } from "../../lib/sidebar";
import { desktop, isDesktop } from "../../lib/desktop";
import { fmtTokens } from "../../lib/tokens";
import { describeHealth } from "../../lib/runtime-health";

const DOT: Record<string, string> = {
  connected:    "bg-green",
  disconnected: "bg-red",
  checking:     "bg-yellow status-dot-active",
};

/** Session token total — provider cost is shown when the runtime reports it. */
function SessionUsage() {
  const session = useStore((s) => s.activeSession());
  if (!session) return null;

  let inTok = 0, outTok = 0, costUsd = 0;
  let hasCost = false;
  for (const m of session.messages) {
    if (m.usage) {
      inTok += m.usage.promptTokens;
      outTok += m.usage.completionTokens;
      if (typeof m.usage.costUsd === "number" && Number.isFinite(m.usage.costUsd)) {
        costUsd += m.usage.costUsd;
        hasCost = true;
      }
    }
  }
  const total = inTok + outTok;
  if (total === 0) return null;

  return (
    <span
      className="hidden sm:inline-block text-xs text-faint px-2 py-1 rounded-md bg-surface border border-border/60"
      title={`${inTok.toLocaleString()} in · ${outTok.toLocaleString()} out${hasCost ? ` · estimated $${costUsd.toFixed(4)}` : " · provider cost unavailable"}`}
    >
      {fmtTokens(total)} tok{hasCost ? ` · $${costUsd.toFixed(2)}` : ""}
    </span>
  );
}

/** Visible entry point to global search and the command palette (also Ctrl/Cmd+K). */
export function SearchTrigger() {
  const setCommandPalette = useStore((s) => s.setCommandPalette);
  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);
  const hint = isMac ? "⌘K" : "Ctrl+K";
  return (
    <button
      type="button"
      onClick={() => setCommandPalette(true)}
      aria-label="Search conversations and commands"
      aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
      title={`Search conversations and commands (${hint})`}
      className="flex items-center gap-2 px-2 py-1 rounded-md border border-border/60 text-xs text-faint hover:text-text hover:bg-surface transition-colors"
    >
      <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="6" cy="6" r="4.2" /><path d="M9.2 9.2L12.5 12.5" />
      </svg>
      <span className="hidden sm:inline">Search…</span>
      <kbd className="hidden sm:inline font-mono text-[10px] text-muted">{hint}</kbd>
    </button>
  );
}

/** The status pill, as a button that opens a plain-language list of what is and isn't working. */
export function HealthPopover() {
  const connections = useStore((s) => s.connections);
  const streamingSessions = useStore((s) => s.streamingSessions);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const health = describeHealth(connections, streamingSessions);
  const dotFor = (state: string) => state === "connected" ? DOT.connected : state === "checking" ? DOT.checking : DOT.disconnected;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const recheck = async () => {
    setChecking(true);
    try { await desktop()?.health.check(); } catch { /* the pill keeps showing the last known state */ }
    setChecking(false);
  };
  const via = connections.ollamaDetail?.ollamaVia;
  const details = `runtime: ${connections.agentRuntime} · memory: ${connections.mempalace} · ollama: ${connections.ollama}${via ? ` (${via})` : ""}`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Connection status — click for details (${details})`}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-surface transition-colors"
      >
        <span className={`w-2 h-2 rounded-full ${dotFor(health.services[0].state)}`} />
        <span className="text-muted text-xs">{health.headline}</span>
      </button>
      {open && (
        <Dialog modal={false} label="Connection status" onClose={() => setOpen(false)} closeOnBackdrop={false} overlayClassName="absolute right-0 top-full mt-1 z-50" className="w-80 max-w-[90vw] rounded-xl border border-border/60 bg-canvas p-3 shadow-xl">
          <p className="text-sm text-text">{health.explanation}</p>
          <ul className="mt-2 space-y-2">
            {health.services.map((svc) => (
              <li key={svc.id} className="flex gap-2 text-xs">
                <span className={`mt-1 h-2 w-2 flex-shrink-0 rounded-full ${dotFor(svc.state)}`} />
                <div className="min-w-0">
                  <div className="font-medium text-text">{svc.label}</div>
                  <div className="text-muted">{svc.summary}</div>
                  {svc.fix && <div className="text-amber-300">{svc.fix}</div>}
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" disabled={checking} onClick={() => void recheck()} className="rounded-md border border-border/60 px-2.5 py-1 text-xs text-text hover:border-accent/60 disabled:opacity-50">
              {checking ? "Checking…" : "Check again"}
            </button>
            <button type="button" onClick={() => { setActiveTab("settings"); setOpen(false); }} className="rounded-md px-2.5 py-1 text-xs text-muted hover:text-text">
              Open settings
            </button>
          </div>
          <details className="mt-2 text-[10px] text-faint">
            <summary className="cursor-pointer">Details</summary>
            <p className="mt-1 font-mono break-all">{details}</p>
          </details>
        </Dialog>
      )}
    </div>
  );
}

/** Whether the sidebar is showing, in the current layout: the saved preference when wide, the transient overlay when narrow. */
function useSidebarVisible(): { visible: boolean; narrow: boolean } {
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const [narrow, setNarrow] = useState(isNarrowViewport);
  const [overlayOpen, setOverlayOpen] = useState(false);
  useEffect(() => {
    const onResize = () => setNarrow(isNarrowViewport());
    const onState = (e: Event) => setOverlayOpen(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("resize", onResize);
    window.addEventListener(SIDEBAR_OVERLAY_STATE_EVENT, onState);
    return () => { window.removeEventListener("resize", onResize); window.removeEventListener(SIDEBAR_OVERLAY_STATE_EVENT, onState); };
  }, []);
  return { visible: narrow ? overlayOpen : sidebarOpen, narrow };
}

export function StatusBar() {
  const { visible: sidebarVisible } = useSidebarVisible();

  // Reserve space for the native window-controls overlay (Electron, Win/Linux
  // only — Mac controls are top-left, and the web app has no native controls).
  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);
  const reserveForWindowControls = isDesktop() && !isMac;

  return (
    <div className="drag-region flex items-center justify-between h-11 px-4 bg-canvas border-b border-border/60 flex-shrink-0">
      <div className="no-drag flex items-center gap-3">
        <button
          onClick={toggleSidebarForLayout}
          className="text-faint hover:text-text transition-colors p-1 -ml-1 rounded hover:bg-surface"
          title={sidebarVisible ? "Hide sidebar" : "Show sidebar"}
          aria-label={sidebarVisible ? "Hide sidebar" : "Show sidebar"}
          aria-expanded={sidebarVisible}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" />
          </svg>
        </button>
        <div className="flex items-center gap-2">
          <span className="text-accent text-base">◈</span>
          <span className="text-text font-medium text-sm">Memex</span>
        </div>
      </div>

      <div className={`no-drag flex items-center gap-2 sm:gap-3 ${reserveForWindowControls ? "pr-[140px]" : ""}`}>
        <SearchTrigger />
        <SettingsMenu />
        <HealthPopover />
        <SessionUsage />
        <button
          onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true, shiftKey: true, bubbles: true }))}
          title="Export session (Ctrl+Shift+E)"
          aria-label="Export session"
          className="p-1.5 rounded-md text-faint hover:text-text hover:bg-surface transition-colors"
        >
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M7 1v8M4 6l3 3 3-3M1 10v1.5A1.5 1.5 0 002.5 13h9a1.5 1.5 0 001.5-1.5V10" />
          </svg>
        </button>
      </div>
    </div>
  );
}
