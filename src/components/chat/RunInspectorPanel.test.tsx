// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RunInspectorPanel, coordinationIdFromEvents, nextInspectorTab } from "./RunInspectorPanel";
import { ErrorNotice } from "./MessageBubble";

type Win = { memex?: unknown };
afterEach(() => { cleanup(); delete (window as unknown as Win).memex; });

const RUN = { id: "run-1", mode: "chat", model: "m", profile: "p", message: "hi", status: "done", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:01Z" };

function bridge(runs: Record<string, unknown>) {
  (window as unknown as Win).memex = { isDesktop: true, runs, artifacts: { forRun: vi.fn().mockResolvedValue([]) } };
}

describe("RunInspectorPanel load states", () => {
  it("says a run outside the recent list is no longer available", async () => {
    bridge({ getRecent: vi.fn().mockResolvedValue([]), getEvents: vi.fn().mockResolvedValue([]) });
    render(<RunInspectorPanel runId="run-1" onClose={() => {}} />);
    expect(screen.getByText("Loading run details…")).toBeTruthy();
    expect(await screen.findByText("This run isn't in the recent history anymore.")).toBeTruthy();
  });

  it("shows a failure with Try again and the raw error under Details, then recovers", async () => {
    const getRecent = vi.fn().mockRejectedValueOnce(new Error("boom: ECONNRESET")).mockResolvedValue([RUN]);
    bridge({ getRecent, getEvents: vi.fn().mockResolvedValue([]) });
    render(<RunInspectorPanel runId="run-1" onClose={() => {}} />);
    expect(await screen.findByText("Couldn't load this run's details.")).toBeTruthy();
    expect(screen.getByText("boom: ECONNRESET")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Mode")).toBeTruthy());
  });
});

describe("ErrorNotice", () => {
  it("replaces a raw transport string with plain words and keeps the original in Details", () => {
    render(<ErrorNotice raw="Error: Failed to fetch" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Memex couldn't reach its runtime.");
    expect(alert.textContent).toContain("Check that Memex is running");
    expect(screen.getByText("Details")).toBeTruthy();
    expect(screen.getByText("Failed to fetch")).toBeTruthy();
  });
  it("shows no Details when the message is already plain", () => {
    render(<ErrorNotice raw="Error: Disk is full" />);
    expect(screen.queryByText("Details")).toBeNull();
  });
});

describe("RunInspectorPanel tabs", () => {
  it("exposes tablist/tab/tabpanel semantics and moves with the arrow keys", async () => {
    bridge({ getRecent: vi.fn().mockResolvedValue([RUN]), getEvents: vi.fn().mockResolvedValue([]) });
    render(<RunInspectorPanel runId="run-1" onClose={() => {}} />);
    const list = await screen.findByRole("tablist", { name: "Run inspector" });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["timeline", "graph", "work items", "consults", "artifacts", "payload"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1", "-1", "-1"]);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[0].id);

    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getAllByRole("tab")[1].getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[1].id);
    fireEvent.keyDown(list, { key: "End" });
    expect(screen.getAllByRole("tab")[tabs.length - 1].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(screen.getAllByRole("tab")[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(screen.getAllByRole("tab")[tabs.length - 1].getAttribute("aria-selected")).toBe("true");
  });

  it("nextInspectorTab ignores unrelated keys", () => {
    expect(nextInspectorTab("graph", "a")).toBeNull();
    expect(nextInspectorTab("graph", "Home")).toBe("timeline");
  });
});

describe("coordinationIdFromEvents", () => {
  it("finds the runtime coordination id a coordinated run's events carry", () => {
    const ev = (payload: Record<string, unknown>) => ({ runId: "r", seq: 0, type: "status" as const, ts: "", payload });
    expect(coordinationIdFromEvents([ev({}), ev({ coordination_id: "coord-ab12" })])).toBe("coord-ab12");
    expect(coordinationIdFromEvents([ev({ run_id: "not-a-coord" })])).toBeNull();
  });
});
