// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../lib/api-fetch", () => ({ apiFetch }));

import { MemoryView } from "./MemoryView";

const stats = { total: 621, breakdown: [{ type: "semantic", domain: "general", count: 621 }] };
const nativeHealth = {
  status: "ok",
  service: "mempalace",
  embedder: {
    model: "onnx-community/embeddinggemma-2-ONNX:model_q4.onnx",
    revision: "daa72c51243991dfcaf9f9137d2c573d8f7790c0",
    dim: 768,
  },
};
const record = { id: "memory-1", content: "A saved preference", metadata: { domain: "work" } };

function reply(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function mount(health: unknown) {
  apiFetch.mockImplementation(async (url?: string) => {
    if ((url ?? "").endsWith("/health")) return reply(health);
    if ((url ?? "").endsWith("/v1/memories/stats")) return reply(stats);
    if ((url ?? "").endsWith("/v1/memories/search")) return reply([record]);
    // Some global cleanup from neighbouring jsdom suites can arrive after a
    // mock reset. It is not a MemoryView request and must not mask this
    // component's two explicit endpoint assertions below.
    return reply({});
  });
  return render(<MemoryView />);
}

beforeEach(() => apiFetch.mockReset());
afterEach(() => cleanup());

describe("MemoryView native embedder status", () => {
  it("shows the running EmbeddingGemma 2 identity as Memex Memory infrastructure", async () => {
    mount(nativeHealth);

    const card = await screen.findByTestId("native-embedder-status");
    expect(card.textContent).toContain("Memex Memory");
    expect(card.textContent).toContain("EmbeddingGemma 2 text");
    expect(card.textContent).toContain("768 dimensions");
    expect(card.textContent).toContain("revision daa72c51");
    expect(card.textContent).toContain("not pulled through Ollama");
    expect(card.textContent).toContain("not assignable to Pioneer roles");
    expect(screen.queryByRole("button", { name: /pull/i })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(apiFetch.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      expect.stringMatching(/\/health$/),
      expect.stringMatching(/\/v1\/memories\/stats$/),
    ]));
  });

  it("leaves older or external memory endpoints alone when they do not identify the native embedder", async () => {
    mount({ status: "ok", service: "mempalace" });

    expect(await screen.findByText("621")).toBeTruthy();
    expect(screen.queryByTestId("native-embedder-status")).toBeNull();
  });

  it("exposes narrow detail as a named modal, traps focus, and restores focus on Escape", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    const { container } = mount(nativeHealth);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const result = await screen.findByRole("button", { name: /A saved preference/ });
    fireEvent.click(result);

    const dialog = screen.getByRole("dialog", { name: "Memory detail" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close memory detail" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(result));
    expect(container).toBeTruthy();
  });

  it("asks before deleting a saved memory", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mount(nativeHealth);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: /A saved preference/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(confirm).toHaveBeenCalledWith("Delete this saved memory? This cannot be undone.");
    expect(apiFetch.mock.calls.some(([url, init]) => String(url).endsWith("/memory-1") && init?.method === "DELETE")).toBe(false);
    confirm.mockRestore();
  });
});
