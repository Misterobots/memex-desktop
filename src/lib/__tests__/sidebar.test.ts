// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../store";
import { SIDEBAR_OVERLAY_EVENT, toggleSidebarForLayout } from "../sidebar";
import { SLASH_COMMANDS } from "../../components/layout/InputBar";

const setWidth = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
afterEach(() => { setWidth(1024); useStore.setState({ sidebarOpen: true }); });

describe("sidebar toggling", () => {
  it("wide: flips the saved preference", () => {
    setWidth(1280);
    toggleSidebarForLayout();
    expect(useStore.getState().sidebarOpen).toBe(false);
  });

  it("narrow: signals the overlay and leaves the saved preference alone", () => {
    setWidth(600);
    const seen = vi.fn();
    window.addEventListener(SIDEBAR_OVERLAY_EVENT, seen);
    toggleSidebarForLayout();
    window.removeEventListener(SIDEBAR_OVERLAY_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(useStore.getState().sidebarOpen).toBe(true);
  });
});

describe("skills & plugins entry points", () => {
  it("/skills navigates instead of inserting text", () => {
    const cmd = SLASH_COMMANDS.find((c) => c.cmd === "/skills");
    expect(cmd?.navigateTo).toBe("skills");
  });
});
