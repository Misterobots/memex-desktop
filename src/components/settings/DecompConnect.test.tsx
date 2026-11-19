// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DecompConnect } from "./DecompConnect";
import { useStore } from "../../lib/store";

vi.mock("../dev/TerminalPane", () => ({ TerminalPane: ({ initialCommand }: { initialCommand: string }) => <div data-testid="account-terminal">{initialCommand}</div> }));
const route = { runStyle: "multi", engines: { local: { kind: "ollama", label: "Local Ollama", baseUrl: "http://localhost:11434" } }, routing: { code: { engine: "local", model: "qwen3-coder:30b" } } };
let bridge: { routing: { get: ReturnType<typeof vi.fn>; onChange: ReturnType<typeof vi.fn> }; decomp: Record<string, ReturnType<typeof vi.fn>> };
beforeEach(() => {
  useStore.setState({ codeEnabled: true, featureFlags: null });
  bridge = { routing: { get: vi.fn().mockResolvedValue({ routing: route, errors: [] }), onChange: vi.fn(() => vi.fn()) }, decomp: {
    status: vi.fn().mockResolvedValue({ status: "ok", runtime: "wsl", agents: [
      { id: "claude", name: "Claude Code", installed: true, authenticated: false },
      { id: "codex", name: "Codex", installed: true, authenticated: true },
      { id: "antigravity", name: "Antigravity", installed: false, authenticated: null },
    ] }),
    useMemexModel: vi.fn().mockResolvedValue({ status: "ok", output: "Model saved. Existing sessions keep their model." }),
    loginCommand: vi.fn().mockResolvedValue("wsl.exe -d decomp-wtf --exec codex login"),
    installAgent: vi.fn().mockResolvedValue({ status: "ok", output: "Installation started.", job: "job1" }),
    installJob: vi.fn().mockResolvedValue({ status: "ok", output: "Agent installed.", finished: true }),
    open: vi.fn().mockResolvedValue({ status: "ok", output: "Opened Decomp." }),
    connect: vi.fn(),
  } };
  window.memex = bridge as never;
});
afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("Decomp model and account settings", () => {
  it("updates the preview when a model assignment changes while Settings remains open", async () => {
    render(<DecompConnect />);
    await screen.findByText("qwen3-coder:30b");
    bridge.routing.get.mockResolvedValue({ routing: { ...route, routing: { code: { engine: "local", model: "new-model" } } }, errors: [] });
    await act(async () => { bridge.routing.onChange.mock.calls[0]![0](); });
    expect(await screen.findByText("new-model")).toBeTruthy();
  });

  it("explains the Code prerequisite instead of navigating to a gated screen", async () => {
    useStore.setState({ codeEnabled: false, activeTab: "settings" });
    render(<DecompConnect />);
    fireEvent.click(screen.getByRole("button", { name: "Open Decomp setup" }));
    expect(await screen.findByText(/Enable the Code workspace/)).toBeTruthy();
    expect(useStore.getState().activeTab).toBe("settings");
  });
  it("previews the model and source before an explicit save; reports saved configuration separately from starting an agent", async () => {
    render(<DecompConnect />);
    expect(await screen.findByText("qwen3-coder:30b")).toBeTruthy();
    expect(screen.getByText("Local Ollama · Code assignment")).toBeTruthy();
    expect(bridge.decomp.useMemexModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save current model to Decomp" }));
    expect(await screen.findByText("Model saved. Existing sessions keep their model.")).toBeTruthy();
    expect(bridge.decomp.useMemexModel).toHaveBeenCalledTimes(1);
    expect(bridge.decomp.status).toHaveBeenCalled();
  });

  it("shows a stale saved model and the update action", async () => {
    bridge.decomp.status.mockResolvedValue({ status: "ok", savedModel: { model: "old-model", baseUrl: "http://localhost:11434/v1" }, agents: [] });
    render(<DecompConnect />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(await screen.findByText(/Memex's assignment has changed/)).toBeTruthy();
  });

  it("offers the same guided setup recovery when local saving detects a missing install", async () => {
    bridge.decomp.useMemexModel.mockResolvedValue({ status: "missing", output: "Decomp isn't installed." });
    render(<DecompConnect />);
    await screen.findByText("qwen3-coder:30b");
    fireEvent.click(screen.getByRole("button", { name: "Save current model to Decomp" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set up Decomp" }));
    expect(useStore.getState().activeTab).toBe("dev");
    expect(useStore.getState().sidePanelTabs.some((tab) => tab.type === "decomp")).toBe(true);
  });

  it("opens provider sign-in in the embedded terminal and refreshes after closing", async () => {
    render(<DecompConnect />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await screen.findByText("Signed in");
    const row = screen.getByText("Codex").parentElement!.parentElement!;
    fireEvent.click(within(row).getByRole("button", { name: "Manage sign-in" }));
    expect(await screen.findByTestId("account-terminal")).toBeTruthy();
    expect(bridge.decomp.loginCommand).toHaveBeenCalledWith("codex");
    fireEvent.click(screen.getByRole("button", { name: "Close sign-in and refresh" }));
    await waitFor(() => expect(bridge.decomp.status).toHaveBeenCalledTimes(2));
  });

  it("polls native agent installation to completion", async () => {
    render(<DecompConnect />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await screen.findByText("Agent not installed");
    fireEvent.click(screen.getByRole("button", { name: "Install Antigravity" }));
    await waitFor(() => expect(bridge.decomp.installJob).toHaveBeenCalledWith("job1"));
    expect(bridge.decomp.installAgent).toHaveBeenCalledWith("antigravity");
  });

  it("blocks local saving when routing is invalid", async () => {
    bridge.routing.get.mockResolvedValue({ routing: route, errors: [{ message: "Unknown engine" }] });
    render(<DecompConnect />);
    await screen.findByText("Unknown engine");
    expect((screen.getByRole("button", { name: "Save current model to Decomp" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
