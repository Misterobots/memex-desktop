/** Profile-local recovery copies. Source files change only on explicit Save. */
export interface EditorBuffer {
  content: string;
  original: string;
}

const prefix = "memex.editor-recovery.v1:";
const buffers = new Map<string, EditorBuffer>();
const errors = new Map<string, string>();
const listeners = new Set<() => void>();

// Preserve case for case-sensitive directories. Symlinks require native resolution.
const identity = (path: string) => path.replace(/\\/g, "/");
const key = (path: string) => prefix + encodeURIComponent(identity(path));

function report(path: string, error = "") {
  const id = identity(path);
  if ((errors.get(id) ?? "") === error) return;
  if (error) errors.set(id, error); else errors.delete(id);
  listeners.forEach(listener => listener());
}

export function subscribeEditorRecovery(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getEditorRecoveryError(path: string): string {
  return errors.get(identity(path)) ?? "";
}

export function getEditorBuffer(path: string): EditorBuffer | undefined {
  const cached = buffers.get(identity(path));
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(key(path));
    if (!raw) return undefined;
    const record = JSON.parse(raw);
    if (record?.version !== 1 || typeof record.content !== "string" || typeof record.original !== "string") {
      throw new Error("Invalid recovery record");
    }
    const buffer = { content: record.content, original: record.original };
    buffers.set(identity(path), buffer);
    report(path);
    return buffer;
  } catch {
    report(path, "Could not read this file's recovery copy. Any previous unsaved edits may still be in local storage.");
    return undefined;
  }
}

export function setEditorBuffer(path: string, buffer: EditorBuffer): void {
  if (buffer.content === buffer.original) {
    // Loading an unchanged disk file must not erase an unreadable recovery
    // record. Only a known buffer's save/reload, or explicit discard, clears it.
    if (buffers.has(identity(path))) clearEditorBuffer(path);
    return;
  }
  buffers.set(identity(path), buffer);
  try {
    localStorage.setItem(key(path), JSON.stringify({ version: 1, ...buffer }));
    report(path);
  } catch {
    report(path, "Latest edits could not be stored for recovery. Keep this window open and save the file before restarting.");
  }
}

/** A failed removal must not be presented as a successful discard. */
export function clearEditorBuffer(path: string): boolean {
  try {
    localStorage.removeItem(key(path));
    buffers.delete(identity(path));
    report(path);
    return true;
  } catch {
    report(path, "Could not clear this file's recovery copy. Keep the editor open and retry.");
    return false;
  }
}

/** Test-only memory reset; durable records intentionally survive. */
export function clearEditorBuffers(): void {
  buffers.clear();
  errors.clear();
}
