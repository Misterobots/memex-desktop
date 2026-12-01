import { describe, expect, it } from "vitest";
import { existingTerminalPid, TerminalTranscript } from "../terminal-session";

describe("existingTerminalPid", () => {
  it("bounds retained output while keeping a monotonic replay boundary", () => {
    const transcript = new TerminalTranscript(8);
    expect(transcript.append("12345")).toBe(1);
    const before = transcript.snapshot();
    expect(transcript.append("67890")).toBe(2);
    expect(before).toEqual({ replay: "12345", sequence: 1 });
    expect(transcript.snapshot()).toEqual({ replay: "34567890", sequence: 2 });
  });
  it("returns the existing process identity instead of replacing a mounted terminal", () => {
    const processes = new Map([["code-terminal", { pid: 4200 }]]);
    expect(existingTerminalPid(processes, "code-terminal")).toBe(4200);
    expect(existingTerminalPid(processes, "other-terminal")).toBeUndefined();
  });
});
