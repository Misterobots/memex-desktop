import { describe, expect, it } from "vitest";
import { controlActivitiesFromEvents, eventsForLatestAssistantRun, pioneersFromEvents } from "./PioneersView";
import type { MessageEvent } from "../../types/memex";

const event = (type: string, data: Record<string, unknown>, content = "") : MessageEvent => ({
  type: "log", content, data: { type, ...data }, receivedAt: Date.now(),
});

describe("Pioneers Theatre event adapter", () => {
  it("keeps terminal System activity after a loading status", () => {
    const activities = controlActivitiesFromEvents([
      event("status", {}, "Waiting for qwen3:14b"),
      event("stream_complete", {}, "Response stream ended."),
    ], "system");
    expect(activities.at(-1)?.text).toBe("Response stream ended.");
  });
  it("does not carry a previous run's roster into the latest assistant run", () => {
    const previousRun = [event("swarm_worker_created", { worker_id: "w-old", role: "researcher", pioneer_name: "Shannon", task: "Old Collective" })];
    const messages = [
      { role: "assistant" as const, events: previousRun },
      { role: "user" as const, events: [] },
      { role: "assistant" as const, events: [] },
    ];
    expect(eventsForLatestAssistantRun(messages)).toEqual([]);
    expect(eventsForLatestAssistantRun([{ role: "assistant", events: previousRun }])).toEqual(previousRun);
  });

  it("builds a Pioneer roster from task-list and worker lifecycle events", () => {
    const workers = pioneersFromEvents([
      event("swarm_task_list", { workers: [{ worker_id: "w-1", role: "coder", pioneer_name: "Ada", task: "Implement the fix", phase: "1", state: "pending" }] }),
      event("swarm_worker_created", { worker_id: "w-1", state: "running" }, "Ada is now working"),
      event("tool_call_start", { worker_id: "w-1" }, "Reading the relevant files"),
      event("swarm_worker_completed", { worker_id: "w-1", output: "Patch ready" }, "Completed implementation"),
    ]);
    expect(workers).toHaveLength(1);
    expect(workers[0]).toMatchObject({ worker_id: "w-1", pioneer_name: "Ada", role: "coder", state: "completed", output: "Patch ready" });
    expect(workers[0].activities.map((activity) => activity.text)).toEqual([
      "Ada is now working", "Reading the relevant files", "Completed implementation",
    ]);
  });

  it("retains structured worker tool arguments and results for the Pioneer detail view", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "w-tools", role: "coder", pioneer_name: "Ada", state: "running" }, "Ada started"),
      { type: "tool_call_start", content: "", data: { type: "tool_start", worker_id: "w-tools", tool_name: "run_command", tool_input: { command: "npm test", cwd: "/workspace/app" } } },
      { type: "tool_call_result", content: "12 tests passed", data: { type: "tool_result", worker_id: "w-tools", tool_name: "run_command", tool_output: "12 tests passed" } },
    ]);
    const toolActivities = workers[0].activities.filter((activity) => activity.kind === "tool");
    expect(toolActivities).toHaveLength(2);
    expect(toolActivities[0].event?.data).toMatchObject({ tool_name: "run_command", tool_input: { command: "npm test", cwd: "/workspace/app" } });
    expect(toolActivities[1].event?.data).toMatchObject({ tool_output: "12 tests passed" });
  });

  it("marks Collective lenses complete from their terminal lifecycle events", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "lens-1", role: "researcher", pioneer_name: "Shannon", task: "Maintainability" }),
      event("swarm_worker_created", { worker_id: "lens-2", role: "researcher", pioneer_name: "Minsky", task: "Reader usability" }),
      event("swarm_worker_completed", { worker_id: "lens-1", role: "researcher", pioneer_name: "Shannon", state: "completed" }, "Shannon completed"),
      event("swarm_worker_completed", { worker_id: "lens-2", role: "researcher", pioneer_name: "Minsky", state: "completed" }, "Minsky completed"),
    ]);
    expect(workers.map(({ pioneer_name, state }) => [pioneer_name, state])).toEqual([
      ["Shannon", "completed"], ["Minsky", "completed"],
    ]);
  });

  it("binds a worker-stamped tool event to that Pioneer's activity", () => {
    // The 2026-10-05 recording: six Pioneers, every card reading "Waiting for the
    // first update…" while its worker ran, because tool events arrived with no
    // worker_id and were dropped as control-plane narration.
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "w-3", role: "architect", pioneer_name: "Babbage", task: "Define the project structure" }),
      event("tool_start", { worker_id: "w-3", pioneer_name: "Babbage", tool_name: "write_file", event_type: "tool" }, "write_file /workspace/user_projects/app/src/index.css"),
      event("agent_event", { worker_id: "w-3", pioneer_name: "Babbage", event_type: "thinking", safe_summary: true }, "The plan calls for a config directory, so I will add it."),
    ]);
    expect(workers).toHaveLength(1);
    expect(workers[0].activities.map((activity) => activity.text)).toEqual([
      "write_file /workspace/user_projects/app/src/index.css",
      "The plan calls for a config directory, so I will add it.",
    ]);
    expect(workers[0].activities.map((activity) => activity.kind)).toEqual(["tool", "thought"]);
  });

  it("does not invent a Pioneer for an unattributed tool event", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "w-4", role: "coder", pioneer_name: "Knuth", task: "Set up the codebase" }),
      event("tool_start", { tool_name: "run_command" }, "run_command npm install"),
    ]);
    expect(workers.map((worker) => worker.worker_id)).toEqual(["w-4"]);
    expect(workers[0].activities).toEqual([]);
  });

  it("keeps activity attached when later events address a Pioneer by name", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "w-2", role: "researcher", pioneer_name: "Grace", task: "Find evidence" }),
      { type: "agent_event", agent_name: "Grace", content: "Searching sources", receivedAt: Date.now() },
    ]);
    expect(workers[0].activities.at(-1)?.text).toBe("Searching sources");
  });

  it("normalizes coordinator labels such as Shannon RESEARCHER onto the worker", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "swarmresearcher", role: "researcher", pioneer_name: "Shannon", task: "Inspect the project" }),
      { type: "agent_event", agent_name: "Shannon RESEARCHER", content: "Reading the project", receivedAt: Date.now() },
    ]);
    expect(workers).toHaveLength(1);
    expect(workers[0].worker_id).toBe("swarmresearcher");
    expect(workers[0].pioneer_name).toBe("Shannon");
    expect(workers[0].activities.at(-1)?.text).toBe("Reading the project");
  });

  it("does not turn control-plane narration into duplicate Rost workers", () => {
    const workers = pioneersFromEvents([
      event("swarm_worker_created", { worker_id: "swarmresearcher", role: "researcher", pioneer_name: "Shannon", task: "Inspect the project" }),
      { type: "agent_event", agent_name: "Coordinator", content: "Spawned Shannon (researcher)" },
      { type: "agent_event", agent_name: "System", content: "[Coordinator] Running implementation" },
    ]);
    expect(workers.map((worker) => worker.pioneer_name)).toEqual(["Shannon"]);
  });

  it("keeps Coordinator and System activity inspectable without inventing Pioneer rows", () => {
    const events: MessageEvent[] = [
      { type: "agent_event", agent_name: "Coordinator", content: "Assigned Knuth to inspect the stream.", receivedAt: 1 },
      { type: "status", content: "Model queue acquired.", receivedAt: 2, data: { type: "status" } },
      { type: "agent_event", agent_name: "Ada", content: "Worker text", receivedAt: 3 },
    ];
    expect(controlActivitiesFromEvents(events, "coordinator").map((item) => item.text)).toEqual(["Assigned Knuth to inspect the stream."]);
    expect(controlActivitiesFromEvents(events, "system").map((item) => item.text)).toEqual(["Model queue acquired."]);
    expect(pioneersFromEvents(events)).toEqual([]);
  });

  it("preserves six top-level workers, a nested worker, lifecycle states, and per-worker chronology", () => {
    const events: MessageEvent[] = [
      event("swarm_task_list", { workers: [
        { worker_id: "lead", role: "architect", pioneer_name: "Ada", task: "Coordinate implementation", state: "running", phase: "1" },
        { worker_id: "research", role: "researcher", pioneer_name: "Grace", task: "Inspect requirements", state: "completed", phase: "1" },
        { worker_id: "builder", role: "coder", pioneer_name: "Linus", task: "Implement editor", state: "running", phase: "2" },
        { worker_id: "critic", role: "analyst", pioneer_name: "Edsger", task: "Review behavior", state: "failed", phase: "2" },
        { worker_id: "test", role: "verifier", pioneer_name: "Barbara", task: "Run checks", state: "pending", phase: "2" },
        { worker_id: "docs", role: "devops", pioneer_name: "Margaret", task: "Update docs", state: "cancelled", phase: "2" },
        { worker_id: "builder-child", role: "verifier", pioneer_name: "Frances", task: "Check save flow", state: "running", parent_worker_id: "builder", depth: 1, phase: "2" },
      ] }),
      event("tool_start", { worker_id: "builder-child", event_type: "tool" }, "Read save handler"),
      event("agent_event", { worker_id: "builder-child", event_type: "thinking", safe_summary: true }, "Compare the persisted baseline"),
      event("swarm_worker_completed", { worker_id: "builder-child", state: "completed", output: "Conflict check is covered" }, "Finished nested review"),
    ];

    const workers = pioneersFromEvents(events);
    const byId = new Map(workers.map((worker) => [worker.worker_id, worker]));
    expect(workers).toHaveLength(7);
    expect(new Set(workers.map((worker) => worker.worker_id)).size).toBe(7);
    expect(byId.get("builder-child")).toMatchObject({ parent_worker_id: "builder", depth: 1, state: "completed", output: "Conflict check is covered" });
    expect(byId.get("builder-child")?.activities.map(({ text, kind }) => [text, kind])).toEqual([
      ["Read save handler", "tool"],
      ["Compare the persisted baseline", "thought"],
      ["Finished nested review", "result"],
    ]);
    expect(Object.fromEntries([...byId].map(([id, worker]) => [id, worker.state]))).toMatchObject({
      lead: "running", research: "completed", builder: "running", critic: "failed", test: "pending", docs: "cancelled",
    });
  });

  it("renders placeholder in embedded mode when no workers exist", async () => {
    const React = await import("react");
    const { PioneersView, pioneerRunSummary } = await import("./PioneersView");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const markup = renderToStaticMarkup(
      React.createElement(PioneersView, { events: [], active: true, embedded: true })
    );
    expect(markup).toContain("Run active · no agent workers reported yet");
    expect(pioneerRunSummary([], true)).toBe("No agents reported yet");
    expect(pioneerRunSummary([], false)).toBe("No agents recorded");
  });

  it("summarizes running, queued, and completed agents in plain language", async () => {
    const { pioneerRunSummary } = await import("./PioneersView");
    const running = [
      event("swarm_worker_created", { worker_id: "w-1", role: "coder", pioneer_name: "Ada", state: "running" }),
      event("swarm_task_list", { workers: [{ worker_id: "w-2", role: "verifier", pioneer_name: "Grace", state: "pending" }] }),
    ];
    expect(pioneerRunSummary(running, true)).toBe("1 agent working · 1 waiting");
    const completed = [event("swarm_worker_created", { worker_id: "w-1", role: "coder", pioneer_name: "Ada", state: "completed" })];
    expect(pioneerRunSummary(completed, true)).toBe("Agents finished · coordinator still working");
  });

  it("renders embedded container without aside tag when embedded is true", async () => {
    const React = await import("react");
    const { PioneersView } = await import("./PioneersView");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const events = [
      event("swarm_worker_created", { worker_id: "w-1", role: "researcher", pioneer_name: "Shannon", task: "Inspect code" }, "Started"),
    ];
    const markup = renderToStaticMarkup(
      React.createElement(PioneersView, { events, active: true, embedded: true })
    );
    expect(markup).toContain("Pioneers");
    expect(markup).toContain("Shannon");
    expect(markup).not.toContain("<aside");
  });
});


it("preserves repeated calls and groups only adjacent thinking fragments", () => {
  const stream = [
    event("swarm_worker_created", { worker_id: "w", state: "running" }),
    event("generation_delta", { worker_id: "w", channel: "thinking", text: "First " }),
    event("generation_delta", { worker_id: "w", channel: "thinking", text: "second" }),
    event("tool_start", { worker_id: "w", tool_name: "read_file", tool_call_id: "one" }, "Read file"),
    event("tool_start", { worker_id: "w", tool_name: "read_file", tool_call_id: "two" }, "Read file"),
  ];
  const worker = pioneersFromEvents(stream)[0];
  expect(worker.activities.filter(a => a.kind === "thought")).toHaveLength(1);
  expect(worker.activities.find(a => a.kind === "thought")?.event?.data?.text).toBe("First second");
  expect(worker.activities.filter(a => a.kind === "tool")).toHaveLength(2);
});


it("does not resurrect a completed worker from a late running-status tool packet", () => {
  const workers = pioneersFromEvents([
    event("swarm_worker_created", { worker_id: "late", state: "running" }),
    event("swarm_worker_completed", { worker_id: "late", state: "completed" }),
    event("tool_result", { worker_id: "late", status: "running", tool_name: "read_file" }, "Late result"),
  ]);
  expect(workers[0].state).toBe("completed");
  expect(workers[0].activities.at(-1)?.text).toBe("Late result");
});

describe("streamed worker answer text", () => {
  it("joins a worker's progress tokens into one result entry, keeping the spaces", () => {
    const worker = { worker_id: "w-1", agent_name: "Knuth", event_type: "progress" };
    const workers = pioneersFromEvents([
      event("swarm_workers", { workers: [{ worker_id: "w-1", pioneer_name: "Knuth", role: "researcher" }] }),
      event("agent_event", worker, "wins"),
      event("agent_event", worker, " "),
      event("agent_event", worker, "are robust"),
      event("agent_event", { ...worker, event_type: "status" }, "Finished."),
    ]);
    const activities = workers.find((w) => w.worker_id === "w-1")!.activities;
    expect(activities.map((a) => [a.kind, a.text])).toEqual([["result", "wins are robust"], ["status", "Finished."]]);
  });
});

describe("workers sharing one agent label", () => {
  it("files each event under its own worker_id, not the first worker that used the label", () => {
    const created = (worker_id: string, pioneer_name: string) =>
      event("swarm_worker_created", { worker_id, pioneer_name, role: "researcher", task: `task ${pioneer_name}` });
    const tool = (worker_id: string, pioneer_name: string): MessageEvent => ({
      type: "tool_call_start", content: "Using tool: read_file", agent_name: "swarm:researcher", pioneer_name,
      data: { type: "tool_start", tool_name: "read_file", agent_name: "swarm:researcher", worker_id, pioneer_name }, receivedAt: 1,
    });
    const workers = pioneersFromEvents([
      created("w-1", "Norman"), tool("w-1", "Norman"),
      created("w-2", "Knuth"), tool("w-2", "Knuth"), tool("w-2", "Knuth"),
    ]);
    expect(workers.map((w) => [w.worker_id, w.pioneer_name, w.activities.length])).toEqual([
      ["w-1", "Norman", 1], ["w-2", "Knuth", 2],
    ]);
  });
});
