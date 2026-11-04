// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { buildReviewPrompt } from "../review-prompt";
import { useStore } from "../store";

const streamChat = vi.fn();
vi.mock("../sse-stream", () => ({ streamChat: (...a: unknown[]) => streamChat(...a), runRoleModels: async () => ({}), runRoleRoutes: async () => ({}) }));
vi.mock("../../components/views/PullRequestsView", () => ({ PullRequestsView: () => <div>PR LIST</div> }));
import { ReviewView } from "../../components/views/ReviewView";

const install = (git: Record<string, unknown>) => { (window as unknown as { memex: unknown }).memex = { git }; };
beforeEach(() => { streamChat.mockReset(); useStore.setState({ cwd: "C:/work/app", selectedModel: "qwen3:14b" }); });
afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("review prompt", () => {
  it("includes every diff within budget, marks untracked files, and says what it left out", () => {
    const files = [
      { path: "a.ts", status: "modified", diff: "-old\n+new" },
      { path: "n.ts", status: "untracked", diff: "+all new" },
      { path: "big.ts", status: "modified", diff: "x".repeat(500) },
    ];
    const { prompt, omitted } = buildReviewPrompt("app", files, 200);
    expect(prompt).toContain("### a.ts (modified)");
    expect(prompt).toContain("New file, not yet tracked by git");
    expect(omitted).toEqual(["big.ts"]);
    expect(prompt).toContain("Not included because of length");
    expect(prompt).toContain("do not claim to have run the code");
  });

  it("still reviews a single oversized file from its start", () => {
    const { prompt, omitted } = buildReviewPrompt("app", [{ path: "huge.ts", status: "modified", diff: "y".repeat(5000) }], 300);
    expect(omitted).toEqual([]);
    expect(prompt).toContain("[This diff was cut short]");
  });
});

describe("Review", () => {
  const changes = [{ path: "src/a.ts", status: "modified" }, { path: "notes.txt", status: "untracked" }];

  it("asks for a project when none is open", () => {
    useStore.setState({ cwd: null });
    install({ changes: vi.fn(), fileDiff: vi.fn() });
    render(<ReviewView />);
    expect(screen.getByText("Open a project to review its changes.")).toBeTruthy();
  });

  it("lists changed files and shows a file's diff", async () => {
    const fileDiff = vi.fn().mockResolvedValue({ diff: "@@ -1 +1 @@\n-old\n+new", truncated: false });
    install({ changes: vi.fn().mockResolvedValue(changes), fileDiff });
    render(<ReviewView />);
    fireEvent.click(await screen.findByText("src/a.ts"));
    expect(await screen.findByText("+new")).toBeTruthy();
    expect(fileDiff).toHaveBeenCalledWith("C:/work/app", "src/a.ts", false);
    fireEvent.click(screen.getByText("notes.txt"));
    await waitFor(() => expect(fileDiff).toHaveBeenCalledWith("C:/work/app", "notes.txt", true));
  });

  it("says plainly when nothing has changed", async () => {
    install({ changes: vi.fn().mockResolvedValue([]), fileDiff: vi.fn() });
    render(<ReviewView />);
    expect(await screen.findByText("No uncommitted changes.")).toBeTruthy();
    expect((screen.getByText("Review all changes with AI") as HTMLButtonElement).disabled).toBe(true);
  });

  it("reviews with a plain read-only chat turn and shows the streamed answer with its caveat", async () => {
    install({
      changes: vi.fn().mockResolvedValue(changes),
      fileDiff: vi.fn().mockResolvedValue({ diff: "+risky()", truncated: false }),
    });
    streamChat.mockImplementation((opts: any) => {
      opts.onEvent({ type: "message", content: "One **bug** found." });
      opts.onDone();
      return () => {};
    });
    render(<ReviewView />);
    await screen.findByText("src/a.ts");
    fireEvent.click(screen.getByText("Review all changes with AI"));
    expect(await screen.findByText("bug")).toBeTruthy();
    const opts = streamChat.mock.calls[0][0];
    expect(opts.mode).toBe("chat");
    expect(opts.modeFlags).toEqual({});
    expect(opts.model).toBe("qwen3:14b");
    expect(opts.messages[0].content).toContain("+risky()");
    expect(screen.getByText(/did not run the code or tests/)).toBeTruthy();
  });

  it("shows a failed review as an error, not as a result", async () => {
    install({ changes: vi.fn().mockResolvedValue(changes), fileDiff: vi.fn().mockResolvedValue({ diff: "+x", truncated: false }) });
    streamChat.mockImplementation((opts: any) => { opts.onError(new Error("No model selected.")); return () => {}; });
    render(<ReviewView />);
    await screen.findByText("src/a.ts");
    fireEvent.click(screen.getByText("Review all changes with AI"));
    expect((await screen.findByRole("alert")).textContent).toContain("No model selected.");
  });

  it("keeps the pull request list one tab away", async () => {
    install({ changes: vi.fn().mockResolvedValue([]), fileDiff: vi.fn() });
    render(<ReviewView />);
    fireEvent.click(screen.getByRole("tab", { name: "Pull requests" }));
    expect(await screen.findByText("PR LIST")).toBeTruthy();
  });
});
