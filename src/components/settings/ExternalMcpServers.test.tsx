// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { bridge, getStatus } = vi.hoisted(() => ({
  bridge: {
    config: { getActive: vi.fn() },
    harness: { status: vi.fn(), setExternalMcpServers: vi.fn() },
  },
  getStatus: vi.fn(),
}));
vi.mock("../../lib/desktop", () => ({ desktop: () => bridge }));
vi.mock("../../lib/mcp-api", () => ({ getExternalMcpStatus: getStatus }));

import { ExternalMcpServers } from "./ExternalMcpServers";

beforeEach(() => {
  vi.clearAllMocks();
  bridge.config.getActive.mockResolvedValue({ externalMcpServers: [] });
  bridge.harness.status.mockResolvedValue({ state: "running" });
  bridge.harness.setExternalMcpServers.mockImplementation(async servers => ({ servers, status: { state: "running" } }));
});
afterEach(cleanup);

describe("Skills & Plugins external MCP manager", () => {
  it("adds a stdio server, applies disable and remove changes", async () => {
    const user = userEvent.setup();
    render(<ExternalMcpServers />);
    await screen.findByText(/Requires the managed local runtime/);
    await user.type(screen.getByRole("textbox", { name: "MCP server name" }), "REA");
    await user.type(screen.getByRole("textbox", { name: "MCP executable" }), "node");
    await user.click(screen.getByRole("button", { name: "Add MCP server" }));

    await screen.findByText("REA");
    expect(bridge.harness.setExternalMcpServers).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: "rea", name: "REA", transport: "stdio", command: "node", args: [], enabled: true }),
    ]);

    await user.click(screen.getByRole("button", { name: "Disable" }));
    expect(bridge.harness.setExternalMcpServers).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: "rea", enabled: false }),
    ]);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(bridge.harness.setExternalMcpServers).toHaveBeenLastCalledWith([]);
  });

  it("shows connection status and server-reported errors", async () => {
    bridge.config.getActive.mockResolvedValue({ externalMcpServers: [
      { id: "rea", name: "REA", transport: "stdio", command: "node", args: [], enabled: true },
    ] });
    getStatus.mockResolvedValue({ servers: [{ id: "rea", name: "REA", enabled: true, connected: false, toolCount: 0, error: "Executable not found" }] });
    const user = userEvent.setup();
    render(<ExternalMcpServers />);
    await screen.findByText("REA");
    await user.click(screen.getByRole("button", { name: "Check connections" }));
    await waitFor(() => expect(screen.getByText("Executable not found")).toBeTruthy());
  });

  it("refreshes the runtime state while startup is in progress", async () => {
    vi.useFakeTimers();
    bridge.harness.status.mockReset()
      .mockResolvedValueOnce({ state: "starting" })
      .mockResolvedValueOnce({ state: "running" });
    render(<ExternalMcpServers />);

    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText(/Requires the managed local runtime \(starting\)/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText(/Requires the managed local runtime \(running\)/)).toBeTruthy();
    vi.useRealTimers();
  });

  it("cancels the startup status timer when the panel unmounts", async () => {
    vi.useFakeTimers();
    bridge.harness.status.mockReset().mockResolvedValue({ state: "starting" });
    const view = render(<ExternalMcpServers />);
    await act(async () => { await Promise.resolve(); });
    expect(bridge.harness.status).toHaveBeenCalledOnce();

    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(bridge.harness.status).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
