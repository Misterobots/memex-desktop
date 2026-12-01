// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import type { ChatMessage, MessageEvent } from "../../types/memex";
import { MessageBubble } from "./MessageBubble";

const delta = (text: string): MessageEvent => ({
  type: "status",
  content: "",
  data: { type: "generation_delta", channel: "text", text },
});

describe("ToolTerminal stream lifecycle", () => {
  it("keeps terminal output visible when a running command completes", () => {
    const runningEvents: MessageEvent[] = [
      delta("Running the test suite now. "),
      {
        type: "tool_call_start",
        content: "Using tool: run_command",
        data: {
          type: "tool_start",
          tool_call_id: "call-1",
          tool_name: "run_command",
          tool_input: { command: "pytest -q", cwd: "runtime" },
        },
      },
      {
        type: "status",
        content: "Running pytest...",
        data: {
          type: "tool_progress",
          tool_call_id: "call-1",
          tool_name: "run_command",
          tool_progress: 50,
          status_msg: "collecting tests",
        },
      },
    ];

    const { container, rerender } = render(
      <MessageBubble
        message={{ id: "m1", role: "assistant", content: "", events: runningEvents } as ChatMessage}
        isActive
      />,
    );

    // 1. While the command is actively running, the live terminal is open and visible inline.
    const liveTerminal = container.querySelector('[aria-label="Live terminal"]');
    expect(liveTerminal).not.toBeNull();
    expect(liveTerminal?.closest("[hidden]")).toBeNull();
    expect(liveTerminal?.textContent).toContain("pytest -q");
    expect(liveTerminal?.textContent).toContain("running");
    expect(liveTerminal?.textContent).toContain("50% · collecting tests");
    expect(container.querySelector('[aria-label="Terminal running cursor"]')).not.toBeNull();
    // It should not be folded into "Ran a command" yet while still running.
    expect(container.querySelector('[aria-label="Work step"]')).toBeNull();

    // 2. As soon as tool_result arrives for that command (even while the stream is still active),
    // the terminal folds into "Ran a command".
    const completedEvents: MessageEvent[] = [
      ...runningEvents,
      {
        type: "tool_call_result",
        content: "",
        data: {
          type: "tool_result",
          tool_call_id: "call-1",
          tool_name: "run_command",
          output: "12 passed in 0.41s\n[exit code: 0]",
        },
      },
    ];

    rerender(
      <MessageBubble
        message={{ id: "m1", role: "assistant", content: "", events: completedEvents } as ChatMessage}
        isActive
      />,
    );

    expect(container.querySelector('[aria-label="Live terminal"]')).toBeNull();
    const foldedTerminal = container.querySelector('[aria-label="Terminal: run_command"]');
    expect(foldedTerminal).not.toBeNull();
    expect(foldedTerminal?.closest("[hidden]")).toBeNull();
    expect(foldedTerminal?.textContent).toContain("pytest -q");
    expect(foldedTerminal?.textContent).toContain("12 passed in 0.41s");
    expect(foldedTerminal?.textContent).toContain("exit 0");
  });

  it("keeps completed and newly started commands visible in order", () => {
    const events: MessageEvent[] = [
      delta("Checking build and lint. "),
      {
        type: "tool_call_start",
        content: "",
        data: {
          type: "tool_start",
          tool_call_id: "call-1",
          tool_name: "run_command",
          tool_input: { command: "npm run typecheck" },
        },
      },
      {
        type: "tool_call_result",
        content: "",
        data: {
          type: "tool_result",
          tool_call_id: "call-1",
          tool_name: "run_command",
          output: "tsc --noEmit exited cleanly\n[exit code: 0]",
        },
      },
      {
        type: "tool_call_start",
        content: "",
        data: {
          type: "tool_start",
          tool_call_id: "call-2",
          tool_name: "run_command",
          tool_input: { command: "npm test" },
        },
      },
    ];

    const { container } = render(
      <MessageBubble
        message={{ id: "m2", role: "assistant", content: "", events } as ChatMessage}
        isActive
      />,
    );

    const firstTerminal = container.querySelector('[aria-label="Completed terminal"]');
    expect(firstTerminal).not.toBeNull();
    expect(firstTerminal?.closest("[hidden]")).toBeNull();
    expect(firstTerminal?.textContent).toContain("npm run typecheck");

    // Call 2 is open and visible inline as a live terminal
    const liveTerminal = container.querySelector('[aria-label="Live terminal"]');
    expect(liveTerminal).not.toBeNull();
    expect(liveTerminal?.closest("[hidden]")).toBeNull();
    expect(liveTerminal?.textContent).toContain("npm test");
    expect(liveTerminal?.textContent).toContain("running");
  });
});
