// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProjectCard } from "./ProjectCard";

const install = (summary: unknown) => {
  const fn = typeof summary === "function" ? summary : vi.fn().mockResolvedValue(summary);
  (window as unknown as { memex: unknown }).memex = { git: { summary: fn } };
  return fn as ReturnType<typeof vi.fn>;
};
afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("ProjectCard", () => {
  it("says there is no project when none is open", () => {
    render(<ProjectCard path={null} />);
    expect(screen.getByText(/No project open/)).toBeTruthy();
  });

  it("shows the project, branch, sync, changes and last commit in three lines", async () => {
    const summary = install({ isRepo: true, branch: "main", ahead: 2, behind: 0, changed: 3, lastCommit: { subject: "Add studio", when: "5 minutes ago" } });
    render(<ProjectCard path="C:/Users/me/memex-desktop" />);
    expect(await screen.findByText("↑2 ↓0 · 3 changed")).toBeTruthy();
    expect(screen.getByText(/memex-desktop/)).toBeTruthy();
    expect(screen.getByText(/· main/)).toBeTruthy();
    expect(screen.getByText("Add studio · 5 minutes ago")).toBeTruthy();
    expect(summary).toHaveBeenCalledWith("C:/Users/me/memex-desktop");
  });

  it("handles a clean repo with no upstream", async () => {
    install({ isRepo: true, branch: "feature", ahead: null, behind: null, changed: 0, lastCommit: null });
    render(<ProjectCard path="/work/app" />);
    expect(await screen.findByText("no upstream · clean")).toBeTruthy();
    expect(screen.getByText("No commits yet")).toBeTruthy();
  });

  it("is honest about a folder that is not a repository, and about a failure", async () => {
    install({ isRepo: false, branch: null, ahead: null, behind: null, changed: 0, lastCommit: null });
    const first = render(<ProjectCard path="/work/plain" />);
    expect(await screen.findByText("Not a git repository.")).toBeTruthy();
    first.unmount();
    install(vi.fn().mockRejectedValue(new Error("denied")));
    render(<ProjectCard path="/work/other" />);
    expect(await screen.findByText("Git status unavailable.")).toBeTruthy();
  });
});
