import { describe, expect, it, vi } from "vitest";
import { recoverTerminalRuns } from "../run-recovery";
import type { RunEvent, RunRecord, Session } from "../../types/memex";

const session: Session = { id: "s", title: "Recovery", experience: "code", createdAt: 1, messages: [{ id: "a", role: "assistant", mode: "chat", timestamp: 1, runId: "r", content: "", events: [{ type: "status", content: "Waiting", data: { type: "stream_started" } }] }] };
const run = { id: "r", sessionId: "s", status: "done", startedAt: "2026-10-25T13:34:17Z", endedAt: "2026-10-25T13:35:09Z" } as RunRecord;
const journal = [{ type: "message_chunk", payload: { content: "# Headings" } }, { type: "done", payload: { status: "done" } }].map((event, seq) => ({ ...event, runId: "r", seq, ts: run.endedAt! })) as RunEvent[];
describe("terminal response recovery", () => {
  it("restores missing response tokens in the visible timeline as well as message content", async () => {
    const partial = { ...session, messages: [{ ...session.messages[0], content: "# Head", events: [{ type: "message" as const, content: "# Head" }] }] };
    const [recovered] = await recoverTerminalRuns([partial], [run], async () => journal);
    expect(recovered.messages[0].events.filter((event) => event.type === "message").map((event) => event.content).join("")).toBe("# Headings");
  });
  it("restores the completed reply and terminal signal without invoking runtime work", async () => {
    const read = vi.fn().mockResolvedValue(journal);
    const [recovered] = await recoverTerminalRuns([session], [run], read);
    expect(recovered.messages[0].content).toBe("# Headings");
    expect(recovered.messages[0].events.at(-1)?.data?.type).toBe("stream_complete");
    const [again] = await recoverTerminalRuns([recovered], [run], read);
    expect(again).toBe(recovered);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("does not recover a running run or a different conversation's run", async () => {
    const read = vi.fn();
    expect(await recoverTerminalRuns([session], [{ ...run, status: "running" }], read)).toEqual([session]);
    expect(await recoverTerminalRuns([session], [{ ...run, sessionId: "other" }], read)).toEqual([session]);
    expect(read).not.toHaveBeenCalled();
  });
  it("preserves divergent local edits and distinguishes cancellation", async () => {
    const edited = { ...session, messages: [{ ...session.messages[0], content: "Edited locally" }] };
    const [recovered] = await recoverTerminalRuns([edited], [{ ...run, status: "cancelled" }], async () => journal);
    expect(recovered.messages[0].content).toBe("Edited locally");
    expect(recovered.messages[0].events.at(-1)?.data?.type).toBe("cancelled");
  });
});
