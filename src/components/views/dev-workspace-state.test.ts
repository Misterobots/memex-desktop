// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { readWorkspaceView, saveWorkspaceView } from "./dev-workspace-state";
import { renderedSideWidth, sideWidthForPointer } from "./dev-layout";
beforeEach(() => localStorage.clear());
describe("project view restoration", () => {
  it("restores each project independently and remembers explicit close", () => {
    saveWorkspaceView("C:/one", { primary: "editor", openFile: "C:/one/app.ts" });
    saveWorkspaceView("C:/two", { primary: "tasks", openFile: "C:/two/app.ts" });
    expect(readWorkspaceView("C:/one")).toEqual({ primary: "editor", openFile: "C:/one/app.ts" });
    expect(readWorkspaceView("C:/two").primary).toBe("tasks");
    saveWorkspaceView("C:/one", { primary: "chat", openFile: null });
    expect(readWorkspaceView("C:/one").openFile).toBeNull();
  });
  it("rejects malformed data and paths outside the owning project", () => {
    for (const openFile of ["C:/one-other/file", "C:/one/../two/file"]) {
      saveWorkspaceView("C:/one", { primary: "editor", openFile });
      expect(readWorkspaceView("C:/one")).toEqual({ primary: "chat", openFile: null });
    }
    localStorage.setItem("memex.code-view.v1:C:/one", "broken");
    expect(readWorkspaceView("C:/one").primary).toBe("chat");
  });
});
describe("container-aware side panel", () => {
  it("fits a narrow container and restores the unchanged preference when enlarged", () => {
    const preferred = 600;
    expect(renderedSideWidth(preferred, 652)).toBe(332);
    expect(renderedSideWidth(preferred, 1200)).toBe(600);
    expect(renderedSideWidth(preferred, 200)).toBe(0);
  });
  it("resizes from the container right edge with shared preference bounds", () => {
    expect(sideWidthForPointer(850, 1200)).toBe(350);
    expect(sideWidthForPointer(1300, 1200)).toBe(200);
    expect(sideWidthForPointer(100, 1200)).toBe(720);
  });
});
