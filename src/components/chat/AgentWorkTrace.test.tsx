// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentWorkTrace, agentWorkFromEvents } from "./AgentWorkTrace";
import type { MessageEvent } from "../../types/memex";

afterEach(() => cleanup());

const events: MessageEvent[] = [
  { type: "status", content: "Coordinator updated the worker plan.", data: { type: "swarm_task_list", workers: [
    { worker_id: "builder", pioneer_name: "Ada", role: "builder", task: "Implement the launcher", status: "running" },
    { worker_id: "critic", pioneer_name: "Lin", role: "critic", task: "Review the result", status: "queued" },
  ] } },
  { type: "agent_event", content: "Ada is reviewing the launcher configuration.", pioneer_name: "Ada", data: { type: "agent_event", worker_id: "builder", status: "running" } },
];

describe("AgentWorkTrace", () => {
  it("retains coordinator assignments and attaches worker work updates", () => {
    const work = agentWorkFromEvents(events);
    expect(work).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "builder", name: "Ada", task: "Implement the launcher", state: "working", events: [events[1]] }),
      expect.objectContaining({ id: "critic", name: "Lin", task: "Review the result", state: "waiting", events: [] }),
    ]));
  });

  it("renders expandable worker work in the conversation", () => {
    const markup = renderToStaticMarkup(<AgentWorkTrace events={events} active />);
    expect(markup).toContain("Agents");
    expect(markup).toContain("Ada is reviewing the launcher configuration.");
    expect(markup).toContain("Review the result");
  });

  it("marks coordinator workers terminal when typed lifecycle events arrive", () => {
    const lifecycle: MessageEvent[] = [
      { type: "agent_event", content: "Coordinator is decomposing.", agent_name: "Coordinator", data: { type: "agent_event", event_type: "status" } },
      { type: "agent_event", content: "Runtime context ready.", agent_name: "System", data: { type: "agent_event", event_type: "log" } },
      { type: "thought", content: "Planning the perspectives.", agent_name: "Coordinator", data: { type: "thought" } },
      { type: "log", content: '""', data: { type: "swarm_worker_created", worker_id: "lens-1", role: "researcher", pioneer_name: "Shannon" } },
      { type: "log", content: '""', data: { type: "swarm_worker_completed", worker_id: "lens-1", role: "researcher", pioneer_name: "Shannon", state: "completed" } },
      { type: "tool_call_result", content: "Late tool trace.", data: { type: "tool_result", worker_id: "lens-1", event_type: "tool" } },
      { type: "log", content: '""', data: { type: "swarm_worker_created", worker_id: "lens-2", role: "researcher", pioneer_name: "Minsky" } },
      { type: "log", content: '""', data: { type: "swarm_worker_failed", worker_id: "lens-2", role: "researcher", pioneer_name: "Minsky", state: "failed", error: "model unavailable" } },
    ];

    const workers = agentWorkFromEvents(lifecycle);
    expect(workers.map((worker) => worker.id)).toEqual(["lens-1", "lens-2"]);
    expect(workers).toMatchObject([
      { id: "lens-1", name: "Shannon", state: "complete" },
      { id: "lens-2", name: "Minsky", state: "failed" },
    ]);
    const markup = renderToStaticMarkup(<AgentWorkTrace events={lifecycle} active />);
    expect(markup).toContain("2 recorded");
    expect(markup).not.toContain("2 working");
  });

  it("keeps sub-agent work nested under its reported parent", () => {
    const nested: MessageEvent[] = [
      { type: "status", content: "Plan assigned.", data: { type: "swarm_task_list", workers: [
        { worker_id: "builder", pioneer_name: "Ada", role: "builder", task: "Build", status: "running" },
        { worker_id: "tests", pioneer_name: "Tess", role: "tester", task: "Verify", parent_worker_id: "builder", status: "running" },
      ] } },
      { type: "agent_event", content: "Tess is checking the build.", data: { type: "agent_event", worker_id: "tests", parent_worker_id: "builder", status: "running" } },
    ];
    const work = agentWorkFromEvents(nested);
    expect(work.find((agent) => agent.id === "tests")?.parentId).toBe("builder");
    const markup = renderToStaticMarkup(<AgentWorkTrace events={nested} active />);
    expect(markup.indexOf("Ada")).toBeLessThan(markup.indexOf("Tess"));
    expect(markup).toContain("Tess is checking the build.");
  });

  it("does not invent a sentence for an event that carried no text", () => {
    // "Worker status updated." was a frontend fallback over an empty payload. In the
    // 2026-10-05 recording it filled every Pioneer row, which made the trace look
    // informative at exactly the moment the runtime had sent nothing to show.
    const silent: MessageEvent[] = [
      { type: "status", content: "Plan assigned.", data: { type: "swarm_task_list", workers: [
        { worker_id: "w-9", pioneer_name: "Codd", role: "analyst", task: "Document the goals", status: "running" },
      ] } },
      { type: "agent_event", content: "", data: { type: "agent_event", worker_id: "w-9", status: "running" } },
    ];
    const markup = renderToStaticMarkup(<AgentWorkTrace events={silent} active />);
    expect(markup).not.toContain("Worker status updated");
    expect(markup).toContain("Awaiting its first work update.");
  });

  it("preserves published worker thinking separately from progress", () => {
    const privateTrace: MessageEvent[] = [
      { type: "status", content: "Plan assigned.", data: { type: "swarm_task_list", workers: [
        { worker_id: "w-10", pioneer_name: "Ada", role: "builder", task: "Review the plan", status: "running" },
      ] } },
      { type: "thought", content: "I should privately consider hidden chain of thought.", data: { type: "thought", worker_id: "w-10" } },
      { type: "agent_event", content: "hidden provider thinking delta", data: { event_type: "thinking", worker_id: "w-10" } },
      { type: "thought", content: "Checking the plan against the brief.", data: { type: "thought", worker_id: "w-10", safe_summary: true } },
      { type: "tool_call_start", content: "run_command started.", data: { type: "tool_start", worker_id: "w-10", tool_name: "run_command", tool_input: { command: "npm test" } } },
    ];
    const markup = renderToStaticMarkup(<AgentWorkTrace events={privateTrace} active />);
    expect(markup).toContain("Checking the plan against the brief.");
    expect(markup).toContain("privately consider hidden chain of thought");
    expect(markup).toContain("hidden provider thinking delta");
    expect(markup).toContain("border border-border/60");
    expect(markup).toContain("npm test");
  });

  it("renders full worker tool arguments and result inside collapsible tool records", () => {
    const toolEvents: MessageEvent[] = [
      { type: "tool_call_start", content: "", data: { type: "tool_start", worker_id: "w-11", tool_name: "run_command", tool_call_id: "call-1", tool_input: { command: "npm test", cwd: "/workspace/app" } } },
      { type: "tool_call_result", content: "12 tests passed", data: { type: "tool_result", worker_id: "w-11", tool_name: "run_command", tool_call_id: "call-1", tool_output: "12 tests passed" } },
    ];
    const markup = renderToStaticMarkup(<AgentWorkTrace events={toolEvents} active />);
    expect(markup).toContain("12 tests passed");
    expect(markup).toContain("/workspace/app");
    expect(markup).toContain("Copy full tool input");
    expect(markup).toContain("Copy full tool output");
  });

  it("shows in-flight tool progress and approval requests in the worker trace", () => {
    const toolEvents: MessageEvent[] = [
      { type: "status", content: "Solver started", data: { type: "tool_progress", worker_id: "w-12", tool_name: "marsrl_loop", tool_call_id: "call-2", tool_input: { iterations: 4 }, tool_progress: 25, status_msg: "Solver started" } },
      { type: "status", content: "Approval required", data: { type: "tool_approval_needed", worker_id: "w-12", tool_name: "write_file", tool_call_id: "call-3", tool_input: { path: "src/app.ts" } } },
    ];
    const markup = renderToStaticMarkup(<AgentWorkTrace events={toolEvents} active />);
    expect(markup).toContain("Progress: marsrl_loop");
    expect(markup).toContain("25% · Solver started");
    expect(markup).toContain("Approval needed: write_file");
    expect(markup).toContain("src/app.ts");
  });

  it("lets the user reveal earlier worker updates instead of truncating the stream", () => {
    const stream: MessageEvent[] = [
      { type: "status", content: "Plan assigned", data: { type: "swarm_task_list", workers: [{ worker_id: "w-history", pioneer_name: "Ada", role: "builder", state: "running" }] } },
      ...Array.from({ length: 14 }, (_, index): MessageEvent => ({
        type: "agent_event", content: `Progress update ${index + 1}`,
        data: { type: "agent_event", worker_id: "w-history", status: "running", event_type: "progress" },
      })),
    ];
    render(<AgentWorkTrace events={stream} active />);
    expect(screen.queryByText("Progress update 1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 earlier updates" }));
    expect(screen.getByText("Progress update 1")).toBeTruthy();
    expect(screen.getByText("Progress update 14")).toBeTruthy();
  });
});
