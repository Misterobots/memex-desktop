import { describe, expect, it } from "vitest";
import { codeContinuationContext, isCodeContinuationPrompt } from "./code-continuation";

describe("Code continuation context", () => {
  it.each(["continue", "Continue.", "please resume", "pick it back up", "let's continue"])("recognizes short continuation prompt %s", (prompt) => {
    expect(isCodeContinuationPrompt(prompt)).toBe(true);
  });

  it("does not treat a new instruction as a short continuation", () => {
    expect(isCodeContinuationPrompt("Continue by changing the parser and running tests" )).toBe(false);
  });

  it("restores tool arguments, results, worker status and errors without model thinking", () => {
    const context = codeContinuationContext([
      { type: "status", content: "Inspecting the workspace" },
      { type: "status", content: "The runtime is still waiting for the model" },
      { type: "status", content: "private generated reasoning", data: { type: "generation_delta", channel: "thinking", text: "private generated reasoning" } },
      { type: "tool_call_start", content: "Using tool: list_directory", data: { type: "tool_start", tool_name: "list_directory", tool_call_id: "call-1", tool_input: { path: "src" } } },
      { type: "status", content: "Coordinator updated the worker plan." },
      { type: "tool_call_result", content: "index.ts\nApp.tsx", data: { type: "tool_result", tool_name: "list_directory", tool_call_id: "call-1", tool_output: "index.ts\nApp.tsx" } },
      { type: "agent_event", content: "Verifier completed", data: { type: "agent_event", worker_id: "worker-1", pioneer_name: "Turing", status: "completed" } },
      { type: "log", content: "Error: Approval approve failed (404)", data: { type: "error" } },
    ]);

    expect(context).toContain('TOOL CALL list_directory (call-1)');
    expect(context).toContain('"path": "src"');
    expect(context).toContain("TOOL RESULT list_directory (call-1)");
    expect(context).toContain("index.ts");
    expect(context).toContain("WORKER Turing completed");
    expect(context).toContain("ERROR: Error: Approval approve failed (404)");
    expect(context).not.toContain("private generated reasoning");
    expect(context).not.toContain("still waiting");
  });

  it("bounds restored output while retaining an omission marker", () => {
    const context = codeContinuationContext([
      { type: "tool_call_result", content: "x".repeat(40_000), data: { type: "tool_result", tool_name: "read_file", tool_output: "x".repeat(40_000) } },
    ]);
    expect(context.length).toBeLessThanOrEqual(12_000);
    expect(context).toContain("characters omitted from continuation context");
  });
});
