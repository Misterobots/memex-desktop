import { useShallow } from "zustand/react/shallow";
import { useEffect, useState } from "react";
import { desktop, type PioneersSnapshot } from "../../lib/desktop";
import { useStore } from "../../lib/store";
import { applyAppearanceToDocument, DEFAULT_APPEARANCE } from "../../lib/workspace-themes";
import { PioneersView } from "./PioneersView";

export const POPOUT_HASH = "#pioneers-popout";

export function isPioneersPopout(): boolean {
  return typeof window !== "undefined" && window.location.hash === POPOUT_HASH;
}

/**
 * Standalone view rendered in the separate native window. It mirrors the run the
 * main window pushes and never starts, stops or mutates that run.
 */
export function PioneersPopout() {
  const [snapshot, setSnapshot] = useState<PioneersSnapshot | null>(null);
  const { uiScale, appearance } = useStore(useShallow((s) => ({ uiScale: s.uiScale, appearance: s.appearance })));

  useEffect(() => {
    applyAppearanceToDocument(appearance ?? DEFAULT_APPEARANCE, uiScale, document.documentElement);
  }, [uiScale, appearance]);

  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    let cancelled = false;
    bridge.pioneers.getSnapshot().then((initial) => { if (!cancelled && initial) setSnapshot(initial); }).catch(() => undefined);
    const off = bridge.pioneers.onSnapshot((next) => setSnapshot(next));
    return () => { cancelled = true; off(); };
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text">
      {snapshot ? (
        <PioneersView events={snapshot.events} active={snapshot.active} workspaceKey={snapshot.workspaceKey} embedded />
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted" role="status">
          Waiting for the main window to share a run…
        </div>
      )}
    </div>
  );
}
