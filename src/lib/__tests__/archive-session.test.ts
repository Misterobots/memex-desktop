import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// conv-sync calls apiFetch; capture it before either module is imported.
const calls: Array<{ url: string; method?: string }> = [];
// When set, a PUT stays on the wire until this settles.
let holdPuts: Promise<void> | null = null;
vi.mock("../api-fetch", () => ({
  apiFetch: vi.fn(async (url: string, init?: { method?: string }) => {
    calls.push({ url: String(url), method: init?.method });
    if (init?.method === "PUT" && holdPuts) await holdPuts;
    return { ok: true, status: 200, json: async () => ({}) } as never;
  }),
}));

import { archiveRemoteSession, pushSession } from "../conv-sync";
import { useStore } from "../store";

const seed = (id: string) => ({
  id,
  title: `thread ${id}`,
  messages: [{ role: "user", content: "hi", events: [] }],
  experience: "chat",
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(() => {
  calls.length = 0;
  vi.useFakeTimers();
  useStore.setState({ sessions: [seed("a"), seed("b")] } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("archiving a session", () => {
  it("serializes overlapping conversation snapshots", async () => {
    let releasePush: () => void = () => {};
    holdPuts = new Promise<void>((resolve) => { releasePush = resolve; });
    try {
      pushSession(seed("ordered") as never);
      vi.advanceTimersByTime(1200);
      pushSession({ ...seed("ordered"), title: "Completed reply", updatedAt: 2 } as never);
      vi.advanceTimersByTime(1200);
      expect(calls.filter((call) => call.method === "PUT" && call.url.endsWith("/ordered"))).toHaveLength(1);
      holdPuts = null;
      releasePush();
      await vi.waitFor(() => expect(calls.filter((call) => call.method === "PUT" && call.url.endsWith("/ordered"))).toHaveLength(2));
    } finally { holdPuts = null; releasePush(); }
  });
  it("tells the backend, from the store action itself", async () => {
    // The bug: the sidebar's Archive buttons called deleteSession only, so the
    // backend row survived and the startup pull re-added the session.
    useStore.getState().deleteSession("a");
    await vi.waitFor(() => {
      expect(calls.some((c) => c.method === "DELETE" && c.url.includes("/v1/conversations/a"))).toBe(true);
    });
    expect(useStore.getState().sessions.map((s) => s.id)).toEqual(["b"]);
  });

  it("archives every session it removes, not just the ones whose caller remembered", () => {
    useStore.getState().deleteSession("a");
    useStore.getState().deleteSession("b");
    const deleted = calls.filter((c) => c.method === "DELETE").map((c) => c.url.slice(-1));
    expect(deleted).toEqual(["a", "b"]);
  });

  it("does not let a queued push resurrect the row", async () => {
    // pushSession is debounced 1200 ms. Archiving inside that window used to leave a
    // PUT scheduled after the DELETE, which upserts the conversation straight back.
    pushSession(seed("a") as never);
    archiveRemoteSession("a");
    await Promise.resolve();
    vi.advanceTimersByTime(5000);
    await Promise.resolve();

    const methods = calls.filter((c) => c.url.includes("/v1/conversations/a")).map((c) => c.method);
    expect(methods).toEqual(["DELETE"]);
  });

  it("waits out a push already on the wire before deleting", async () => {
    let releasePush: () => void = () => {};
    holdPuts = new Promise<void>((resolve) => { releasePush = resolve; });
    try {
      calls.length = 0;
      pushSession(seed("a") as never);
      vi.advanceTimersByTime(1200);           // starts the PUT; it is now in flight
      const archiving = archiveRemoteSession("a");
      await Promise.resolve();
      await Promise.resolve();

      const methodsFor = () => calls.filter((c) => c.url.includes("/v1/conversations/a")).map((c) => c.method);
      expect(methodsFor()).not.toContain("DELETE");   // still waiting on the PUT
      releasePush();
      await archiving;

      const seen = methodsFor();
      expect(seen).toContain("PUT");
      expect(seen[seen.length - 1]).toBe("DELETE");
    } finally {
      holdPuts = null;
    }
  });
});
