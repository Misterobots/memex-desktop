// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AddModel } from "./AddModel";

let bridge: any;
let progress: (p: any) => void;
const lanes = [
  { id: "stale", kind: "ollama", label: "Stopped", baseUrl: "http://localhost:11434" },
  { id: "empty", kind: "ollama", label: "Empty local", baseUrl: "http://127.0.0.1:49153" },
];
beforeEach(() => {
  bridge = { engines: {
    list: vi.fn().mockResolvedValue(lanes),
    models: vi.fn().mockResolvedValue([]),
    status: vi.fn().mockResolvedValue({ engines: lanes.map((l) => ({ ...l, allowed: true, reachable: l.id === "empty" })) }),
    pull: vi.fn().mockResolvedValue({ ok: true }),
    onProgress: vi.fn((cb) => { progress = cb; return vi.fn(); }),
  } };
  window.memex = bridge;
});
afterEach(() => { cleanup(); delete (window as any).memex; });

it("chooses a reachable empty engine rather than a stopped first entry", async () => {
  render(<AddModel />);
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("empty"));
  fireEvent.change(screen.getByLabelText("Model tag"), { target: { value: "Agen/gemma-4-26B-A4B-it-uncensored-heretic" } });
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await screen.findByText(/is now on Empty local/);
  expect(bridge.engines.pull).toHaveBeenCalledWith(expect.objectContaining({ id: "empty", model: "Agen/gemma-4-26B-A4B-it-uncensored-heretic" }));
  expect(bridge.engines.models).not.toHaveBeenCalled();
});

it("preserves a manual choice while discovery finishes", async () => {
  let resolve!: (value: unknown) => void;
  bridge.engines.status.mockImplementation(() => new Promise((r) => { resolve = r; }));
  render(<AddModel />);
  const select = await screen.findByRole("combobox");
  fireEvent.change(select, { target: { value: "stale" } });
  await act(async () => resolve({ engines: [{ id: "empty", allowed: true, reachable: true }] }));
  expect((select as HTMLSelectElement).value).toBe("stale");
});

it("does not default to a reachable engine denied by host policy", async () => {
  bridge.engines.status.mockResolvedValue({ engines: [
    { id: "stale", allowed: false, reachable: true },
    { id: "empty", allowed: true, reachable: true },
  ] });
  render(<AddModel />);
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("empty"));
});

it("shows progress, then an IPC rejection and re-enables retry", async () => {
  let reject!: (error: Error) => void;
  bridge.engines.pull.mockImplementation(() => new Promise((_, r) => { reject = r; }));
  render(<AddModel />);
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("empty"));
  fireEvent.change(screen.getByLabelText("Model tag"), { target: { value: "a:1" } });
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  const jobId = bridge.engines.pull.mock.calls[0][0].jobId;
  act(() => progress({ jobId, status: "pulling", completed: 5, total: 10 }));
  expect(screen.getByRole("status").textContent).toContain("50%");
  await act(async () => reject(new Error("IPC disconnected")));
  expect(screen.getByText(/IPC disconnected/).textContent).toContain("http://127.0.0.1:49153");
  expect((screen.getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled).toBe(false);
});
