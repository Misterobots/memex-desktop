// @vitest-environment jsdom
/** Plan D4: curate a role's lessons, with undo for retire/delete and a review step before promotion. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listLessons: vi.fn(), editLesson: vi.fn(), deleteLesson: vi.fn(), restoreLesson: vi.fn(), promoteLesson: vi.fn(),
}));
vi.mock("../../lib/lessons-api", () => api);
vi.mock("../../lib/specs-api", () => ({
  listSpecs: vi.fn().mockResolvedValue({ ok: true, value: { agents: [], teams: [{ ref: "core:code", name: "Code", namespace: "core", issues: [] }], load_errors: [] } }),
}));

import { getUndoToasts, resetUndoToasts, undoToast } from "../../lib/undo-toast";
import { LessonsView, addedLines } from "./LessonsView";

const L1 = { key: "lesson:verifier_fail:a", lesson: "Run the tests before claiming done.", trigger: "verifier_fail", created: 1700000000 };
const L2 = { key: "lesson:stuck:b", lesson: "Post the form to /login.", trigger: "stuck", created: 1700000001 };

beforeEach(() => {
  Object.values(api).forEach(f => f.mockReset());
  resetUndoToasts();
  api.listLessons.mockResolvedValue({ ok: true, value: { agent_ref: "core:coder", lessons: [L1, L2] } });
  api.editLesson.mockImplementation(async (_r: string, key: string, patch: object) => ({ ok: true, value: { ...(key === L1.key ? L1 : L2), ...patch } }));
});
afterEach(cleanup);

describe("LessonsView", () => {
  it("pins and edits a lesson", async () => {
    render(<LessonsView />);
    await screen.findByText(L1.lesson);
    fireEvent.click(screen.getAllByText("Pin")[0]!);
    await waitFor(() => expect(api.editLesson).toHaveBeenCalledWith("coder", L1.key, { pinned: true }));
    expect(await screen.findByText("Unpin")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Edit")[0]!);
    fireEvent.change(screen.getByLabelText("Lesson text"), { target: { value: "Run all tests first." } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(api.editLesson).toHaveBeenCalledWith("coder", L1.key, { lesson: "Run all tests first." }));
    expect(await screen.findByText("Run all tests first.")).toBeTruthy();
  });

  it("retire hides the lesson and the undo toast restores it", async () => {
    render(<LessonsView />);
    await screen.findByText(L1.lesson);
    fireEvent.click(screen.getAllByText("Retire")[0]!);
    await waitFor(() => expect(screen.queryByText(L1.lesson)).toBeNull());
    expect(screen.getByText("Show 1 retired lesson")).toBeTruthy();
    const toast = getUndoToasts()[0]!;
    expect(toast.message).toContain("no longer see it");
    undoToast(toast.id);
    await waitFor(() => expect(api.editLesson).toHaveBeenLastCalledWith("coder", L1.key, { retired: false }));
    expect(await screen.findByText(L1.lesson)).toBeTruthy();
  });

  it("delete asks first and undo restores the deleted lesson", async () => {
    api.deleteLesson.mockResolvedValue({ ok: true, value: { deleted: L2 } });
    api.restoreLesson.mockResolvedValue({ ok: true, value: L2 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<LessonsView />);
    await screen.findByText(L2.lesson);
    fireEvent.click(screen.getAllByText("Delete")[1]!);
    expect(api.deleteLesson).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText("Delete")[1]!);
    await waitFor(() => expect(screen.queryByText(L2.lesson)).toBeNull());
    undoToast(getUndoToasts()[0]!.id);
    await waitFor(() => expect(api.restoreLesson).toHaveBeenCalledWith("coder", L2));
    confirm.mockRestore();
  });

  it("promotion is reviewed before anything is written", async () => {
    api.promoteLesson
      .mockResolvedValueOnce({ ok: true, value: { target: "team", where: "core:code culture", before: "", after: "- Run the tests before claiming done.", changed: true, dry_run: true } })
      .mockResolvedValueOnce({ ok: true, value: { target: "team", where: "core:code culture", before: "", after: "- Run the tests before claiming done.", changed: true, dry_run: false } });
    render(<LessonsView />);
    await screen.findByText(L1.lesson);
    fireEvent.click(screen.getAllByText("Promote…")[0]!);
    await waitFor(() => expect((screen.getByLabelText("Team") as HTMLSelectElement).value).toBe("core:code"));
    fireEvent.click(screen.getByText("Review"));
    expect(await screen.findByText("+ - Run the tests before claiming done.")).toBeTruthy();
    expect(api.promoteLesson).toHaveBeenCalledWith("coder", L1.key, { target: "team", dry_run: true, team_ref: "core:code" });
    fireEvent.click(screen.getByText("Promote"));
    await waitFor(() => expect(api.promoteLesson).toHaveBeenLastCalledWith("coder", L1.key, { target: "team", dry_run: false, team_ref: "core:code" }));
    expect((await screen.findByRole("status")).textContent).toContain("Promoted to core:code culture");
  });

  it("says plainly when the memory service is down", async () => {
    api.listLessons.mockResolvedValue({ ok: false, error: "Lessons are unavailable: the memory service didn't answer" });
    render(<LessonsView />);
    expect((await screen.findByRole("alert")).textContent).toContain("memory service");
  });

  it("addedLines lists only what promotion adds", () => {
    expect(addedLines("a\nb", "a\nb\n- c\n")).toEqual(["- c"]);
  });
});
