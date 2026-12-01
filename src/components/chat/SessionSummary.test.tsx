// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SessionSummary } from "./SessionSummary";
import { MessageBubble } from "./MessageBubble";
import type { Session, MessageEvent, ChatMessage } from "../../types/memex";

afterEach(cleanup);
const command: MessageEvent[] = [
  { type: "tool_call_start", content: "", data: { type: "tool_start", tool_call_id: "c", tool_name: "run_command", tool_input: { command: "python check.py" } } },
  { type: "tool_call_result", content: "[exit 0]", data: { type: "tool_result", tool_call_id: "c", tool_name: "run_command", output: "[exit 0]" } },
];
const message = (events: MessageEvent[]): ChatMessage => ({ id: "m", role: "assistant", content: "", events, mode: "code", timestamp: 1 });
const session = (events: MessageEvent[]): Session => ({ id: "s", title: "Project", experience: "code", createdAt: 1, messages: [message(events)] });

it("does not turn successful commands into completed tasks or outputs", () => {
  render(<SessionSummary session={session(command)} />);
  fireEvent.click(screen.getByRole("button", { name: "Session details" }));
  expect(screen.getByText(/No structured task plan/)).toBeTruthy();
  expect(screen.getByText("Outputs · 0")).toBeTruthy();
  expect(screen.queryByText(/tasks reported complete/)).toBeNull();
});

it("uses structured plan states and stays dismissed after new events", () => {
  const events: MessageEvent[] = [{ type: "status", content: "", data: { type: "todo", todos: [{ content: "Fix parser", status: "in_progress" }] } }, ...command];
  const view = render(<SessionSummary session={session(events)} />);
  fireEvent.click(screen.getByRole("button", { name: "Session details" }));
  expect(screen.getByText(/0 of 1 tasks reported complete/)).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<SessionSummary session={session([...events, ...command])} />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("collapses finished command details while preserving explicit reader expansion", () => {
  const view = render(<MessageBubble message={message(command.slice(0, 1))} isActive />);
  expect(screen.getByRole("button", { name: "Toggle command details" }).getAttribute("aria-expanded")).toBe("true");
  view.rerender(<MessageBubble message={message(command)} isActive />);
  expect(screen.getByRole("button", { name: "Toggle command details" }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Toggle command details" }));
  view.rerender(<MessageBubble message={message(command)} isActive={false} />);
  expect(screen.getByRole("button", { name: "Toggle command details" }).getAttribute("aria-expanded")).toBe("true");
});

const block = (notChecked: string): MessageEvent => ({ type: "status", content: "", data: { type: "return_block", structured: true, block: { CHANGED: "a.py", EVIDENCE: "call_1", "NOT CHECKED": notChecked, UNCERTAINTY: "none", NEXT: "none" } } });

it("lists what agents reported as not checked, once each, and hides 'none'", () => {
  render(<SessionSummary session={session([block("Windows paths"), block("Windows paths"), block("none"), ...command])} />);
  fireEvent.click(screen.getByRole("button", { name: "Session details" }));
  const section = screen.getByRole("region", { name: "Not checked" });
  expect(section.querySelectorAll("li")).toHaveLength(1);
  expect(section.textContent).toContain("Windows paths");
});

it("shows no Not checked section when every agent verified everything", () => {
  render(<SessionSummary session={session([block("none"), ...command])} />);
  fireEvent.click(screen.getByRole("button", { name: "Session details" }));
  expect(screen.queryByRole("region", { name: "Not checked" })).toBeNull();
});

it("lists steps whose work-item record failed to save as Not tracked", () => {
  const untracked: MessageEvent = { type: "status", content: "Work tracking failed for \"fix the bug\"", data: { type: "work_item_error", worker_id: "w1", content: "Work tracking failed for \"fix the bug\"" } };
  render(<SessionSummary session={session([untracked, ...command])} />);
  fireEvent.click(screen.getByRole("button", { name: "Session details" }));
  const section = screen.getByRole("region", { name: "Not tracked" });
  expect(section.textContent).toContain("fix the bug");
});
