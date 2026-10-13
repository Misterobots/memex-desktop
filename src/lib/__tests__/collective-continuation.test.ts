import { describe, expect, it } from "vitest";
import { collectiveDebateContinuation, debateFocusFromPrompt, findPriorCollectiveRun } from "../collective-continuation";
import type { ChatMessage, Task } from "../../types/memex";

const assistant = (events: ChatMessage["events"], timestamp = 2_000): ChatMessage => ({
  id: "assistant-1", role: "assistant", content: "Perspective matrix", events,
  timestamp, mode: "swarm",
});

describe("Collective debate continuation", () => {
  it("accepts an explicit debate command, including an optional focus", () => {
    expect(debateFocusFromPrompt("Debate it out")).toBeUndefined();
    expect(debateFocusFromPrompt("Let's debate this: prioritize cost versus quality")).toBe("prioritize cost versus quality");
    expect(debateFocusFromPrompt("Could the team debate it out?")).toBeNull();
  });

  it("uses the coordinator ID recorded on the completed Collective turn", () => {
    const messages = [assistant([{ type: "status", content: "Collective ready", data: { coordination_id: "coord-12345678" } }])];
    expect(collectiveDebateContinuation("Debate it out", messages)).toEqual({ parentCoordinationId: "coord-12345678" });
  });

  it("uses only a same-session task as an older-conversation recovery path", () => {
    const messages = [assistant([])];
    const tasks: Task[] = [
      { coordination_id: "coord-other999", session_id: "other", status: "completed", phase: 4, workers_total: 4, workers_completed: 4, workers_failed: 0, approval_state: "none", started_at: 1 },
      { coordination_id: "coord-correct88", session_id: "session-1", title: "What did we learn?", status: "completed", phase: 4, workers_total: 4, workers_completed: 4, workers_failed: 0, approval_state: "none", started_at: 1 },
    ];
    const history = [{ ...messages[0], id: "user-1", role: "user" as const, content: "What did we learn?", mode: "swarm" as const }, messages[0]];
    expect(findPriorCollectiveRun(history, tasks, "session-1")).toBe("coord-correct88");
  });

  it("does not reinterpret a normal new Collective request as debate", () => {
    const messages = [assistant([{ type: "status", content: "Collective ready", data: { coordination_id: "coord-12345678" } }])];
    expect(collectiveDebateContinuation("Research competing battery chemistries", messages)).toBeNull();
  });

  it("does not reuse a debate run as the source of another debate", () => {
    const messages = [assistant([{ type: "log", content: "Debate completed", data: { coordination_id: "coord-debate1", debate: true } }])];
    expect(findPriorCollectiveRun(messages)).toBeNull();
  });
});
