// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MessageBubble } from "./MessageBubble";
import type { ChatMessage, MessageEvent } from "../../types/memex";

afterEach(cleanup);
const message = (events: MessageEvent[]): ChatMessage => ({ id: "stream", role: "assistant", content: "", events, timestamp: 1, mode: "code" });

it("retains a reader's thinking disclosure choice through tokens and completion", () => {
  const events: MessageEvent[] = [{ type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "Checking the header" } }];
  const view = render(<MessageBubble message={message(events)} isActive />);
  const disclosure = view.container.querySelector("details")!;
  disclosure.open = false;
  fireEvent(disclosure, new Event("toggle"));
  view.rerender(<MessageBubble message={message([...events, { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: " against the specification" } }])} isActive />);
  expect(view.container.querySelector("details")).toBe(disclosure);
  expect(disclosure.open).toBe(false);
  view.rerender(<MessageBubble message={message(events)} isActive={false} />);
  expect(view.container.querySelector("details")).toBe(disclosure);
  expect(disclosure.open).toBe(false);
});

it("folds earlier work without rendering it, keeping the newest command open", () => {
  const run = (id: string, command: string): MessageEvent[] => [
    { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "run_command", tool_call_id: id, tool_input: { command } } },
    { type: "tool_call_result", content: "ok", data: { type: "tool_result", tool_name: "run_command", tool_call_id: id, output: "ok" } },
  ];
  const first = run("one", "python first.py");
  const view = render(<MessageBubble message={message(first)} isActive />);
  expect(view.container.querySelectorAll('[aria-label="Terminal: run_command"]')).toHaveLength(1);

  const later: MessageEvent[] = [...first, { type: "message", content: "Now the second step." }, ...run("two", "python second.py")];
  view.rerender(<MessageBubble message={message(later)} isActive />);

  // The first group is folded to its summary and its terminal is no longer rendered,
  // so a long run does not redraw every past command on each streamed batch.
  const groups = view.container.querySelectorAll('details[aria-label="Tool activity"]');
  expect(groups).toHaveLength(2);
  expect((groups[0] as HTMLDetailsElement).open).toBe(false);
  expect(groups[0].querySelector('[aria-label="Terminal: run_command"]')).toBeNull();
  expect((groups[1] as HTMLDetailsElement).open).toBe(true);
  expect(groups[1].querySelector('[aria-label="Terminal: run_command"]')).not.toBeNull();
});

it("retains the tool panel when the response finishes", () => {
  const events: MessageEvent[] = [
    { type: "tool_call_start", content: "", data: { type: "tool_start", tool_name: "run_command", tool_call_id: "one", tool_input: { command: "python inspect.py" } } },
    { type: "tool_call_result", content: "Header verified", data: { type: "tool_result", tool_name: "run_command", tool_call_id: "one", output: "Header verified" } },
  ];
  const view = render(<MessageBubble message={message(events)} isActive />);
  const terminal = view.container.querySelector('[aria-label="Terminal: run_command"]');
  expect(terminal).not.toBeNull();
  view.rerender(<MessageBubble message={message(events)} isActive={false} />);
  expect(view.container.querySelector('[aria-label="Terminal: run_command"]')).toBe(terminal);
  expect(terminal?.closest("[hidden]")).toBeNull();
});
