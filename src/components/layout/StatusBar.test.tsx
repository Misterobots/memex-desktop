// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { StatusBar } from "./StatusBar";
import { useStore } from "../../lib/store";
import { effectiveRuntimeStatus } from "../../lib/runtime-health";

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
