/**
 * Saved conversations live in IndexedDB, one record per session.
 *
 * They used to be one localStorage value. Chromium caps localStorage at ~10 MB per
 * origin, and long Code sessions alone run to several MB each, so nearly every save
 * failed (caught and logged) and a reopened app showed whatever snapshot last fit:
 * usually one taken mid-stream, when the reply in progress is saved empty. IndexedDB
 * has no such cap, and a per-session record means a save writes only what changed.
 */
import type { ChatMessage, Session } from "../types/memex";

export interface SessionBackend {
  loadAll(): Promise<Array<{ id: string; json: string }>>;
  write(puts: Array<{ id: string; json: string }>, deletes: string[]): Promise<void>;
}

const DB_NAME = "memex-sessions";
const STORE = "sessions";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

export function indexedDbBackend(factory: IDBFactory = indexedDB): SessionBackend {
  let db: Promise<IDBDatabase> | null = null;
  const open = () => db ??= new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return {
    async loadAll() {
      const tx = (await open()).transaction(STORE, "readonly").objectStore(STORE);
      const [keys, values] = await Promise.all([request(tx.getAllKeys()), request(tx.getAll())]);
      return keys.map((key, i) => ({ id: String(key), json: String(values[i]) }));
    },
    async write(puts, deletes) {
      const tx = (await open()).transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const { id, json } of puts) store.put(json, id);
      for (const id of deletes) store.delete(id);
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    },
  };
}

/**
 * Writes the persisted session list to a backend, debounced: only sessions whose
 * object changed since the last write are serialized, and sessions that left the
 * list are deleted. Disabled until `enable()` so nothing is written before the saved
 * sessions have been loaded and merged.
 */
export function createSessionPersister(backend: SessionBackend, delayMs = 500) {
  const written = new Map<string, Session>();
  let enabled = false;
  let latest: Session[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!enabled || !latest) return chain;
    const sessions = latest;
    latest = null;
    const puts: Array<{ id: string; json: string }> = [];
    const keep = new Set<string>();
    for (const session of sessions) {
      keep.add(session.id);
      if (written.get(session.id) === session) continue;
      try { puts.push({ id: session.id, json: JSON.stringify(session) }); written.set(session.id, session); } catch (error) {
        console.warn("Memex could not serialize a conversation", session.id, error);
      }
    }
    const deletes = [...written.keys()].filter((id) => !keep.has(id));
    for (const id of deletes) written.delete(id);
    if (!puts.length && !deletes.length) return chain;
    chain = chain.then(() => backend.write(puts, deletes)).catch((error) => {
      // Forget what failed so the next change retries it.
      for (const { id } of puts) written.delete(id);
      console.warn("Memex could not save conversations", error);
    });
    return chain;
  };

  return {
    schedule(sessions: Session[]) {
      latest = sessions;
      if (!enabled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void flush(); }, delayMs);
    },
    flush,
    /** Mark sessions loaded from the backend as already written (so a later removal deletes them). */
    markWritten(sessions: Session[]) { for (const s of sessions) written.set(s.id, s); },
    enable() { enabled = true; return flush(); },
  };
}

function hasReply(message: ChatMessage | undefined): boolean {
  return !!message && message.role === "assistant" && !!(message.content ?? "").trim();
}

/**
 * Merge two copies of one session. The newer copy wins, but an assistant reply that
 * is empty in the winner and present in the other copy is taken from the other: an
 * empty reply is what a mid-stream save leaves behind, never real content.
 */
export function mergeSessionCopies(a: Session, b: Session): Session {
  const [winner, other] = (b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? [b, a] : [a, b];
  const otherById = new Map(other.messages.map((m) => [m.id, m] as const));
  let filled = false;
  const messages = winner.messages.map((message) => {
    if (message.role !== "assistant" || hasReply(message)) return message;
    const fuller = otherById.get(message.id);
    if (!hasReply(fuller)) return message;
    filled = true;
    return { ...fuller!, events: (fuller!.events?.length ?? 0) >= (message.events?.length ?? 0) ? fuller!.events : message.events };
  });
  return filled ? { ...winner, messages } : winner;
}

/** Merge lists of sessions by id with `mergeSessionCopies`, newest first. */
export function mergeSessionLists(current: Session[], incoming: Session[]): Session[] {
  const byId = new Map(current.map((s) => [s.id, s] as const));
  for (const session of incoming) {
    const local = byId.get(session.id);
    byId.set(session.id, local ? mergeSessionCopies(local, session) : session);
  }
  return [...byId.values()].sort((x, y) => (y.updatedAt ?? y.createdAt ?? 0) - (x.updatedAt ?? x.createdAt ?? 0));
}
