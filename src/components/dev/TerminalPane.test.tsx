// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TerminalPane } from "./TerminalPane";

const { terminalWrite } = vi.hoisted(() => ({ terminalWrite: vi.fn() }));
vi.mock("xterm", () => ({
  Terminal: class {
    write = terminalWrite;
    open = vi.fn();
    loadAddon = vi.fn();
    dispose = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    cols = 120;
    rows = 36;
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit = vi.fn(); } }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

const create = vi.fn();
const kill = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  create.mockResolvedValue({ pid: 4200 });
  kill.mockResolvedValue(undefined);
  Object.defineProperty(window, "ResizeObserver", { configurable: true, value: class {
    observe() {}
    disconnect() {}
  } });
  window.memex = {
    isDesktop: true,
    pty: {
      create,
      write: vi.fn(),
      resize: vi.fn(),
      kill,
      onData: vi.fn(() => vi.fn()),
      onExit: vi.fn(() => vi.fn()),
    },
  } as never;
});
afterEach(cleanup);

describe("TerminalPane process ownership", () => {
  it("replays once, keeps live output across the snapshot boundary, and does not rerun a command", async () => {
    let connected!: (value: { pid: number; reattached: boolean; replay: string; sequence: number }) => void;
    create.mockImplementationOnce(() => new Promise(resolve => { connected = resolve; }));
    render(<TerminalPane id="retained" initialCommand="echo once" />);
    const onData = vi.mocked(window.memex!.pty.onData).mock.calls[0][1];
    act(() => { onData("old", 1); onData("new", 2); });
    await act(async () => connected({ pid: 4200, reattached: true, replay: "old", sequence: 1 }));
    expect(terminalWrite.mock.calls.filter(call => call[0] === "old")).toHaveLength(1);
    expect(terminalWrite.mock.calls.filter(call => call[0] === "new")).toHaveLength(1);
    expect(window.memex!.pty.write).not.toHaveBeenCalled();
    expect(screen.getByText("Process running")).toBeTruthy();
    expect(terminalWrite).toHaveBeenCalledWith(expect.stringContaining("reattached"));
  });
  it("starts the account command and stops its dedicated terminal when closed", async () => {
    const view = render(<TerminalPane id="decomp-login" initialCommand="codex login" stopOnUnmount />);
    await waitFor(() => expect(window.memex!.pty.write).toHaveBeenCalledWith("decomp-login", "codex login\r"));
    view.unmount();
    expect(kill).toHaveBeenCalledWith("decomp-login");
  });
  it("does not terminate a PTY when its view unmounts", async () => {
    const view = render(<TerminalPane id="code-terminal" cwd="C:/workspace" />);
    await waitFor(() => expect(create).toHaveBeenCalledWith("code-terminal", "C:/workspace"));

    view.unmount();

    expect(kill).not.toHaveBeenCalled();
  });

  it("terminates only after the user chooses Stop process", async () => {
    render(<TerminalPane id="code-terminal" />);
    const stop = await screen.findByRole("button", { name: "Stop process" });
    fireEvent.click(stop);

    expect(kill).toHaveBeenCalledWith("code-terminal");
  });
});
