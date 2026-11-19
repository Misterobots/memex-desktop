import { useEffect, useState } from "react";

/**
 * Shown while the app works out whether setup is done and loads runtime addresses,
 * so a slow or hung bridge never presents an empty window. After `timeoutMs` it
 * says so and offers Retry (reload) and, when given, Continue anyway.
 */
export function SplashScreen({ timeoutMs = 8000, onContinue }: { timeoutMs?: number; onContinue?: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), timeoutMs);
    return () => clearTimeout(id);
  }, [timeoutMs]);

  return (
    <div role="status" aria-live="polite" aria-label="Starting Memex" data-testid="splash"
      className="drag-region fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-canvas">
      <div className="text-5xl text-accent" aria-hidden="true">◈</div>
      <div className="text-lg font-medium text-text">Memex</div>
      {!slow ? (
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent/30 border-t-accent" aria-hidden="true" />
          Starting up…
        </div>
      ) : (
        <div className="no-drag flex flex-col items-center gap-3 text-center">
          <p className="max-w-xs text-xs text-muted">This is taking longer than expected. The background service may be slow to respond.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent/80">Retry</button>
            {onContinue && <button type="button" onClick={onContinue} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted hover:text-text">Continue anyway</button>}
          </div>
        </div>
      )}
    </div>
  );
}
