import { describe, expect, it } from "vitest";
import { responseTimeline } from "./MessageBubble";
import type { MessageEvent } from "../../types/memex";

describe("live transcript stays readable", () => {
  it("leaves sub-agent work, empty runtime updates and repeated narration out of the main stream", () => {
    const events = [
      { type: "status", content: "", data: { type: "narration" } },
      { type: "status", content: "Delegating to three agents.", data: { type: "narration" } },
      { type: "log", content: "Working", data: { type: "log" } },
      { type: "agent_event", content: "grep", agent_name: "Shannon", data: { type: "tool_start", tool_name: "grep", worker_id: "w1" } },
      { type: "status", content: "Delegating to three agents.", data: { type: "narration" } },
    ] as unknown as MessageEvent[];
    const entries = responseTimeline(events, false);
    expect(entries.filter((e) => e.kind === "narration")).toHaveLength(1);
    expect(entries.filter((e) => e.kind === "activity").map((e) => (e as { events: MessageEvent[] }).events.map((x) => x.content))).toEqual([]);
  });
});
