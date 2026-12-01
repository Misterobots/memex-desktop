import { describe, expect, it, vi } from "vitest";
import { createSessionPersister, mergeSessionCopies, type SessionBackend } from "./session-db";
import type { Session } from "../types/memex";

const session = (id: string, updatedAt: number, reply: string): Session => ({
  id, title: id, createdAt: 1, updatedAt, experience: "code",
  messages: [
    { id: `${id}-u`, role: "user", content: "do it", events: [] },
    { id: `${id}-a`, role: "assistant", content: reply, events: [] },
  ],
} as unknown as Session);

describe("saved conversations", () => {
  it("fills a reply left empty by a mid-stream save from the other copy", () => {
    const staleLocal = session("s", 200, "");
    const backup = session("s", 100, "The full answer");
    const merged = mergeSessionCopies(staleLocal, backup);
    expect(merged.messages[1].content).toBe("The full answer");
    expect(merged.updatedAt).toBe(200);
  });

  it("keeps the newer copy's real reply", () => {
    expect(mergeSessionCopies(session("s", 200, "new"), session("s", 100, "old")).messages[1].content).toBe("new");
  });

  it("writes only changed sessions, deletes removed ones, and nothing before enable", async () => {
    vi.useFakeTimers();
    const writes: Array<{ puts: string[]; deletes: string[] }> = [];
    const backend: SessionBackend = { loadAll: async () => [], write: async (puts, deletes) => { writes.push({ puts: puts.map((p) => p.id), deletes }); } };
    const persister = createSessionPersister(backend, 10);
    const a = session("a", 1, "x"), b = session("b", 1, "y");
    persister.schedule([a, b]);
    await vi.advanceTimersByTimeAsync(20);
    expect(writes).toEqual([]);
    await persister.enable();
    expect(writes).toEqual([{ puts: ["a", "b"], deletes: [] }]);
    const b2 = { ...b, updatedAt: 2 };
    persister.schedule([b2]);
    await vi.advanceTimersByTimeAsync(20);
    expect(writes[1]).toEqual({ puts: ["b"], deletes: ["a"] });
    vi.useRealTimers();
  });
});
