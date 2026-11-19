// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { store } = vi.hoisted(() => ({ store: {
  featureFlags: null as Record<string, boolean> | null,
  studioKind: "prototype",
  setStudioKind: vi.fn(), setActiveSession: vi.fn(), activeSession: vi.fn(() => null),
  setActiveTab: vi.fn(), setCwd: vi.fn(),
} }));
vi.mock("../../lib/store", () => ({ useStore: (select?: (s: typeof store) => unknown) => (select ? select(store) : store) }));
vi.mock("../../lib/desktop", () => ({ desktop: () => null, isDesktop: () => false }));
vi.mock("../chat/ConversationPane", () => ({ ConversationPane: () => <div /> }));
vi.mock("../layout/InputBar", () => ({ InputBar: () => <div /> }));
vi.mock("../dev/CadWorkspacePanel", () => ({ CadWorkspacePanel: () => <div /> }));
vi.mock("../dev/PrintWorkflowPanel", () => ({ PrintWorkflowPanel: () => <div /> }));
vi.mock("./BrowserView", () => ({ BrowserView: () => <div /> }));
vi.mock("../sidebar/SessionList", () => ({ SessionList: () => <div /> }));
vi.mock("../chat/MessageOutputs", () => ({ MessageOutputs: () => <div /> }));

import { StudioView } from "./StudioView";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Studio tool selector", () => {
  it("uses the same selected-state button-group semantics as Routines", () => {
    render(<StudioView />);
    const group = screen.getByRole("group", { name: "Studio tools" });
    const create = screen.getByRole("button", { name: "Create" });
    const openDesign = screen.getByRole("button", { name: "Open Design" });
    expect(group.contains(create)).toBe(true);
    expect(create.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(openDesign);
    expect(openDesign.getAttribute("aria-pressed")).toBe("true");
    expect(create.getAttribute("aria-pressed")).toBe("false");
  });
});
