import { describe, expect, it } from "vitest";
import { installDialog } from "../install-approval";

describe("install request form", () => {
  it("lists every field and offers only approve or reject, defaulting to reject", () => {
    const d = installDialog({
      name: "hactool", purpose: "Decrypt the NSO", project_relevance: "Needed to read main",
      source: "github.com/SciresM/hactool", command: "apk add hactool",
    });
    expect(d.message).toContain("hactool");
    for (const label of ["Tool:", "Intended use:", "How it applies to the project:", "Source:", "Command:"]) expect(d.detail).toContain(label);
    expect(d.detail).toContain("github.com/SciresM/hactool");
    expect(d.buttons).toEqual(["Approve install", "Reject"]);
    expect(d.defaultId).toBe(1);
    expect(d.cancelId).toBe(1);
  });

  it("says plainly when the agent left a field empty", () => {
    expect(installDialog({ name: "x" }).detail).toContain("Source:\n    (not given)");
  });
});
