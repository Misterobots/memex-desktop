// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StatusBar } from "./StatusBar";
import { useStore } from "../../lib/store";
import { describeHealth, effectiveRuntimeStatus } from "../../lib/runtime-health";

afterEach(() => {
  cleanup();
  useStore.setState({ streamingSessions: {}, connections: { agentRuntime: "checking", mempalace: "checking", ollama: "checking" } as never });
});

describe("effectiveRuntimeStatus", () => {
  it("treats an active stream as proof the runtime is reachable", () => {
    expect(effectiveRuntimeStatus("disconnected", { a: true })).toBe("connected");
    expect(effectiveRuntimeStatus("checking", { a: false, b: true })).toBe("connected");
  });
  it("keeps the probe result when nothing is streaming", () => {
    expect(effectiveRuntimeStatus("disconnected", { a: false })).toBe("disconnected");
    expect(effectiveRuntimeStatus("checking", {})).toBe("checking");
  });
});

describe("StatusBar runtime indicator", () => {
  it("does not say Runtime unavailable while a run is streaming", () => {
    useStore.setState({ connections: { agentRuntime: "disconnected", mempalace: "connected", ollama: "connected" } as never, streamingSessions: {} });
    const view = render(<StatusBar />);
    expect(screen.getByText("Runtime unavailable")).toBeTruthy();
    useStore.setState({ streamingSessions: { s1: true } });
    view.rerender(<StatusBar />);
    expect(screen.queryByText("Runtime unavailable")).toBeNull();
    expect(screen.getByText("Connected")).toBeTruthy();
  });
});

describe("describeHealth", () => {
  it("explains each service in plain words and only offers a fix for what is down", () => {
    const h = describeHealth({ agentRuntime: "connected", mempalace: "disconnected", ollama: "connected" }, {});
    expect(h.headline).toBe("Connected · limited");
    const memory = h.services.find((s) => s.id === "mempalace")!;
    expect(memory.label).toBe("Memory");
    expect(memory.fix).toMatch(/memory service/);
    expect(h.services.find((s) => s.id === "ollama")!.fix).toBe("");
  });
  it("reports an unreachable runtime as unable to answer, unless a stream proves otherwise", () => {
    const down = { agentRuntime: "disconnected", mempalace: "connected", ollama: "connected" } as const;
    expect(describeHealth(down, {}).headline).toBe("Runtime unavailable");
    expect(describeHealth(down, {}).explanation).toMatch(/can't answer/);
    expect(describeHealth(down, { s: true }).headline).toBe("Connected");
  });
});

describe("HealthPopover", () => {
  it("opens from the pill, explains what is degraded, and keeps raw identifiers under Details", () => {
    useStore.setState({ connections: { agentRuntime: "connected", mempalace: "disconnected", ollama: "connected" } as never, streamingSessions: {} });
    render(<StatusBar />);
    const pill = screen.getByRole("button", { name: /Connected · limited/ });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(pill);
    const dialog = screen.getByRole("dialog", { name: "Connection status" });
    expect(dialog.textContent).toContain("some optional services aren't available");
    expect(dialog.textContent).toContain("Not available. Memex still works, but won't remember across chats.");
    expect(dialog.textContent).toContain("runtime: connected · memory: disconnected · ollama: connected");
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("runs a fresh health check from Check again", async () => {
    const check = vi.fn().mockResolvedValue({});
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, health: { check } };
    useStore.setState({ connections: { agentRuntime: "disconnected", mempalace: "connected", ollama: "connected" } as never, streamingSessions: {} });
    render(<StatusBar />);
    fireEvent.click(screen.getByRole("button", { name: /Runtime unavailable/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    delete (window as unknown as { memex?: unknown }).memex;
  });
});
