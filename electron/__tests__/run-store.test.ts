import { afterEach, describe, expect, it, vi } from "vitest";
import { RunStore } from "../run-store";
const files = new Map<string, string>();
vi.mock("fs", () => ({
  existsSync: (path: string) => files.has(path),
  readFileSync: (path: string) => files.get(path) ?? "",
  appendFileSync: (path: string, data: string) => files.set(path, `${files.get(path) ?? ""}${data}`),
}));
vi.mock("path", () => ({ join: (...parts: string[]) => parts.join("/") }));
vi.mock("crypto", () => ({ randomUUID: () => `run-${files.get("C:/test/runs.jsonl")?.length ?? 0}` }));
afterEach(() => files.clear());
describe("run journal recovery", () => {
  it("folds terminal patches after reopen and tolerates a truncated tail", () => {
    const root = "C:/test";
    const store = new RunStore(root);
    const ids = ["done", "error", "cancelled"].map((status) => {
      const run = store.startRun({ sessionId: "s", mode: "chat", model: "qwen3:14b", profile: "local", message: status });
      store.endRun(run.id, status as "done" | "error" | "cancelled");
      return run.id;
    });
    files.set(`${root}/runs.jsonl`, `${files.get(`${root}/runs.jsonl`)}{\"id\":\"unfinished`);
    const recovered = new RunStore(root).getRecentRuns();
    expect(recovered.map((run) => run.status)).toEqual(["cancelled", "error", "done"]);
    expect(recovered.every((run) => Boolean(run.endedAt))).toBe(true);
    expect(recovered.map((run) => run.id)).toEqual(ids.reverse());
  });
});
