import { expect, it } from "vitest";
import { persistedSessions } from "./store";
import type { Session } from "../types/memex";

const longTurn = (id: string): Session => ({
  id,
  title: "Long Code run",
  experience: "code",
  createdAt: 1,
  messages: [
    { id: "u", role: "user", content: "build it", events: [], timestamp: 1 },
    { id: "a", role: "assistant", content: "done", timestamp: 2,
      events: Array.from({ length: 4000 }, (_, i) => ({ type: "log", content: `e${i}` })) },
  ],
} as unknown as Session);

it("reuses the trimmed copy of an unchanged settled session", () => {
  const session = longTurn("s1");
  const first = persistedSessions([session], {});
  const second = persistedSessions([session], {});
  // Same object back, so the snapshot serializer's cache hits instead of
  // re-stringifying the whole conversation on every save.
  expect(second[0]).toBe(first[0]);
  expect(first[0].messages[1].events).toHaveLength(400);
  expect(first[0].messages[1].events.at(-1)?.content).toBe("e3999");
});

it("re-trims once the session changes and blanks the reply that is still streaming", () => {
  const session = longTurn("s2");
  const before = persistedSessions([session], {})[0];
  const changed = { ...session, title: "Renamed" };
  expect(persistedSessions([changed], {})[0]).not.toBe(before);
  const streaming = persistedSessions([changed], { s2: true })[0];
  expect(streaming.messages[1]).toMatchObject({ content: "", events: [] });
});
