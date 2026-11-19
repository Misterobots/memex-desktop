import { describe, expect, it } from "vitest";
import { coordinatorResumeText, isCoordinatorResumeRequest, mergePrefill } from "./composer-prefill";

describe("mergePrefill", () => {
  it("fills an empty composer and never overwrites typing", () => {
    expect(mergePrefill("", "hello")).toBe("hello");
    expect(mergePrefill("  \n", "hello")).toBe("hello");
    expect(mergePrefill("my draft", "hello")).toBe("my draft\n\nhello");
    expect(mergePrefill("my draft hello there", "hello")).toBe("my draft hello there");
  });
});

describe("coordinator resume text", () => {
  it("matches the whole message exactly", () => {
    expect(isCoordinatorResumeRequest(coordinatorResumeText("c-1"), "c-1")).toBe(true);
    expect(isCoordinatorResumeRequest(`  ${coordinatorResumeText("c-1")}  `, "c-1")).toBe(true);
  });
  it("also matches when it was appended as its own paragraph under typed text", () => {
    expect(isCoordinatorResumeRequest(`note to self\n\n${coordinatorResumeText("c-1")}`, "c-1")).toBe(true);
  });
  it("does not match other ids, partial lines, or missing ids", () => {
    expect(isCoordinatorResumeRequest(coordinatorResumeText("c-2"), "c-1")).toBe(false);
    expect(isCoordinatorResumeRequest(`please ${coordinatorResumeText("c-1")} now`, "c-1")).toBe(false);
    expect(isCoordinatorResumeRequest(coordinatorResumeText("c-1"), undefined)).toBe(false);
  });
});
