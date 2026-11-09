/** Defer serialization as well as writes; keep the latest immutable snapshot. */
export function deferredJSONStorage(storage: Storage, delayMs = 500) {
  const pending = new Map<string, unknown>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    for (const [key, value] of pending) {
      try {
        storage.setItem(key, JSON.stringify(value));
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
      storage.removeItem(key);
    },
    flush,
  };
}
