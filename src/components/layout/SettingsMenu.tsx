import { useShallow } from "zustand/react/shallow";
import { useEffect, useRef, useState } from "react";
import { desktop } from "../../lib/desktop";
import { tabAllowed, useStore } from "../../lib/store";
import { effectiveRuntimeStatus } from "../../lib/runtime-health";

/** Persistent header control: opens Settings and reports connection health. */
export function SettingsMenu() {
  const { connections, setActiveTab, codeEnabled, featureFlags } = useStore(useShallow((s) => ({ connections: s.connections, setActiveTab: s.setActiveTab, codeEnabled: s.codeEnabled, featureFlags: s.featureFlags })));
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const bridge = desktop();
  const streamingSessions = useStore((s) => s.streamingSessions);
  const connected = effectiveRuntimeStatus(connections.agentRuntime, streamingSessions) === "connected";

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onEscape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", onEscape); };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Settings is the advanced home for routing, but feedback must remain
  // visible there too.  The persistent account control owns the one shared
  // lightweight notification surface.
  useEffect(() => {
    const showNotice = (event: Event) => setNotice((event as CustomEvent<string>).detail);
    window.addEventListener("memex:notice", showNotice);
    return () => window.removeEventListener("memex:notice", showNotice);
  }, []);

  return (
    <div ref={root} className="relative">
      {notice && (
        <div role="status" className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-lg border border-accent/30 bg-surface2 px-3 py-2 text-xs text-text shadow-xl">
          {notice}
        </div>
      )}
      {open && (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-xl border border-border/70 bg-surface2 p-2 shadow-2xl">
          <div className="px-2 py-1.5 text-xs">
            <span className={connected ? "text-green" : "text-muted"}>
              {connected ? "Connected to Memex runtime" : "Memex runtime unavailable"}
            </span>
          </div>
          <div className="my-1 border-t border-border/60" />
          <button onClick={() => { setActiveTab("settings"); setOpen(false); }} className="w-full rounded-lg px-2 py-2 text-left text-sm text-muted hover:bg-surface hover:text-text">
            Open Settings
          </button>
          {tabAllowed({ codeEnabled, featureFlags }, "skills") && <button onClick={() => { setActiveTab("skills"); setOpen(false); }} className="w-full rounded-lg px-2 py-2 text-left text-sm text-muted hover:bg-surface hover:text-text">
            Skills &amp; plugins
          </button>}
          <button onClick={() => void bridge?.health.check()} className="w-full rounded-lg px-2 py-2 text-left text-sm text-accent hover:bg-accent/10">Check connection</button>
        </div>
      )}
      <button onClick={() => setOpen((value) => !value)} aria-haspopup="menu" aria-expanded={open} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-muted hover:bg-surface2 hover:text-text">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <circle cx="8" cy="8" r="2" />
          <path d="M8 1v2M8 13v2M1 8h2M13 8h2M3.05 3.05l1.41 1.41M11.54 11.54l1.41 1.41M3.05 12.95l1.41-1.41M11.54 4.46l1.41-1.41" />
        </svg>
        <span className="text-sm font-medium">Settings</span>
        <span className="text-muted">⌄</span>
      </button>
    </div>
  );
}
