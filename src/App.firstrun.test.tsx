// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const bridge = vi.hoisted(() => ({
  getWizardDone: (async () => true) as () => Promise<boolean>,
  setWizardDone: (() => {}) as (...args: unknown[]) => unknown,
}));

vi.mock("./lib/desktop", () => ({
  isDesktop: () => true,
  desktop: () => ({
    config: { getWizardDone: () => bridge.getWizardDone(), setWizardDone: (...a: unknown[]) => bridge.setWizardDone(...a) },
    health: { onStatus: () => () => {}, getLast: async () => null },
    onQuickSubmit: () => {}, onOpenPath: () => {},
    runs: undefined,
  }),
}));
vi.mock("./lib/runtime-urls", () => ({ initRuntimeUrls: vi.fn(async () => {}) }));
vi.mock("./lib/conv-sync", () => ({ fetchRemoteSessions: vi.fn(async () => []) }));
vi.mock("./lib/run-recovery", () => ({ recoverTerminalRuns: vi.fn(async (s: unknown) => s) }));
vi.mock("./lib/memex-client", () => ({ checkHealth: vi.fn(async () => ({})) }));
vi.mock("./components/shared/SandboxSetup", () => ({ SandboxGate: () => null }));
vi.mock("./components/layout/AppShell", () => ({ AppShell: () => <div data-testid="app-shell">shell</div> }));
vi.mock("./components/onboarding/SetupWizard", () => ({
  SetupWizard: ({ onComplete, onSkip }: { onComplete: () => void; onSkip: () => void }) => (
    <div data-testid="wizard">
      <button onClick={onSkip}>Skip for now</button>
      <button onClick={onComplete}>Quick start</button>
    </div>
  ),
}));

import App from "./App";
import { useStore } from "./lib/store";

let setWizardDone: ReturnType<typeof vi.fn> & ((...args: unknown[]) => unknown);

beforeEach(() => {
  setWizardDone = vi.fn() as typeof setWizardDone;
  bridge.setWizardDone = setWizardDone;
  bridge.getWizardDone = async () => true;
  useStore.setState({ commandPaletteOpen: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("first run", () => {
  it("shows a splash, not a blank window, until startup state is known", async () => {
    let resolve!: (v: boolean) => void;
    bridge.getWizardDone = () => new Promise<boolean>((r) => { resolve = r; });
    const { container } = render(<App />);
    expect(screen.getByTestId("splash")).toBeTruthy();
    expect(container.innerHTML).not.toBe("");
    expect(screen.queryByTestId("app-shell")).toBeNull();
    await act(async () => { resolve(true); });
    await waitFor(() => expect(screen.getByTestId("app-shell")).toBeTruthy());
    expect(screen.queryByTestId("splash")).toBeNull();
  });

  it("offers Retry and Continue anyway when startup hangs", async () => {
    vi.useFakeTimers();
    bridge.getWizardDone = () => new Promise<boolean>(() => {});
    render(<App />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(async () => { vi.advanceTimersByTime(9000); });
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continue anyway" })); });
    expect(screen.getByTestId("app-shell")).toBeTruthy();
  });

  it("Skip for now persists completion and lands in the app", async () => {
    bridge.getWizardDone = async () => false;
    render(<App />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(setWizardDone).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("app-shell")).toBeTruthy();
    expect(screen.queryByTestId("wizard")).toBeNull();
  });

  it("Quick start persists completion and lands in the app", async () => {
    bridge.getWizardDone = async () => false;
    render(<App />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Quick start" }));
    expect(setWizardDone).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("app-shell")).toBeTruthy();
  });

  it("Ctrl+K and Cmd+K open and close the command palette", async () => {
    render(<App />);
    await screen.findByTestId("app-shell");
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
    fireEvent.keyDown(window, { key: "K", metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeTruthy();
  });
});
