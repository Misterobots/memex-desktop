// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { WorkItemList, WorkItemListView } from "./WorkItemList";
import { getRunWorkItems, type WorkItem } from "../../lib/work-items-api";

vi.mock("../../lib/work-items-api", async (orig) => ({ ...(await orig<object>()), getRunWorkItems: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); cleanup(); });

const item = (over: Partial<WorkItem>): WorkItem => ({
  item_id: "i1", title: "Write the form", body: "", destination: "coder", state: "open", origin: "decomposer",
  created_at: 1, updated_at: 1, transitions: [{ seq: 0, from_state: null, to_state: "open", actor: "coordinator", reason: "created (decomposer)", at: 1 }],
  ...over,
});

describe("WorkItemListView", () => {
  it("lists items active-first with state counts, blocked decisions and transitions", () => {
    render(<WorkItemListView items={[
      item({ item_id: "a", title: "Finished", state: "done", result_block: { CHANGED: "a.py", EVIDENCE: "ok", "NOT CHECKED": "none", UNCERTAINTY: "none", NEXT: "none" } }),
      item({ item_id: "b", title: "Waiting", state: "blocked", blocked_on: "user:which db?",
        transitions: [{ seq: 0, from_state: null, to_state: "open", actor: "coordinator", reason: "created", at: 1 },
                      { seq: 1, from_state: "open", to_state: "claimed", actor: "w1", reason: "claimed", at: 2 }] }),
    ]} />);
    const titles = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(titles.findIndex((t) => t.includes("Waiting"))).toBeLessThan(titles.findIndex((t) => t.includes("Finished")));
    expect(screen.getByText(/1 blocked · 1 done/)).toBeTruthy();
    expect(screen.getByText("Blocked on: your decision: which db?")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Transitions for Waiting" }).textContent).toContain("open → claimed");
    expect(screen.getByText("a.py")).toBeTruthy();
  });

  it("says so when a run has no work items", () => {
    render(<WorkItemListView items={[]} />);
    expect(screen.getByText("No work items for this run.")).toBeTruthy();
  });
});

describe("WorkItemList", () => {
  it("loads a run's items and shows a retrying error when the runtime fails", async () => {
    vi.mocked(getRunWorkItems).mockResolvedValueOnce({ items: [item({ state: "done" })], ok: true, status: 200 });
    render(<WorkItemList runId="coord-1" pollMs={0} />);
    await waitFor(() => expect(screen.getByText("Write the form")).toBeTruthy());
    expect(getRunWorkItems).toHaveBeenCalledWith("coord-1");
    cleanup();
    vi.mocked(getRunWorkItems).mockResolvedValueOnce({ items: [], ok: false, status: 500 });
    render(<WorkItemList runId="coord-2" pollMs={0} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Couldn't load"));
  });
});
