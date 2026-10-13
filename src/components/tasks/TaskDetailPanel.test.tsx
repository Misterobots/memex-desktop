// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskDetailPanel } from "./TaskDetailPanel";
import { getTask, getTaskDiff, getTaskEvents } from "../../lib/tasks-api";

vi.mock("../../lib/tasks-api", () => ({
  getTask: vi.fn(),
  getTaskDiff: vi.fn(),
  getTaskEvents: vi.fn(),
  setTaskApproval: vi.fn(),
  stopTask: vi.fn(),
  taskEventsToMessageEvents: vi.fn(() => []),
}));
vi.mock("./WebDiffViewer", () => ({ WebDiffViewer: () => <div>Diff</div> }));
vi.mock("./PushPreviewModal", () => ({ PushPreviewModal: () => null }));
vi.mock("../chat/LiveActivity", () => ({ LiveActivity: () => <div>Activity</div> }));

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
    vi.mocked(getTaskEvents).mockResolvedValue([]);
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
    vi.mocked(getTaskEvents).mockResolvedValue([]);
    vi.mocked(getTaskDiff).mockResolvedValue({ status: 404 });
    render(<TaskDetailPanel id="task-1" onClose={vi.fn()} />);

    expect(await screen.findByText(task.title)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh task details" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this task");
    expect(screen.getByText(task.title)).toBeTruthy();
  });
});
