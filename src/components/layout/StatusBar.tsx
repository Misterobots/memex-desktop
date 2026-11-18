import { useStore } from "../../lib/store";
import { SettingsMenu } from "./SettingsMenu";
import { toggleSidebarForLayout } from "../../lib/sidebar";
import { isDesktop } from "../../lib/desktop";
import { fmtTokens } from "../../lib/tokens";
import { effectiveRuntimeStatus } from "../../lib/runtime-health";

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

export function StatusBar() {
  const connections = useStore((s) => s.connections);
  const sidebarOpen = useStore((s) => s.sidebarOpen);

  // The harness is the desktop application's connection. Memory and a direct
  // Ollama endpoint are useful local capabilities, but they are optional: the
  // harness may route inference itself. Do not turn their absence into a
  // misleading global "Degraded" state.
  const streamingSessions = useStore((s) => s.streamingSessions);
  const runtimeStatus = effectiveRuntimeStatus(connections.agentRuntime, streamingSessions);
  const runtimeConnected = runtimeStatus === "connected";
  const localServicesLimited = runtimeConnected && (
    connections.mempalace !== "connected" || connections.ollama !== "connected"
  );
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
          title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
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
        <SettingsMenu />
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-surface transition-colors cursor-default"
          title={`runtime: ${connections.agentRuntime} · memory: ${connections.mempalace} · ollama: ${connections.ollama}`}
        >
          <span className={`w-2 h-2 rounded-full ${runtimeConnected ? DOT.connected : runtimeStatus === "checking" ? DOT.checking : DOT.disconnected}`} />
          <span className="text-muted text-xs">
            {runtimeConnected ? (localServicesLimited ? "Connected · limited" : "Connected") : "Runtime unavailable"}
          </span>
        </div>
        <SessionUsage />
        <button
          onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true, shiftKey: true, bubbles: true }))}
          title="Export session (Ctrl+Shift+E)"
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
