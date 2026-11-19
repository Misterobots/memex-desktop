// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskDetailPanel } from "./TaskDetailPanel";
import { getTask, getTaskDiff, getTaskEventsDetailed, setTaskApproval, stopTask } from "../../lib/tasks-api";

vi.mock("../../lib/tasks-api", () => ({
  getTask: vi.fn(),
  getTaskDiff: vi.fn(),
  getTaskEventsDetailed: vi.fn(),
  setTaskApproval: vi.fn(),
  stopTask: vi.fn(),
  taskEventsToMessageEvents: vi.fn((events: Array<{ payload: { content?: string } }>) => events.map((event) => ({ type: "message", content: event.payload.content ?? "" }))),
}));
vi.mock("./WebDiffViewer", () => ({ WebDiffViewer: () => <div>Diff</div> }));
vi.mock("./PushPreviewModal", () => ({ PushPreviewModal: () => null }));
vi.mock("./WorkItemList", () => ({ WorkItemList: ({ runId }: { runId: string }) => <div>Work items for {runId}</div> }));
vi.mock("../chat/LiveActivity", () => ({ LiveActivity: ({ events }: { events: Array<{ content: string }> }) => <div>{events.map((event, index) => <span key={index}>{event.content}</span>)}</div> }));

afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

const task = {
  coordination_id: "task-1",
  title: "Review the desktop task board",
  status: "completed" as const,
  phase: 5,
  phase_name: "review",
  workers_total: 1,
  workers_completed: 1,
  workers_failed: 0,
  approval_state: "none" as const,
  started_at: 1,
  has_diff: false,
};

describe("TaskDetailPanel recovery", () => {
  it("makes an unavailable detail request recoverable with Retry or Close", async () => {
    vi.mocked(getTask).mockResolvedValueOnce(null).mockResolvedValueOnce({ run: task, workers: [] });
    vi.mocked(getTaskEventsDetailed).mockResolvedValue({ events: [], ok: true, status: 200 });
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    const close = vi.fn();
    render(<TaskDetailPanel id="task-1" onClose={close} />);

    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this task");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText(task.title)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Close task details" }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("retains known task details when a manual refresh fails", async () => {
    vi.mocked(getTask).mockResolvedValueOnce({ run: task, workers: [] }).mockResolvedValueOnce(null);
    vi.mocked(getTaskEventsDetailed).mockResolvedValue({ events: [], ok: true, status: 200 });
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    expect(await screen.findByText(task.title)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh task details" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this task");
    expect(screen.getByText(task.title)).toBeTruthy();
  });

  it("catches rejected refreshes and leaves retry available", async () => {
    vi.mocked(getTask).mockResolvedValueOnce({ run: task, workers: [] }).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(getTaskEventsDetailed).mockResolvedValue({ events: [], ok: true, status: 200 });
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    expect(await screen.findByText(task.title)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh task details" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this task or refresh");
    expect(screen.getByText(task.title)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("retains the last activity when the task event endpoint is unavailable", async () => {
    vi.mocked(getTask).mockResolvedValue({ run: { ...task, status: "running" }, workers: [] });
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    vi.mocked(getTaskEventsDetailed)
      .mockResolvedValueOnce({ events: [{ run_id: "task-1", seq: 1, type: "content", ts: "2026-10-21T00:00:00Z", payload: { content: "Last known activity" } }], ok: true, status: 200 })
      .mockResolvedValue({ events: [], ok: false, status: 0 });
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    expect(await screen.findByText("Last known activity")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh task details" }));
    expect((await screen.findByRole("alert")).textContent).toContain("activity could not be refreshed");
    expect(screen.getByText("Last known activity")).toBeTruthy();
  });

  it("reports a failed stop and re-enables the stop control", async () => {
    vi.mocked(getTask).mockResolvedValue({ run: { ...task, status: "running" }, workers: [] });
    vi.mocked(getTaskEventsDetailed).mockResolvedValue({ events: [], ok: true, status: 200 });
    vi.mocked(stopTask).mockResolvedValue(false);
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    const stop = await screen.findByRole("button", { name: "Stop task" });
    fireEvent.click(stop);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not stop this task");
    expect(stop).toHaveProperty("disabled", false);
  });

  it("reports failed approval without claiming a decision", async () => {
    vi.mocked(getTask).mockResolvedValue({ run: task, workers: [] });
    vi.mocked(getTaskEventsDetailed).mockResolvedValue({ events: [], ok: true, status: 200 });
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    vi.mocked(setTaskApproval).mockResolvedValue(false);
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    const approve = await screen.findByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not approve this task");
    expect(approve).toHaveProperty("disabled", false);
    expect(screen.queryByText("✓ Approved")).toBeNull();
  });
});
