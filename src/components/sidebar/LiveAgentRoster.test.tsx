import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveAgentRoster, liveAgentsFromEvents } from "./LiveAgentRoster";
import type { MessageEvent } from "../../types/memex";

describe("LiveAgentRoster", () => {
  const events: MessageEvent[] = [
    { type: "status", content: "Coordinator updated the worker plan.", data: { type: "swarm_task_list", workers: [
      { worker_id: "coord", pioneer_name: "Ada", role: "coordinator", task: "Split the work", status: "running" },
      { worker_id: "build", pioneer_name: "Lin", role: "builder", task: "Implement the feature", status: "queued" },
    ] } },
    { type: "agent_event", content: "Builder completed", data: { type: "agent_event", worker_id: "build", pioneer_name: "Lin", status: "completed" } },
  ];

  it("retains workers from the coordinator plan and applies later status updates", () => {
    expect(liveAgentsFromEvents(events)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "coord", name: "Ada", state: "working" }),
      expect.objectContaining({ id: "build", name: "Lin", state: "complete" }),
    ]));
  });

  it("renders a compact live roster in the Code sidebar", () => {
    const markup = renderToStaticMarkup(<LiveAgentRoster events={events} active />);
    expect(markup).toContain("Pioneers");
    expect(markup).toContain("Ada");
    expect(markup).toContain("Lin");
    expect(markup).toContain("Live");
    expect(markup).toContain("Builder completed");
  });

  it("flags a worker whose work-item record failed without marking the worker failed", () => {
    const tracked: MessageEvent[] = [...events, { type: "status", content: "Work tracking failed for \"Implement the feature\"",
      data: { type: "work_item_error", event_type: "error", worker_id: "build", content: "Work tracking failed for \"Implement the feature\"" } }];
    const build = liveAgentsFromEvents(tracked).find((agent) => agent.id === "build");
    expect(build).toEqual(expect.objectContaining({ state: "complete", trackingIssue: expect.stringContaining("Implement the feature") }));
    const markup = renderToStaticMarkup(<LiveAgentRoster events={tracked} active />);
    expect(markup).toContain("untracked");
    expect(markup).toContain("Not tracked:");
  });

  it("shows a worker's objection without changing its state", () => {
    const objected: MessageEvent[] = [...events, { type: "status", content: "A worker objected",
      data: { type: "objection", event_type: "status", worker_id: "build", objection: "dropping the column loses data" } }];
    const build = liveAgentsFromEvents(objected).find((agent) => agent.id === "build");
    expect(build).toEqual(expect.objectContaining({ state: "complete", objection: "dropping the column loses data" }));
    expect(renderToStaticMarkup(<LiveAgentRoster events={objected} active />)).toContain("Objected: dropping the column loses data");
  });
});
