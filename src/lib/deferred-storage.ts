/** Defer serialization as well as writes; keep the latest immutable snapshot. */
const SESSIONS_SLOT = "\u0000memex-sessions\u0000";

/**
 * Serialize a persisted snapshot, reusing each session's JSON while the session
 * object is unchanged. The snapshot holds every saved conversation (14 MB+ for
 * long Code runs); re-stringifying all of it on every store change stalled the UI
 * thread and churned garbage. Zustand keeps unchanged sessions by reference, so
 * only the session that actually changed is serialized again.
 */
export function cachedSnapshotSerializer() {
  const cache = new WeakMap<object, string>();
  // A session that is streaming changes object on every batch, but only its
  // newest message really changed. Cache JSON per message so re-serializing it
  // costs one small message, not the whole multi-megabyte conversation — paid
  // every save while ANY session streamed, which froze typing app-wide.
  const serializeSession = (session: { messages?: unknown }): string => {
    if (!Array.isArray(session.messages)) return JSON.stringify(session);
    const parts = session.messages.map((message) => {
      if (!message || typeof message !== "object") return JSON.stringify(message);
      let json = cache.get(message);
      if (json === undefined) {
        json = JSON.stringify(message);
        cache.set(message, json);
      }
      return json;
    });
    const shell = JSON.stringify({ ...session, messages: SESSIONS_SLOT });
    return shell.replace(JSON.stringify(SESSIONS_SLOT), () => `[${parts.join(",")}]`);
  };
  return (value: unknown): string => {
    const snapshot = value as { state?: { sessions?: unknown } } | null;
    const sessions = snapshot?.state?.sessions;
    if (!Array.isArray(sessions)) return JSON.stringify(value);
    const parts = sessions.map((session) => {
      if (!session || typeof session !== "object") return JSON.stringify(session);
      let json = cache.get(session);
      if (json === undefined) {
        json = serializeSession(session as { messages?: unknown });
        cache.set(session, json);
      }
      return json;
    });
    const shell = JSON.stringify({ ...snapshot, state: { ...snapshot!.state, sessions: SESSIONS_SLOT } });
    // A replacer function, so `$` sequences inside conversation text stay literal.
    return shell.replace(JSON.stringify(SESSIONS_SLOT), () => `[${parts.join(",")}]`);
  };
}

export function deferredJSONStorage(storage: Storage, delayMs = 500) {
  const pending = new Map<string, unknown>();
  const lastWritten = new Map<string, string>();
  const serialize = cachedSnapshotSerializer();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    for (const [key, value] of pending) {
      try {
        const json = serialize(value);
        // localStorage.setItem of a multi-megabyte string is synchronous; skip it
        // when nothing persisted changed (e.g. while the active reply streams,
        // whose in-progress text is deliberately left out of the snapshot).
        if (lastWritten.get(key) !== json) {
          storage.setItem(key, json);
          lastWritten.set(key, json);
        }
        pending.delete(key);
      } catch (error) {
        console.warn("Memex could not persist a conversation snapshot", error);
      }
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
  }
  return {
    getItem(key: string) {
      if (pending.has(key)) return pending.get(key) as ReturnType<typeof JSON.parse>;
      const value = storage.getItem(key);
      return value === null ? null : JSON.parse(value);
    },
    setItem(key: string, value: unknown) {
      pending.set(key, value);
      if (!timer) timer = setTimeout(flush, delayMs);
    },
    removeItem(key: string) {
      pending.delete(key);
      lastWritten.delete(key);
      storage.removeItem(key);
    },
    flush,
  };
}
