import { describe, expect, it } from "vitest";
import { existingTerminalPid } from "../terminal-session";

describe("existingTerminalPid", () => {
  it("returns the existing process identity instead of replacing a mounted terminal", () => {
    const processes = new Map([["code-terminal", { pid: 4200 }]]);
    expect(existingTerminalPid(processes, "code-terminal")).toBe(4200);
    expect(existingTerminalPid(processes, "other-terminal")).toBeUndefined();
  });
});
