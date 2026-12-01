/**
 * Shared undo toast. Used only where an action can be truly reversed (archived
 * conversation, unloaded models). Irreversible deletions (stored API keys) keep a
 * confirm dialog instead; an undo that cannot restore the secret would be a lie.
 *
 * `commit` runs when the window passes without an undo (or when the toast is
 * dismissed / replaced), so a caller can defer the irreversible half of an action.
 */
import { useSyncExternalStore } from "react";

export const UNDO_WINDOW_MS = 8000;

export interface UndoToast {
  id: number;
  message: string;
  undoLabel: string;
  onUndo: () => void | Promise<void>;
  onCommit?: () => void;
  durationMs: number;
}

export interface UndoToastInput {
  message: string;
  onUndo: () => void | Promise<void>;
  onCommit?: () => void;
  undoLabel?: string;
  durationMs?: number;
}

let nextId = 1;
let toasts: UndoToast[] = [];
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const emit = () => { toasts = [...toasts]; listeners.forEach((l) => l()); };

function settle(id: number, how: "undo" | "commit"): void {
  const toast = toasts.find((t) => t.id === id);
  if (!toast) return;
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  toasts = toasts.filter((t) => t.id !== id);
  emit();
  if (how === "undo") {
    // Run synchronously so a local restore is visible immediately; only async work is awaited.
    try { void Promise.resolve(toast.onUndo()).catch(() => {}); } catch { /* an undo that throws must not break the toast host */ }
  }
  else toast.onCommit?.();
}

/** Show a toast; returns its id. Any earlier toast is committed first (one undo at a time). */
export function showUndoToast(input: UndoToastInput): number {
  for (const t of [...toasts]) settle(t.id, "commit");
  const id = nextId++;
  const durationMs = input.durationMs ?? UNDO_WINDOW_MS;
  toasts = [...toasts, { id, message: input.message, undoLabel: input.undoLabel ?? "Undo", onUndo: input.onUndo, onCommit: input.onCommit, durationMs }];
  timers.set(id, setTimeout(() => settle(id, "commit"), durationMs));
  emit();
  return id;
}

export const undoToast = (id: number) => settle(id, "undo");
export const dismissUndoToast = (id: number) => settle(id, "commit");
export function getUndoToasts(): UndoToast[] { return toasts; }
export function resetUndoToasts(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  toasts = [];
  emit();
}

export function useUndoToasts(): UndoToast[] {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    getUndoToasts,
    getUndoToasts,
  );
}
