import { afterEach, expect, it, vi } from "vitest";
import { deferredJSONStorage } from "./deferred-storage";

afterEach(() => vi.useRealTimers());

it("serializes only the latest snapshot in a burst and exposes pending state", () => {
  vi.useFakeTimers();
  const values = new Map<string, string>();
  const backend = { getItem: (key: string) => values.get(key) ?? null, setItem: vi.fn((key: string, value: string) => values.set(key, value)), removeItem: (key: string) => values.delete(key) } as unknown as Storage;
  const storage = deferredJSONStorage(backend);
  const serialized = vi.fn(() => ({ state: "latest" }));
  for (let i = 0; i < 1000; i++) storage.setItem("state", { toJSON: serialized });
  expect(serialized).not.toHaveBeenCalled();
  expect(storage.getItem("state")).not.toBeNull();
  vi.advanceTimersByTime(500);
  expect(serialized).toHaveBeenCalledTimes(1);
  expect(backend.setItem).toHaveBeenCalledTimes(1);
  expect(storage.getItem("state")).toEqual({ state: "latest" });
});

it("does not resurrect a removed pending snapshot and preserves other keys", () => {
  vi.useFakeTimers();
  const values = new Map<string, string>();
  const backend = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } as unknown as Storage;
  const storage = deferredJSONStorage(backend);
  storage.setItem("a", { state: 1 });
  storage.setItem("b", { state: 2 });
  storage.removeItem("a");
  storage.flush();
  expect(storage.getItem("a")).toBeNull();
  expect(storage.getItem("b")).toEqual({ state: 2 });
});
