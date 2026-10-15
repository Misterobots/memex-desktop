import { describe, expect, it } from "vitest";
import { taskEventsToMessageEvents, type TaskEvent } from "../tasks-api";

describe("TaskEvent contract", () => {
  it("uses the stable run event fields", () => {
    const event: TaskEvent = {
      type: "status", run_id: "coord-1", seq: 0,
      ts: "2026-08-25T00:00:00Z", payload: { content: "queued" },
    };
    expect(event).toMatchObject({ run_id: "coord-1", seq: 0, payload: { content: "queued" } });
  });

  it("replays persisted Pioneer thought and tool events without fabricating text", () => {
    const events = taskEventsToMessageEvents([
      { type: "tool_start", run_id: "coord-1", seq: 2, ts: "2026-10-08T12:00:02Z", payload: { worker_id: "w-1", pioneer_name: "Ada", tool_name: "read_file", content: "read_file src/App.tsx" } },
      { type: "agent_event", run_id: "coord-1", seq: 1, ts: "2026-10-08T12:00:01Z", payload: { worker_id: "w-1", pioneer_name: "Ada", event_type: "thinking", content: "I will inspect the composer first." } },
      { type: "tool_result", run_id: "coord-1", seq: 3, ts: "2026-10-08T12:00:03Z", payload: { worker_id: "w-1", pioneer_name: "Ada", tool_name: "read_file", content: "Found the stream handler." } },
    ]);
    expect(events.map((event) => event.type)).toEqual(["agent_event", "tool_call_start", "tool_call_result"]);
    expect(events.map((event) => event.content)).toEqual([
      "I will inspect the composer first.", "read_file src/App.tsx", "Found the stream handler.",
    ]);
    expect(events[0].data).toMatchObject({ worker_id: "w-1", event_type: "thinking" });
    expect(events[1].data).toMatchObject({ type: "tool_start", tool_name: "read_file" });
  });
});
