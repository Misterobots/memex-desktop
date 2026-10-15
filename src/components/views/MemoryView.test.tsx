// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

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

function reply(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function mount(health: unknown) {
  apiFetch.mockImplementation(async (url?: string) => {
    if ((url ?? "").endsWith("/health")) return reply(health);
    if ((url ?? "").endsWith("/v1/memories/stats")) return reply(stats);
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
});
