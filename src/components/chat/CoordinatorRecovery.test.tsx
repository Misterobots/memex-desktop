// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CoordinatorRecovery } from "./CoordinatorRecovery";
import { apiFetch } from "../../lib/api-fetch";
vi.mock("../../lib/api-fetch", () => ({ apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("requires explicit replay review and preserves run and session identity", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ workers: [
    { worker_id: "done", task: "Completed work", state: "completed" },
    { worker_id: "interrupted", task: "Write report", state: "running" },
  ], actions: [{ id: "action", tool_name: "write_file", status: "running", arguments: { path: "report.md" } }] })));
  const listener = vi.fn();
  window.addEventListener("chat:coordinator-resume", listener);
  render(<CoordinatorRecovery coordinationId="coord-original" sessionId="conversation-original" />);
  fireEvent.click(screen.getByRole("button", { name: "Resume interrupted run" }));
  const prepare = await screen.findByRole("button", { name: "Prepare resume in composer" });
  expect((prepare as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/1 completed worker/)).toBeTruthy();
  expect(screen.getByText(/report.md/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(prepare);
  expect(listener.mock.calls[0][0].detail).toEqual({ sessionId: "conversation-original", coordination_id: "coord-original", replay_worker_ids: ["interrupted"] });
  window.removeEventListener("chat:coordinator-resume", listener);
});
it("shows an unavailable workspace without presenting a resume action", async () => {
  vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ detail: "Original workspace unavailable" }), { status: 409 }));
  render(<CoordinatorRecovery coordinationId="coord" sessionId="conversation" />);
  fireEvent.click(screen.getByRole("button", { name: "Resume interrupted run" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("workspace unavailable"));
  expect(screen.queryByRole("button", { name: "Prepare resume in composer" })).toBeNull();
});
