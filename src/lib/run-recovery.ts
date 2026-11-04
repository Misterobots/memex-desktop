import type { MessageEvent, RunEvent, RunRecord, Session } from "../types/memex";

/** Recover only a terminal, locally journaled run belonging to this conversation.
 * This never submits a request or replays a tool. */
export async function recoverTerminalRuns(
  sessions: Session[],
  runs: RunRecord[],
  getEvents: (id: string) => Promise<RunEvent[]>,
): Promise<Session[]> {
  const byId = new Map(runs.map((run) => [run.id, run]));
  return Promise.all(sessions.map(async (session) => {
    let changed = false;
    const messages = await Promise.all(session.messages.map(async (message) => {
      const run = message.runId ? byId.get(message.runId) : undefined;
      if (message.role !== "assistant" || !run || run.sessionId !== session.id || run.status === "running") return message;
      const events = message.events ?? [];
      if (events.some((event) => event.data?.type === "stream_complete" || event.data?.type === "cancelled")) return message;
      let journal: RunEvent[];
      try { journal = await getEvents(run.id); } catch { return message; }
      const text = journal.filter((event) => event.type === "message_chunk")
        .map((event) => event.payload as { content?: unknown; type?: string })
        .filter((payload) => payload?.type !== "thought" && typeof payload?.content === "string")
        .map((payload) => payload.content as string).join("");
      const at = Date.parse(run.endedAt ?? run.startedAt);
      const terminal: MessageEvent = run.status === "done"
        ? { type: "status", content: "Response stream ended.", receivedAt: at, data: { type: "stream_complete" } }
        : run.status === "cancelled"
          ? { type: "status", content: "Stopped. Partial output preserved.", receivedAt: at, data: { type: "cancelled" } }
          : { type: "log", content: "Error: This run ended with an error. Partial output preserved.", receivedAt: at, data: { type: "stream_complete" } };
      changed = true;
      // A divergent local edit wins over a journal reconstruction.
      const content = text && (!message.content || text.startsWith(message.content)) ? text : message.content;
      const rendered = events.filter((event) => event.type === "message" || event.type === "response").map((event) => event.content).join("");
      const missing: MessageEvent[] = content === text && rendered && text.startsWith(rendered) && rendered.length < text.length
        ? [{ type: "message", content: text.slice(rendered.length), receivedAt: at }] : [];
      return { ...message, content, events: [...events, ...missing, terminal] };
    }));
    return changed ? { ...session, messages } : session;
  }));
}
