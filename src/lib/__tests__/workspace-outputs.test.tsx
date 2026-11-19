// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { activityDetail, activityEvents, activityLabel, activityPresentation, hasRunningWorker, hasWorkerActivity, isPrivateThought, outputsFromEvents, safeOutputUrl } from "../workspace-outputs";
import { normalizeSSEDelta } from "../sse-stream";
import { MessageBubble, responseTimeline } from "../../components/chat/MessageBubble";
import { LiveActivity } from "../../components/chat/LiveActivity";
import type { ChatDisplayMode, ChatMessage, MessageEvent } from "../../types/memex";

vi.mock("../../components/views/ChatView", () => ({ useInspector: () => null }));

const delta = { type: "design_artifact", content: { html: "<h1>Real generated site</h1>", filename: "site.html" } };
const event = normalizeSSEDelta(delta)!;
const message: ChatMessage = { id: "answer", role: "assistant", content: "Design ready.", mode: "design", timestamp: 0, events: [event] };

describe("workspace output delivery", () => {
  it("recovers HTML from both new SSE and saved legacy log events", () => {
    expect(outputsFromEvents([event])[0].html).toBe(delta.content.html);
    const legacy: MessageEvent = { type: "log", content: JSON.stringify(delta.content), data: delta };
    expect(outputsFromEvents([legacy])[0].html).toBe(delta.content.html);
  });
  it.each<ChatDisplayMode>(["summary", "normal", "thought"])("keeps preview and source accessible in %s", (displayMode) => {
    const markup = renderToStaticMarkup(<MessageBubble message={message} displayMode={displayMode} />);
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).not.toContain("allow-same-origin");
    expect(markup).toContain("Real generated site");
    expect(markup).toContain("Download HTML");
    expect(markup).toContain(">Source<");
  });
  it("shows failure even in Brief and does not claim completion", () => {
    const failure = { ...message, content: "", events: [normalizeSSEDelta({ type: "error", content: "GPU unavailable" })!] };
    const markup = renderToStaticMarkup(<MessageBubble message={failure} displayMode="summary" />);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("GPU unavailable");
    expect(markup).not.toContain("Activity complete");
  });
  it("exposes a missing design artifact instead of silently succeeding", () => {
    const markup = renderToStaticMarkup(<MessageBubble message={{ ...message, events: [] }} />);
    expect(markup).toContain("delivered no preview");
  });
  it("renders research links, tables and code while leaving raw HTML inert", () => {
    const markup = renderToStaticMarkup(<MessageBubble message={{ ...message, mode: "research", events: [], content:
      '[Source](https://example.com)\n\n| Name | Value |\n| --- | --- |\n| Test | 1 |\n\n<script>alert(1)</script>' }} />);
    expect(markup).toContain('href="https://example.com"');
    expect(markup).toContain("<table");
    expect(markup).not.toContain("<script>");
  });
  it("normalizes known media URLs and rejects active/local URL schemes", () => {
    expect(safeOutputUrl("/api/backend/delivered_artifacts/result.png")).toBe("/delivered_artifacts/result.png");
    for (const url of ["javascript:alert(1)", "file:///secret", "//example.com", "/\\example.com"]) expect(safeOutputUrl(url)).toBeUndefined();
  });
  it("keeps progress concise without losing the Detailed history", () => {
    const events: MessageEvent[] = [
      { type: "status", content: "Design Studio: Generating HTML — 100 characters" },
      { type: "status", content: "Runtime is still waiting (10s)" },
      { type: "status", content: "Design Studio: Generating HTML — 500 characters" },
      event,
    ];
    expect(activityEvents(events, false).map((e) => e.content)).toEqual(["Design Studio: Generating HTML — 500 characters"]);
    expect(activityEvents(events, true)).toHaveLength(3);
  });
  it("interleaves thinking and tools and keeps the answer visible after its collapsed work step", () => {
    const events: MessageEvent[] = [
      { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "First idea." } },
      { type: "tool_call_start", content: "read_file started", data: { tool_name: "read_file" } },
      { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "Updated idea." } },
      { type: "response", content: "Final result." },
    ];
    expect(responseTimeline(events, true).map((entry) => entry.kind)).toEqual(["thinking", "activity", "thinking", "response"]);
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, content: "Final result.", events }} />);
    expect(html).toContain('aria-label="Work step"');
    expect(html).not.toMatch(/<details[^>]*open[^>]*aria-label="Work step"/);
    expect(html.indexOf("First idea.")).toBeLessThan(html.indexOf("read_file"));
    expect(html.indexOf("read_file")).toBeLessThan(html.indexOf("Updated idea."));
    expect(html.indexOf('aria-label="Work step"')).toBeLessThan(html.indexOf("Final result."));
    expect(html.match(/Final result\./g)).toHaveLength(1);
  });
  it("preserves narrative and activity chronology instead of appending all activity after the response", () => {
    const ordered: MessageEvent[] = [
      { type: "message", content: "I’m checking the workspace first.\n\n" },
      { type: "thought", content: "Reviewing the project requirements", data: { safe_summary: true } },
      { type: "message", content: "Now I’ll run the focused test." },
      { type: "tool_call_start", content: "run_command started", data: { type: "tool_start", tool_name: "run_command", tool_input: { command: "npm test" } } },
    ];
    expect(responseTimeline(ordered, true).map((entry) => entry.kind)).toEqual(["response", "activity", "response", "activity"]);
    expect(responseTimeline(ordered, true)[0]).toEqual(expect.objectContaining({ content: "I’m checking the workspace first.\n\n" }));
  });
  it("turns raw runtime emoji logs into compact product activity labels", () => {
    expect(activityLabel("🎨 Design Studio: Generating HTML — 500 characters")).toBe("Generating design");
    expect(activityLabel("🧠 Neural Cortex: Analyzing intent...")).toBe("Choosing approach");
    expect(activityLabel("Request sent — preparing Memex…")).toBe("Preparing request");
    expect(activityDetail("Router started this turn.", "log")).toBe("Router started");
    expect(activityDetail("RESEARCH (95% confidence) forcing RESEARCH intent", "log")).toBe("Research route selected");
    expect(activityDetail("private scratchpad text", "thought")).toBe("Considering response");
    expect(activityDetail("unclassified runtime diagnostic", "log")).toBe("Runtime update");
    expect(activityDetail(" responding.\n", "status")).toBe("Streaming response");
    const activity: MessageEvent = { type: "status", content: "💬 Hive Mind: Thinking..." };
    const markup = renderToStaticMarkup(<MessageBubble message={{ ...message, content: "", events: [activity] }} />);
    expect(markup).toContain("Thinking");
    expect(markup).not.toContain("💬");
    expect(markup).not.toContain("Hive Mind");
    expect(renderToStaticMarkup(<MessageBubble message={{ ...message, content: "", events: [{ type: "status", content: "Turn complete" }] }} />)).not.toContain("Ready");
  });
  it("preserves local model output alongside detailed activity", () => {
    const trace: MessageEvent[] = [
      { type: "log", content: "Router started this turn." },
      { type: "thought", content: "→ Research mode activated: forcing RESEARCH intent" },
      { type: "log", content: "Librarian started this turn." },
      { type: "log", content: "Response stream ended." },
    ];
    const markup = renderToStaticMarkup(<MessageBubble displayMode="thought" message={{ ...message, content: "", events: trace }} />);
    expect(markup).toContain("Router started");
    expect(markup).toContain("Research agent started");
    expect(markup).toContain("Response complete");
    expect(markup).toContain("Research mode activated");
    expect(markup).not.toContain("Runtime detail");
  });
  it("presents intent, commands, and progress as distinct user-readable channels", () => {
    expect(activityPresentation({ type: "thought", content: "Checking the project requirements", agent_name: "Coordinator" })).toMatchObject({
      tone: "intent", title: "Considering response",
    });
    expect(activityPresentation({ type: "tool_call_start", content: "run_command started.", data: { type: "tool_start", tool_name: "run_command", tool_input: { command: "npm test" } } })).toMatchObject({
      tone: "tool", title: "Running run_command", command: "npm test", input: '{\n  "command": "npm test"\n}',
    });
    expect(activityPresentation({ type: "tool_call_result", content: "SECRET=value", data: { type: "tool_result", tool_name: "read_file", tool_output: "SECRET=value" } })).toMatchObject({
      tone: "tool", title: "Ran read_file", detail: "Tool output", output: "SECRET=value", command: undefined,
    });
    expect(activityPresentation({ type: "status", content: "Solver started", data: { type: "tool_progress", tool_name: "marsrl_loop", tool_progress: 25, status_msg: "Solver started" } })).toMatchObject({
      tone: "tool", title: "Progress: marsrl_loop", detail: "25% · Solver started",
    });
    expect(activityPresentation({ type: "status", content: "Approval required", data: { type: "tool_approval_needed", tool_name: "write_file", tool_input: { path: "src/app.ts" } } })).toMatchObject({
      tone: "tool", title: "Approval needed: write_file", input: '{\n  "path": "src/app.ts"\n}',
    });
    expect(activityPresentation({ type: "status", content: "Coordinator updated the worker plan.", data: { type: "swarm_task_list" } })).toMatchObject({
      tone: "progress", title: "Coordinator updated the worker plan.",
    });
    const markup = renderToStaticMarkup(<MessageBubble isActive={true} displayMode="thought" message={{ ...message, content: "", events: [
      { type: "thought", content: "Checking the project requirements", agent_name: "Coordinator" },
      { type: "tool_call_start", content: "run_command started.", data: { type: "tool_start", tool_name: "run_command", tool_input: { command: "npm test" } } },
      { type: "status", content: "Coordinator updated the worker plan.", data: { type: "swarm_task_list" } },
    ] }} />);
    // Safe worker activity remains visible; private coordinator thoughts do not.
    expect(markup).toContain("Coordinator");
    expect(markup).toContain("Checking the project requirements");
    expect(markup).not.toContain("border-pink-400/60");
  });
  it("shows a failure line in plain words with the raw text kept as a tooltip", () => {
    const events = [{ type: "status", content: "Request failed: ECONNRESET while contacting the model", data: { type: "progress" } } as any];
    const { container } = render(<LiveActivity events={events} active={false} waiting={false} />);
    const line = Array.from(container.querySelectorAll("p")).find((p) => p.textContent?.includes("couldn't reach its runtime"));
    expect(line).toBeTruthy();
    expect(line!.getAttribute("title")).toBe("Request failed: ECONNRESET while contacting the model");
  });
  it("shows actual tool input and output after expanding the framed tool record", async () => {
    const toolEvents = [
      normalizeSSEDelta({ type: "tool_start", content: "", tool_name: "run_command", tool_call_id: "call-1", tool_input: { command: "npm test", cwd: "/workspace" } })!,
      normalizeSSEDelta({ type: "tool_result", content: "8 tests passed", tool_name: "run_command", tool_call_id: "call-1", tool_output: "8 tests passed" })!,
    ];
    const { container } = render(<LiveActivity events={toolEvents} active={false} waiting={false} />);
    const frame = container.querySelector('details[aria-label="Ran run_command"]')!;
    expect(frame.textContent).toContain("1 call · 1 result");
    expect(screen.queryByText("8 tests passed")).toBeNull();
    fireEvent.click(frame.querySelector("summary")!);
    await screen.findByText("8 tests passed");
    expect(screen.getByLabelText("Input").textContent).toContain('"cwd": "/workspace"');
    expect(screen.getByRole("button", { name: "Copy full tool output" })).toBeTruthy();
    cleanup();
  });
  it("distinguishes real workers from ordinary tool activity", () => {
    const tool = { type: "tool_call_start" as const, content: "Running read_file", data: { type: "tool_start", tool_name: "read_file" } };
    const started = { type: "agent_event" as const, content: "Started", pioneer_name: "Turing", data: { type: "agent_event", worker_id: "worker-1", status: "running" } };
    const finished = { ...started, content: "Finished", data: { ...started.data, status: "completed" } };
    expect(hasWorkerActivity([tool])).toBe(false);
    expect(hasRunningWorker([tool])).toBe(false);
    expect(hasWorkerActivity([started])).toBe(true);
    expect(hasRunningWorker([started])).toBe(true);
    expect(hasRunningWorker([started, finished])).toBe(false);
    const terminal = { ...started, data: { type: "swarm_worker_completed", worker_id: "worker-1" } };
    expect(hasRunningWorker([started, terminal])).toBe(false);
  });
  it("retains model output and summaries inside completed work history", () => {
    expect(activityPresentation({ type: "thought", content: "I’m reviewing the selected workspace before making changes.", data: { type: "thought", safe_summary: true } })).toMatchObject({
      tone: "intent", title: "I’m reviewing the selected workspace before making changes.",
    });
    expect(activityPresentation({ type: "thought", content: "private scratchpad text" })).toMatchObject({
      tone: "intent", title: "Considering response",
    });
    const markup = renderToStaticMarkup(<MessageBubble displayMode="thought" message={{ ...message, content: "The synthesized answer.", events: [
      { type: "status", content: "I’m reviewing the project requirements." },
      { type: "thought", content: "Checking the project against the request.", data: { type: "thought", safe_summary: true } },
      { type: "thought", content: "private scratchpad text" },
      { type: "tool_call_start", content: "run_command started.", data: { type: "tool_start", tool_name: "run_command", tool_input: { command: "npm test" } } },
    ] }} />);
    expect(markup).toContain("I’m reviewing the project requirements.");
    expect(markup).toContain("Decision summary");
    expect(markup).toContain("Checking the project against the request.");
    expect(markup).not.toMatch(/<details[^>]*aria-label="Decision summary"[^>]*open/);
    expect(markup).toContain("The synthesized answer.");
    expect(markup).toContain("private scratchpad text");
    expect(markup).toContain("border border-border/60");
    expect(markup.indexOf("border border-border/60")).toBeGreaterThan(markup.indexOf("I’m reviewing the project requirements."));
    expect(markup.indexOf("I’m reviewing the project requirements.")).toBeLessThan(markup.indexOf("The synthesized answer."));
  });
  it("filters raw thinking labels but permits explicitly marked summaries", () => {
    expect(isPrivateThought({ type: "agent_event", content: "private", data: { event_type: "thinking" } })).toBe(true);
    expect(isPrivateThought({ type: "agent_event", content: "safe summary", data: { event_type: "thinking", safe_summary: true } })).toBe(false);
  });
  it.each<ChatDisplayMode>(["summary", "normal", "thought"])("keeps real media and cancellation visible in %s", (displayMode) => {
    const media = normalizeSSEDelta({ type: "media_attachment", content: { filename: "test.png", mimeType: "image/png", url: "/api/backend/delivered_artifacts/test.png", downloadUrl: "/api/backend/delivered_artifacts/test.png?dl=1" } })!;
    const markup = renderToStaticMarkup(<MessageBubble displayMode={displayMode} message={{ ...message, content: "", events: [media, { type: "status", content: "Stopped by you.", data: { type: "cancelled" } }] }} />);
    expect(markup).toContain('src="/delivered_artifacts/test.png"');
    expect(markup).toContain('href="/delivered_artifacts/test.png?dl=1"');
    expect(markup).toContain("partial output is preserved");
  });
  it("warns about a disconnected partial response but not a completed stream", () => {
    const partial = { ...message, content: "Partial answer", events: [{ type: "status" as const, content: "Started", data: { type: "stream_started" } }] };
    expect(renderToStaticMarkup(<MessageBubble message={partial} displayMode="summary" />)).toContain("connection dropped before this reply finished");
    partial.events.push({ type: "status", content: "Ended", data: { type: "stream_complete" } });
    expect(renderToStaticMarkup(<MessageBubble message={partial} />)).not.toContain("connection dropped before this reply finished");
  });
  it("keeps user-message actions named and keyboard-revealed", () => {
    const markup = renderToStaticMarkup(<MessageBubble message={{
      id: "user-message", role: "user", content: "Keep this request", mode: "chat", timestamp: 0, events: [],
    }} />);
    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).toContain('aria-label="Reuse message"');
    expect(markup).not.toContain('aria-label="Edit message"');
    expect(markup).not.toContain('aria-label="Resubmit message"');
    expect(markup).toContain("group-focus-within:opacity-100");
  });
  it("makes file-only references explicit instead of inventing a link", () => {
    const file = normalizeSSEDelta({ type: "artifact", content: { name: "model.stl", path: "/runtime/model.stl" } })!;
    const markup = renderToStaticMarkup(<MessageBubble message={{ ...message, content: "", events: [file] }} />);
    expect(markup).toContain("without a downloadable URL");
    expect(markup).not.toContain('href="/runtime/model.stl"');
  });
});
