// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PioneersView } from "./PioneersView";
import type { MessageEvent } from "../../types/memex";

const events: MessageEvent[] = [{
  type: "log",
  content: "",
  receivedAt: 1,
  data: { type: "swarm_task_list", workers: [
    { worker_id: "lead", role: "architect", pioneer_name: "Ada", task: "Coordinate implementation", state: "running" },
    { worker_id: "research", role: "researcher", pioneer_name: "Grace", task: "Inspect requirements", state: "completed" },
    { worker_id: "builder", role: "coder", pioneer_name: "Linus", task: "Implement editor", state: "running" },
    { worker_id: "critic", role: "analyst", pioneer_name: "Edsger", task: "Review behavior", state: "failed" },
    { worker_id: "test", role: "verifier", pioneer_name: "Barbara", task: "Run checks", state: "pending" },
    { worker_id: "docs", role: "devops", pioneer_name: "Margaret", task: "Update docs", state: "cancelled" },
    { worker_id: "builder-child", role: "verifier", pioneer_name: "Frances", task: "Check save flow", state: "completed", parent_worker_id: "builder", depth: 1, output: "Conflict check is covered" },
  ] },
}, {
  type: "agent_event", agent_name: "Frances", content: "Compared the persisted baseline", receivedAt: 2, data: { worker_id: "builder-child", event_type: "tool" },
}];

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("Pioneers hierarchy interaction", () => {
  it("keeps a completed child under its active parent and opens its findings by keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<PioneersView events={events} active={false} embedded />);

    expect(screen.getByText("2 working · 1 queued · 2 done · 1 failed · 1 stopped")).toBeTruthy();
    const nestedChild = container.querySelector('[data-worker-id="builder"] [data-worker-id="builder-child"]');
    expect(nestedChild).toBeTruthy();
    expect(nestedChild?.getAttribute("data-parent-worker-id")).toBe("builder");

    const childButton = screen.getByRole("button", { name: /Frances/ });
    childButton.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Conflict check is covered")).toBeTruthy();
    expect(screen.getAllByText("Compared the persisted baseline").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Close pioneer details" })).toBeTruthy();
  });

  it("offers Pop out alongside Agent Dock only when a pop-out handler is supplied", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PioneersView events={events} active={false} embedded />);
    expect(screen.queryByRole("button", { name: "Pop out" })).toBeNull();
    expect(screen.getByRole("button", { name: "Agent Dock" })).toBeTruthy();

    const onPopOut = vi.fn();
    rerender(<PioneersView events={events} active={false} embedded onPopOut={onPopOut} />);
    await user.click(screen.getByRole("button", { name: "Pop out" }));
    expect(onPopOut).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Agent Dock" })).toBeTruthy();
  });
});
