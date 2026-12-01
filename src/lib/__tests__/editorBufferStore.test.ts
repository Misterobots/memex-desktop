// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEditorBuffer, clearEditorBuffers, getEditorBuffer, getEditorRecoveryError, setEditorBuffer } from "../editorBufferStore";

beforeEach(() => { localStorage.clear(); clearEditorBuffers(); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); clearEditorBuffers(); });

describe("editor recovery store", () => {
  it("recovers separate files and their baselines after a module restart", async () => {
    setEditorBuffer("C:/one/app.ts", { content: "draft one", original: "saved one" });
    setEditorBuffer("C:/two/app.ts", { content: "draft two", original: "saved two" });
    vi.resetModules();
    const fresh = await import("../editorBufferStore");
    expect(fresh.getEditorBuffer("C:\\one\\app.ts")).toEqual({ content: "draft one", original: "saved one" });
    expect(fresh.getEditorBuffer("C:/two/app.ts")).toEqual({ content: "draft two", original: "saved two" });
    expect(fresh.getEditorBuffer("C:/three/app.ts")).toBeUndefined();
  });

  it("removes recovery copies on save and explicit discard", () => {
    setEditorBuffer("/one", { content: "draft", original: "disk" });
    setEditorBuffer("/two", { content: "draft", original: "disk" });
    setEditorBuffer("/one", { content: "draft", original: "draft" });
    expect(clearEditorBuffer("/two")).toBe(true);
    clearEditorBuffers();
    expect(getEditorBuffer("/one")).toBeUndefined();
    expect(getEditorBuffer("/two")).toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  it("retains the latest in-memory edits and warns on quota failure", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    setEditorBuffer("/one", { content: "latest", original: "disk" });
    expect(getEditorBuffer("/one")?.content).toBe("latest");
    expect(getEditorRecoveryError("/one")).toContain("Latest edits could not");
  });

  it("does not claim discard succeeded when storage rejects removal", () => {
    setEditorBuffer("/one", { content: "draft", original: "disk" });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("denied"); });
    expect(clearEditorBuffer("/one")).toBe(false);
    expect(getEditorBuffer("/one")?.content).toBe("draft");
    expect(getEditorRecoveryError("/one")).toContain("Could not clear");
  });

  it("rejects malformed or incompatible recovery records without crashing", () => {
    localStorage.setItem("memex.editor-recovery.v1:%2Fone", '{"version":2,"content":17}');
    expect(getEditorBuffer("/one")).toBeUndefined();
    expect(getEditorRecoveryError("/one")).toContain("Could not read");
    setEditorBuffer("/one", { content: "disk", original: "disk" });
    expect(localStorage.getItem("memex.editor-recovery.v1:%2Fone")).toContain('"version":2');
  });
});
