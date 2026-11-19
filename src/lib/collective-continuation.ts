import type { ChatMessage, Task } from "../types/memex";

export interface CollectiveDebateContinuation {
  parentCoordinationId: string;
  /** The optional question following the user's debate command. */
  focus?: string;
}

/**
 * This is deliberately an explicit command, not an intent classifier.  A later
 * Collective message that merely discusses a debate is still a new request;
 * "debate it out" asks the coordinator to re-enter the completed matrix.
 */
export function debateFocusFromPrompt(prompt: string): string | undefined | null {
  const value = prompt.trim();
  const match = value.match(/^\s*(?:let(?:'s| us)\s+)?debate(?:\s+(?:it|this))?(?:\s+out)?\b\s*(?:[—:-]\s*)?(.*)$/i);
  if (!match) return null;
  const remainder = match[1].trim();
  return remainder || undefined;
}

function coordinationIdFromEvent(message: ChatMessage): string | null {
  for (const event of [...message.events].reverse()) {
    if (event.data?.debate === true) continue;
    const value = event.data?.coordination_id ?? event.data?.run_id;
    if (typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
  }
  return null;
}

/**
 * Prefer the ID attached to the actual assistant turn.  The task-board fallback
 * is only for conversations created before the stream began recording it.
 */
export function findPriorCollectiveRun(
  messages: ChatMessage[],
  tasks: Task[] = [],
  sessionId?: string,
): string | null {
  const prior = [...messages].reverse().find((message) =>
    message.role === "assistant" && message.mode === "swarm",
  );
  if (!prior) return null;

  const eventId = coordinationIdFromEvent(prior);
  if (eventId) return eventId;
  const userIndex = messages.indexOf(prior) - 1;
  const originatingPrompt = messages[userIndex]?.role === "user" ? messages[userIndex].content : "";
  if (!originatingPrompt) return null;
  const task = tasks.find((candidate) =>
    candidate.session_id === sessionId &&
    candidate.status === "completed" &&
    candidate.scope !== "debate" &&
    (candidate.prompt === originatingPrompt || candidate.title === originatingPrompt),
  );
  return task?.coordination_id ?? null;
}

export function collectiveDebateContinuation(
  prompt: string,
  messages: ChatMessage[],
  tasks: Task[] = [],
  sessionId?: string,
): CollectiveDebateContinuation | null {
  const focus = debateFocusFromPrompt(prompt);
  if (focus === null) return null;
  const parentCoordinationId = findPriorCollectiveRun(messages, tasks, sessionId);
  if (!parentCoordinationId) return null;
  return { parentCoordinationId, ...(focus ? { focus } : {}) };
}
