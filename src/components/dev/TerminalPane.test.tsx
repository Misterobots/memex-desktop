// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TerminalPane } from "./TerminalPane";

vi.mock("xterm", () => ({
  Terminal: class {
    write = vi.fn();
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
