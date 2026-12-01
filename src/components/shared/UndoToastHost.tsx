import { dismissUndoToast, undoToast, useUndoToasts } from "../../lib/undo-toast";

/** Renders the shared undo toasts. Mounted once in the app shell. */
export function UndoToastHost() {
  const toasts = useUndoToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] flex flex-col gap-2 items-center pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          aria-live="polite"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text shadow-2xl"
        >
          <span className="max-w-[28rem] truncate">{t.message}</span>
          <button
            type="button"
            onClick={() => undoToast(t.id)}
            className="rounded px-2 py-0.5 text-xs font-medium text-accent hover:bg-canvas focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {t.undoLabel}
          </button>
          <button
            type="button"
            onClick={() => dismissUndoToast(t.id)}
            aria-label="Dismiss"
            className="rounded px-1 text-muted hover:text-text focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
