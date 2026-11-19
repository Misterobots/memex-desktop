import { expect, it } from "vitest";
import { SYNC_EVENTS_PER_MESSAGE, syncPayload } from "./conv-sync";
import type { Session } from "../types/memex";

it("caps events per message in the pushed copy and leaves short messages untouched", () => {
  const short = { id: "u", role: "user", content: "go", events: [], timestamp: 1 };
  const session = {
    id: "s", title: "t", experience: "code", createdAt: 1, updatedAt: 5,
    messages: [short, { id: "a", role: "assistant", content: "done", timestamp: 2,
      events: Array.from({ length: 4000 }, (_, i) => ({ type: "log", content: `e${i}` })) }],
  } as unknown as Session;

  const payload = syncPayload(session);

  expect(payload.messages[0]).toBe(short);
  expect(payload.messages[1].events).toHaveLength(SYNC_EVENTS_PER_MESSAGE);
  expect(payload.messages[1].events.at(-1)?.content).toBe("e3999");
  expect(payload.messages[1].content).toBe("done");
  expect(payload.updatedAt).toBe(5);
  expect(session.messages[1].events).toHaveLength(4000);
});
