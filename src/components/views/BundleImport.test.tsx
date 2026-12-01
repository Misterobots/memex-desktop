// @vitest-environment jsdom
/** A5: importing a .memexteam previews first, and bundled skills are approved before install. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ exportBundle: vi.fn(), previewBundle: vi.fn(), installBundle: vi.fn() }));
vi.mock("../../lib/specs-api", () => api);
const bridge = vi.hoisted(() => ({ current: null as null | { bundles: { approveSkills: ReturnType<typeof vi.fn> } } }));
vi.mock("../../lib/desktop", () => ({ desktop: () => bridge.current }));

import { BundleImport } from "./BundleImport";

const PLAN = { team: "user:careful-team", team_id: "careful-team", agents: ["careful"], issues: [], replaces: [],
  requires_modules: ["core>=1"], skills: [{ name: "tdd", sha256: "a".repeat(64) }], skills_root: "C:/data/harness-data/bundle-skills/careful-team" };

function choose() {
  const file = new File([new Uint8Array([80, 75, 3, 4])], "careful.memexteam");
  fireEvent.change(screen.getByLabelText("Team bundle file"), { target: { files: [file] } });
}

beforeEach(() => { Object.values(api).forEach((f) => f.mockReset()); bridge.current = { bundles: { approveSkills: vi.fn().mockResolvedValue(true) } }; });
afterEach(cleanup);

describe("BundleImport", () => {
  it("can't install until the skills are approved, then records the approval and installs", async () => {
    api.previewBundle.mockResolvedValue({ ok: true, value: PLAN });
    api.installBundle.mockResolvedValue({ ok: true, value: { team: "user:careful-team", agents: ["user:careful"], skills: [] } });
    const onInstalled = vi.fn();
    render(<BundleImport onInstalled={onInstalled} />);
    choose();
    const button = await screen.findByText("Approve skills and import");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button);
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith("user:careful-team"));
    expect(bridge.current!.bundles.approveSkills).toHaveBeenCalledWith(PLAN.skills_root);
    expect(api.installBundle.mock.calls[0]![1]).toEqual(["a".repeat(64)]);
  });

  it("shows a tampered bundle's problems and offers no install", async () => {
    api.previewBundle.mockResolvedValue({ ok: false, issues: ["agents/careful.yaml: hash does not match the manifest"] });
    render(<BundleImport onInstalled={() => {}} />);
    choose();
    expect((await screen.findByRole("alert")).textContent).toContain("hash does not match");
    expect(screen.queryByText(/import$/i)).toBeNull();
  });

  it("outside the desktop app, bundled skills can't be approved, so nothing installs", async () => {
    bridge.current = null;
    api.previewBundle.mockResolvedValue({ ok: true, value: PLAN });
    render(<BundleImport onInstalled={() => {}} />);
    choose();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByText("Approve skills and import"));
    expect((await screen.findByRole("alert")).textContent).toContain("only be approved in Memex Desktop");
    expect(api.installBundle).not.toHaveBeenCalled();
  });
});
