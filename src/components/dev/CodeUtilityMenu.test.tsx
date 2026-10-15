// @vitest-environment jsdom
/**
 * Entry-point guard (B5 sighting, 2026-10-02, updated with C1): the agent builder must
 * be reachable from a visible control. It is now the sidebar's "Agents" entry, so the
 * More menu must not carry a second, differently named route to the same place.
 * (The old TabBar strip is dead code; AppShell mounts UnifiedSidebar.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CodeUtilityMenu } from "./CodeUtilityMenu";
import { UnifiedSidebar } from "../layout/UnifiedSidebar";
import { useStore } from "../../lib/store";

afterEach(() => { cleanup(); useStore.setState({ codeEnabled: false, shellMode: "chat", activeTab: "chat" }); });

describe("agent builder entry points", () => {
  it("the sidebar has a visible Agents entry", () => {
    useStore.setState({ codeEnabled: true, shellMode: "code", activeTab: "dev" });
    expect(render(<UnifiedSidebar />).container.innerHTML).toContain("Agents");
  });

  it("the More menu no longer duplicates it", () => {
    render(<CodeUtilityMenu onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByText("More"));
    expect(screen.queryByText("Loadout")).toBeNull();
    expect(screen.queryByText("Agents")).toBeNull();
  });

  it("the More menu still routes its own destinations", () => {
    const onNavigate = vi.fn();
    render(<CodeUtilityMenu onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText("More"));
    fireEvent.click(screen.getByText("Pull requests"));
    expect(onNavigate).toHaveBeenCalledWith("pulls");
  });
});
