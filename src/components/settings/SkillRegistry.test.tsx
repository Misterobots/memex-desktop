// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { bridge, storeState } = vi.hoisted(() => ({ bridge: {
  workspace: { getPolicy: vi.fn() },
  cwd: vi.fn(),
  skills: { isApproved: vi.fn(), listApprovals: vi.fn(), grant: vi.fn(), revoke: vi.fn(), scan: vi.fn() },
  fs: { readDir: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() },
  path: vi.fn(),
}, storeState: { cwd: "C:/workspace/project" as string | null, sessionId: "session-test" } }));
vi.mock("../../lib/desktop", () => ({ desktop: () => bridge, isDesktop: () => true }));
vi.mock("../../lib/store", () => ({ useStore: (selector: (state: unknown) => unknown) => selector({
  cwd: storeState.cwd,
  activeSession: () => storeState.sessionId ? ({ id: storeState.sessionId }) : null,
}) }));

import { SkillRegistry } from "./SkillRegistry";

beforeEach(() => {
  vi.clearAllMocks();
  storeState.cwd = "C:/workspace/project";
  storeState.sessionId = "session-test";
  bridge.workspace.getPolicy.mockResolvedValue({ roots: ["C:/workspace"], mode: "ask", allowShell: true, allowWrite: true });
  bridge.cwd.mockResolvedValue("C:/workspace/project");
  bridge.skills.isApproved.mockResolvedValue(false);
  bridge.skills.listApprovals.mockResolvedValue([]);
  bridge.skills.grant.mockResolvedValue(true);
  bridge.skills.scan.mockResolvedValue([]);
  bridge.path.mockResolvedValue("C:/Users/test");
});
afterEach(cleanup);

describe("SkillRegistry approval", () => {
  it("does not scan files when the panel mounts and reads only after explicit approval", async () => {
    const user = userEvent.setup();
    render(<SkillRegistry />);
    await screen.findByRole("button", { name: "Approve and scan skills" });
    expect(bridge.skills.scan).not.toHaveBeenCalled();
    expect(bridge.fs.readDir).not.toHaveBeenCalled();
    expect(bridge.fs.readFile).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Approve and scan skills" }));
    await waitFor(() => expect(bridge.skills.scan).toHaveBeenCalledTimes(1));
    expect(bridge.skills.grant).toHaveBeenCalledWith(expect.objectContaining({ scope: "session", projectPath: "C:/workspace/project" }));
    expect(bridge.fs.readDir).not.toHaveBeenCalled();
    expect(bridge.fs.readFile).not.toHaveBeenCalled();
  });

  it("checks prior approval without scanning and allows the user to revoke it", async () => {
    bridge.skills.isApproved.mockResolvedValue(true);
    const user = userEvent.setup();
    render(<SkillRegistry />);
    const scanButton = await screen.findByRole("button", { name: "Scan skills" });
    expect(bridge.skills.scan).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Revoke session approval" }));
    expect(bridge.skills.revoke).toHaveBeenCalledWith(expect.objectContaining({ scope: "session" }));
    expect(bridge.skills.scan).not.toHaveBeenCalled();
    expect(scanButton).toBeTruthy();
  });

  it("lists persisted approvals and can revoke a saved project scope", async () => {
    bridge.skills.listApprovals.mockResolvedValue([{ scope: "project", path: "C:/workspace/older-project" }]);
    const user = userEvent.setup();
    render(<SkillRegistry />);
    await screen.findByText("C:/workspace/older-project");
    await user.click(screen.getByRole("button", { name: "Revoke" }));
    expect(bridge.skills.revoke).toHaveBeenCalledWith({ scope: "project", projectPath: "C:/workspace/older-project" });
    expect(bridge.skills.scan).not.toHaveBeenCalled();
  });

  it("disables session approval when no conversation is active", async () => {
    storeState.sessionId = "";
    render(<SkillRegistry />);
    const selector = await screen.findByRole("combobox", { name: "Approval scope" });
    expect((screen.getByRole("option", { name: "Session" }) as HTMLOptionElement).disabled).toBe(true);
    expect(selector).toBeTruthy();
  });
});
