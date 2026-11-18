import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMessage, MessageEvent } from "../../types/memex";
import { liveStatusLine, planFromEvents, withLiveText } from "../chat-narrative";

it("removes a rejected live draft before showing its replacement", () => {
  const events: MessageEvent[] = [
    status({ type: "generation_delta", channel: "text", attempt_id: "a", text: "Rejected advice" }),
    status({ type: "generation_rejected" }),
    status({ type: "generation_delta", channel: "text", attempt_id: "b", text: "New evidence" }),
    { type: "response", content: "New evidence" },
  ];
  const text = withLiveText(events).filter(event => event.type === "response").map(event => event.content).join("");
  expect(text).toBe("New evidence");
});
import { MessageBubble } from "../../components/chat/MessageBubble";

const status = (data: Record<string, unknown>, content = "", receivedAt?: number): MessageEvent =>
  ({ type: "status", content, data, receivedAt });

const run: MessageEvent[] = [
  status({ type: "status" }, "🔒 Security Agent: Scanning input...", 1_000),
  { type: "thought", content: "→ Security: PASS", receivedAt: 1_100 },
  status({ type: "swarm_plan", summary: "Port feasibility", tasks: [
    { phase: "research", role: "researcher", task: "Identify the engine" },
    { phase: "research", role: "analyst", task: "Compare approaches" },
  ] }, "Port feasibility", 2_000),
  status({ type: "narration" }, "I've split this into 2 research tasks running in parallel.", 2_000),
  status({ type: "swarm_phase", phase_name: "Research" }, "", 2_100),
  status({ type: "swarm_task_list", workers: [
    { worker_id: "w-1", pioneer_name: "Shannon", role: "researcher", task: "Identify the engine", state: "running" },
    { worker_id: "w-2", pioneer_name: "Codd", role: "analyst", task: "Compare approaches", state: "pending" },
  ] }, "", 2_200),
  { type: "agent_event", content: "Spawned Shannon: Identify the engine", receivedAt: 2_300 },
  status({ type: "swarm_worker_completed", worker_id: "w-1", pioneer_name: "Shannon" }, "", 30_000),
  status({ type: "narration" }, "**Shannon** (researcher) is done: it's a custom engine. 1 of 2 finished.", 30_000),
];

const message: ChatMessage = { id: "a", role: "assistant", content: "", events: run } as ChatMessage;

describe("chat narrative", () => {
  it("ticks plan items off from worker lifecycle events", () => {
    const plan = planFromEvents(run)!;
    expect(plan.items.map((i) => [i.worker, i.state])).toEqual([["Shannon", "done"], ["Codd", "pending"]]);
  });

  it("summarises the run in one live line", () => {
    expect(liveStatusLine(run, true, 62_000)).toBe("Research · 1 of 2 tasks done · 1:01");
    expect(liveStatusLine(run, false)).toBe("Work log · 1 of 2 tasks done · took 0:29");
  });

  it("shows narration as conversation and keeps telemetry in the collapsed log", () => {
    const markup = renderToStaticMarkup(<MessageBubble message={message} isActive />);
    expect(markup).toContain("split this into 2 research tasks");
    expect(markup).toContain("it&#x27;s a custom engine");
    // The live plan and status now dock to the composer, not the reply.
    expect(markup).not.toContain('aria-label="Run status"');
    // The work log is closed, and router bookkeeping and spawn echoes are gone.
    expect(markup).not.toMatch(/<details[^>]*open=""[^>]*aria-label="Work history"/);
    expect(markup).not.toContain("Security: PASS");
    expect(markup).not.toContain("Spawned Shannon");
  });
});

describe("Code (single agent) stream", () => {
  const delta = (text: string): MessageEvent => ({ type: "status", content: "", data: { type: "generation_delta", channel: "text", text } });
  const code: MessageEvent[] = [
    status({ type: "status" }, "Preparing Code workspace…", 1_000),
    { type: "status", content: "Updated task plan.", data: { type: "todo", content: { todos: [
      { content: "Read the loader", status: "completed" },
      { content: "Fix the parser", status: "in_progress", activeForm: "Fixing the parser" },
      { content: "Run the tests", status: "pending" },
    ] } } },
    delta("I'll read the loader first. "),
    { type: "message", content: "I'll read the loader first. " },
    { type: "tool_call_start", content: "Using tool: read_file", data: { type: "tool_start", tool_name: "read_file" } },
    delta("Fixed: the "), delta("parser now handles it."),
    { type: "message", content: "Fixed: the parser now handles it." },
  ];

  it("streams the answer live and drops the end-of-turn replay", async () => {
    const { withLiveText } = await import("../chat-narrative");
    const text = withLiveText(code).filter((e) => e.type === "response" || e.type === "message").map((e) => e.content).join("");
    expect(text).toBe("I'll read the loader first. Fixed: the parser now handles it.");
  });

  it("reads like Claude Code: words, a one-line work step, more words, then the plan and live line", () => {
    const html = renderToStaticMarkup(<MessageBubble message={{ id: "c", role: "assistant", content: "", events: code } as ChatMessage} isActive />);
    expect(planFromEvents(code)!.items.map((i) => i.state)).toEqual(["done", "working", "pending"]);
    expect(html.match(/parser now handles it/g)).toHaveLength(1);
    const said = html.indexOf("read the loader first");
    const step = html.indexOf("Read a file");
    const after = html.indexOf("parser now handles it");
    expect(said).toBeLessThan(step);
    expect(step).toBeLessThan(after);
    // The live status strip (plan n/m, agents, elapsed) is docked to the composer, so the reply must not repeat it.
    expect(html).not.toContain('aria-label="Run status"');
    expect(html).toContain('aria-label="Live response timeline"');
  });

  it("keeps wait notices out of the trace and names the live step plainly", async () => {
    const { currentActivity, workSummary } = await import("../chat-narrative");
    const run: MessageEvent[] = [
      { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "run_command" } },
      status({ type: "status", waiting_on: "tool" }, "Still running run_command (45s)."),
    ];
    expect(currentActivity(run)).toBe("Running a command");
    const html = renderToStaticMarkup(<MessageBubble message={{ id: "w", role: "assistant", content: "", events: [delta("Checking. "), ...run, delta("Done.")] } as ChatMessage} />);
    expect(html).not.toContain("Still running");
    expect(workSummary([
      { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "read_file" } },
      { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "read_file" } },
      { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "run_command" } },
      { type: "tool_call_result", content: "", data: { type: "tool_result", tool_name: "run_command", content: "Error: no such file" } },
    ])).toBe("Read 2 files, ran a command, 1 failed");
  });
});

describe("Code reinforcement loop in the chat", () => {
  it("shows the stuck notice as the agent speaking and keeps rewards out of view", async () => {
    const { normalizeSSEDelta } = await import("../sse-stream");
    const stuck = normalizeSSEDelta({ type: "stuck", content: "I'm not making progress: the last attempts failed.", reason: "x" })!;
    const reward = normalizeSSEDelta({ type: "reward", content: "", stage: "turn", reward: -0.5 })!;
    const html = renderToStaticMarkup(<MessageBubble message={{ id: "s", role: "assistant", content: "", events: [reward, stuck] } as ChatMessage} />);
    expect(html).toContain("not making progress");
    expect(html).not.toContain("reward");
  });
});

describe("steering notes", () => {
  it("treats your steering message as conversation, and the runtime's receipt as status", async () => {
    const { isNarration } = await import("../chat-narrative");
    expect(isNarration(status({ type: "steer_sent" }, "You steered: only touch src/"))).toBe(true);
    expect(isNarration(status({ type: "steer" }, "Steering received: only touch src/"))).toBe(false);
  });
});

describe("file changes on a work step", () => {
  const delta = (text: string): MessageEvent => ({ type: "status", content: "", data: { type: "generation_delta", channel: "text", text } });
  it("shows +added -removed and a View changes link after the step's summary", () => {
    const diff = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more";
    const events: MessageEvent[] = [
      delta("Fixing it. "),
      { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "edit_file" } },
      { type: "status", content: "Changed src/a.ts.", data: { type: "file_change", path: "src/a.ts", op: "modified", diff, added: 2, removed: 1 } },
      delta("Done."),
    ];
    const html = renderToStaticMarkup(<MessageBubble message={{ id: "f", role: "assistant", content: "", events } as ChatMessage} />);
    expect(html).toContain("Edited a file");
    expect(html).toContain("+2");
    expect(html).toContain("-1");
    expect(html).toContain("View changes");
  });
});
