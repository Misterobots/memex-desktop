// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StatusBar } from "./StatusBar";
import { UnifiedSidebar } from "./UnifiedSidebar";
import { SessionList } from "../sidebar/SessionList";
import { useStore } from "../../lib/store";

afterEach(() => {
  cleanup();
  (window as any).innerWidth = 1024;
  useStore.setState({ sidebarOpen: true, sessions: [] } as never);
});

describe("hover-gated actions are reachable without hover", () => {
  it("reveals session actions on focus-within and on coarse pointers, and they are tabbable and named", async () => {
    useStore.setState({ sessions: [{ id: "s1", title: "Quarterly plan", messages: [], experience: "chat", createdAt: Date.now(), updatedAt: Date.now() } as any] });
    render(<SessionList />);
    const pin = screen.getByRole("button", { name: /Pin conversation: Quarterly plan/ });
    const wrapper = pin.parentElement!;
    expect(wrapper.className).toContain("group-focus-within:opacity-100");
    expect(wrapper.className).toContain("touch-reveal");
    const user = userEvent.setup();
    screen.getByText("Quarterly plan").closest("button")!.focus();
    await user.tab(); // the first row action is the next tab stop
    expect(document.activeElement).toBe(pin);
  });
});

describe("narrow-width navigation", () => {
  it("keeps a labelled toggle that opens and closes the sidebar overlay", () => {
    (window as any).innerWidth = 500;
    render(<><StatusBar /><UnifiedSidebar /></>);
    const toggle = screen.getByRole("button", { name: "Show sidebar" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("New chat")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Hide sidebar" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByText("New chat").length).toBeGreaterThan(0);
    act(() => { fireEvent.keyDown(document, { key: "Escape" }); });
    expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
    expect(screen.queryByText("New chat")).toBeNull();
  });
});
