import { afterEach, expect, it, vi } from "vitest";
import { cachedSnapshotSerializer, deferredJSONStorage } from "./deferred-storage";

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

it("skips the storage write when the snapshot has not changed", () => {
  vi.useFakeTimers();
  const backend = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } as unknown as Storage;
  const storage = deferredJSONStorage(backend);
  const sessions = [{ id: "a", messages: [] }];
  storage.setItem("state", { state: { sessions, tab: "chat" }, version: 1 });
  vi.advanceTimersByTime(500);
  storage.setItem("state", { state: { sessions, tab: "chat" }, version: 1 });
  vi.advanceTimersByTime(500);
  expect(backend.setItem).toHaveBeenCalledTimes(1);
  storage.setItem("state", { state: { sessions, tab: "code" }, version: 1 });
  vi.advanceTimersByTime(500);
  expect(backend.setItem).toHaveBeenCalledTimes(2);
});

it("serializes an unchanged session once and keeps the output exact", async () => {
  const { cachedSnapshotSerializer } = await import("./deferred-storage");
  const serialize = cachedSnapshotSerializer();
  const toJSON = vi.fn(() => ({ id: "kept", text: "costs $& and $1" }));
  const kept = { toJSON };
  const snapshot = (other: object) => ({ state: { sessions: [kept, other], mode: "x" }, version: 3 });
  const first = serialize(snapshot({ id: "b", n: 1 }));
  const second = serialize(snapshot({ id: "b", n: 2 }));
  expect(toJSON).toHaveBeenCalledTimes(1);
  expect(JSON.parse(first)).toEqual(JSON.parse(JSON.stringify(snapshot({ id: "b", n: 1 }))));
  expect(JSON.parse(second).state.sessions[0].text).toBe("costs $& and $1");
  expect(JSON.parse(second).state.sessions[1].n).toBe(2);
});

it("re-serializes only the changed message when a streaming session changes object", () => {
  let settledCalls = 0;
  const settled = { id: "m1", role: "assistant", content: "long", toJSON() { settledCalls += 1; return { id: "m1", role: "assistant", content: "long" }; } };
  const serialize = cachedSnapshotSerializer();
  const first = { id: "s", messages: [settled, { id: "m2", content: "a" }] };
  const second = { ...first, messages: [settled, { id: "m2", content: "ab" }] };
  serialize({ state: { sessions: [first] }, version: 1 });
  const out = serialize({ state: { sessions: [second] }, version: 1 });
  expect(settledCalls).toBe(1);
  expect(JSON.parse(out).state.sessions[0].messages[1].content).toBe("ab");
  expect(JSON.parse(out).state.sessions[0].messages[0]).toEqual({ id: "m1", role: "assistant", content: "long" });
});
