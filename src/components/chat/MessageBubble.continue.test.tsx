// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MessageBubble } from "./MessageBubble";
import { CONTINUE_RESPONSE_PROMPT, isCodeContinuationPrompt } from "../../lib/code-continuation";

afterEach(cleanup);

const assistant = (content: string, events: any[]) => ({ id: "a1", role: "assistant", content, mode: "chat", timestamp: 0, events }) as any;

describe("Continue this response", () => {
  it("is offered on a stopped reply and prefills a continue request the code path recognises", () => {
    const heard: unknown[] = [];
    const listen = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener("chat:prefill", listen);
    render(<MessageBubble message={assistant("Half an answer", [{ type: "status", content: "Stopped", data: { type: "cancelled" } }])} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue this response" }));
    window.removeEventListener("chat:prefill", listen);
    expect(heard).toEqual([CONTINUE_RESPONSE_PROMPT]);
    expect(isCodeContinuationPrompt(CONTINUE_RESPONSE_PROMPT)).toBe(true);
  });

  it("is offered when the connection dropped, but not on a finished reply or an empty one", () => {
    const dropped = [{ type: "status", content: "s", data: { type: "stream_started" } }];
    const { unmount } = render(<MessageBubble message={assistant("Partial", dropped)} />);
    expect(screen.queryByRole("button", { name: "Continue this response" })).not.toBeNull();
    unmount();
    render(<MessageBubble message={assistant("Done", [...dropped, { type: "status", content: "e", data: { type: "stream_complete" } }])} />);
    expect(screen.queryByRole("button", { name: "Continue this response" })).toBeNull();
    cleanup();
    render(<MessageBubble message={assistant("", [{ type: "status", content: "x", data: { type: "cancelled" } }])} />);
    expect(screen.queryByRole("button", { name: "Continue this response" })).toBeNull();
  });
});

describe("user message actions", () => {
  it("has one honest Reuse action that prefills the original text", () => {
    const spy = vi.fn();
    window.addEventListener("chat:prefill", spy);
    render(<MessageBubble message={{ id: "u", role: "user", content: "Make a plan", mode: "chat", timestamp: 0, events: [] } as any} />);
    expect(screen.queryByRole("button", { name: /Edit message|Resubmit message/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reuse message" }));
    window.removeEventListener("chat:prefill", spy);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((spy.mock.calls[0][0] as CustomEvent).detail).toBe("Make a plan");
  });
});
