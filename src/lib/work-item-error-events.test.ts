import { describe, expect, it } from "vitest";
import { normalizeSSEDelta } from "./sse-stream";
import { taskEventsToMessageEvents } from "./tasks-api";

const payload = { type: "work_item_error", event_type: "error", worker_id: "w1", item_id: "i1", content: "Work tracking failed for \"fix the bug\"" };

describe("work_item_error (plan C2)", () => {
  it("arrives live as a status event that keeps its worker and type", () => {
    const event = normalizeSSEDelta(payload);
    expect(event).toEqual(expect.objectContaining({ type: "status", content: payload.content }));
    expect(event?.data).toEqual(expect.objectContaining({ type: "work_item_error", worker_id: "w1" }));
  });

  it("replays from the durable task log as the same status event", () => {
    const [event] = taskEventsToMessageEvents([{ seq: 1, type: "work_item_error", payload, ts: "2026-11-19T00:00:00Z" } as never]);
    expect(event.type).toBe("status");
    expect(event.content).toBe(payload.content);
  });
});
