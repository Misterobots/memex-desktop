// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PioneersPopout } from "./PioneersPopout";
import type { PioneersSnapshot } from "../../lib/desktop";

const workers = (state: string) => [{
  type: "log", content: "", receivedAt: 1,
  data: { type: "swarm_task_list", workers: [{ worker_id: "w1", role: "coder", pioneer_name: "Ada", task: "Build it", state }] },
}] as PioneersSnapshot["events"];

let pushed: ((s: PioneersSnapshot) => void) | null = null;
const off = vi.fn();

beforeEach(() => {
  localStorage.clear();
  pushed = null;
  (window as any).memex = {
    isDesktop: true,
    pioneers: {
      getSnapshot: vi.fn().mockResolvedValue({ events: workers("running"), active: true, workspaceKey: "ws" }),
      onSnapshot: vi.fn((cb: (s: PioneersSnapshot) => void) => { pushed = cb; return off; }),
    },
  };
});
afterEach(() => { cleanup(); delete (window as any).memex; });

describe("PioneersPopout", () => {
  it("shows the initial run and follows streamed snapshots without owning the run", async () => {
    render(<PioneersPopout />);
    expect(await screen.findByText("1 active · 0 queued · 0 finished · 1 total")).toBeTruthy();
    act(() => pushed!({ events: workers("completed"), active: false, workspaceKey: "ws" }));
    expect(screen.getByText("0 active · 0 queued · 1 finished · 1 total")).toBeTruthy();
    // Read-only mirror: no pop-out action recursion and no hide/close of the main panel.
    expect(screen.queryByRole("button", { name: "Pop out" })).toBeNull();
  });

  it("unsubscribes on unmount", async () => {
    const { unmount } = render(<PioneersPopout />);
    await screen.findByText(/1 total/);
    unmount();
    expect(off).toHaveBeenCalled();
  });
});
