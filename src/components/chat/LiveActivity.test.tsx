// @vitest-environment jsdom
/** Plan J4: LiveActivity never infers idle or done. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageEvent } from "../../types/memex";
import { LiveActivity, UNKNOWN_AFTER_S } from "./LiveActivity";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const ev = (content: string, receivedAt: number, data: Record<string, unknown> = {}): MessageEvent =>
  ({ type: "status", content, receivedAt, data } as unknown as MessageEvent);

describe("LiveActivity status", () => {
  it("a live run that has gone quiet is unknown, not working", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_800_000_000_000));
    const old = Date.now() - (UNKNOWN_AFTER_S + 5) * 1000;
    render(<LiveActivity events={[ev("Reading files", old, { type: "agent_event" })]} active waiting={false} />);
    expect(screen.getByText("Status unknown")).toBeTruthy();
    expect(screen.getByText(/can't tell whether this run is still working/)).toBeTruthy();
    expect(screen.queryByText("Working")).toBeNull();
  });

  it("a recent event still reads as working", () => {
    render(<LiveActivity events={[ev("Reading files", Date.now(), { type: "agent_event" })]} active waiting={false} />);
    expect(screen.getByText("Working")).toBeTruthy();
  });

  it("a stream that ended without saying how is not shown as done", () => {
    const t = Date.now() - 5000;
    render(<LiveActivity events={[ev("Reading files", t, { type: "agent_event" }), ev("Editing", t + 1000, { type: "agent_event" })]} active={false} waiting={false} />);
    expect(screen.getByText("Ended without a final status")).toBeTruthy();
    expect(screen.getByText(/outcome is unknown/)).toBeTruthy();
  });

  it("a completed stream still says how long it worked", () => {
    const t = Date.now() - 5000;
    render(<LiveActivity events={[ev("Reading files", t, { type: "agent_event" }), ev("", t + 3000, { type: "stream_complete" })]} active={false} waiting={false} />);
    expect(screen.getByText(/Worked for 3s/)).toBeTruthy();
    expect(screen.queryByText(/outcome is unknown/)).toBeNull();
  });
});
