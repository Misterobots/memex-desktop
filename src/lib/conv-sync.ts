/**
 * Conversation sync — resume sessions from the backend and push local changes.
 *
 * The backend (agent_runtime) persists full conversation objects in Postgres
 * keyed by (id, owner). Owner is the X-authentik-username header, injected by
 * the Electron main process. This gives session resume across a fresh install
 * and cross-device sync with any client signed in as the same user.
 */
import { getAgentRuntime } from "./runtime-urls";
import { apiFetch } from "./api-fetch";
import type { Session } from "../types/memex";

/** Fetch all stored conversations for the current user (newest first). */
export async function fetchRemoteSessions(): Promise<Session[]> {
  try {
    const res = await apiFetch(`${getAgentRuntime()}/v1/conversations`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = await res.json() as { conversations?: unknown };
    const list = Array.isArray(data.conversations) ? data.conversations : [];
    // Only trust well-formed conversation objects.
    return list.filter((c): c is Session =>
      !!c && typeof (c as Session).id === "string" && Array.isArray((c as Session).messages)
    ).map((session) => ({
      ...session,
      experience: session.experience ?? "chat",
      // Older/synced messages can arrive without an events array; every
      // renderer downstream (MessageBubble, etc.) assumes it's always present.
      // Copies pushed before the sync cap existed can hold thousands of events per
      // turn; loading them whole made a cold-resumed session heavy from the start.
      messages: session.messages.map((m) => ({ ...m, events: (m.events ?? []).slice(-SYNC_EVENTS_PER_MESSAGE) })),
    }));
  } catch {
    return [];
  }
}

// Debounce pushes per session so rapid turns coalesce into one PUT. Failed
// writes are retried because a runtime restart or short network interruption
// should not silently lose the latest local conversation state.
type PendingPush = {
  session: Session;
  attempt: number;
  timer?: ReturnType<typeof setTimeout>;
};

const pendingPushes = new Map<string, PendingPush>();
// PUTs already on the wire, per session id. An archive has to follow these, not
// race them: the PUT is an upsert, so one that lands after the DELETE resurrects
// the conversation and it reappears the next time the app pulls the list.
const inFlightPushes = new Map<string, Promise<void>>();
const RETRY_DELAYS_MS = [1500, 3000, 6000, 12000];

/** Drop a queued push. Called on archive so a debounced PUT cannot re-create the row. */
export function cancelPendingPush(id: string): void {
  const pending = pendingPushes.get(id);
  if (pending?.timer) clearTimeout(pending.timer);
  pendingPushes.delete(id);
}

function schedulePush(id: string, pending: PendingPush, delayMs: number): void {
  if (pending.timer) clearTimeout(pending.timer);
  pending.timer = setTimeout(() => {
    pending.timer = undefined;
    const previous = inFlightPushes.get(id);
    const running = previous ? previous.catch(() => {}).then(() => performPush(id, pending)) : performPush(id, pending);
    inFlightPushes.set(id, running);
    void running.finally(() => {
      if (inFlightPushes.get(id) === running) inFlightPushes.delete(id);
    });
  }, delayMs);
}

/** Events kept per message in the runtime's copy — the same cap the local snapshot uses. */
export const SYNC_EVENTS_PER_MESSAGE = 400;

/**
 * The conversation as pushed to the runtime. Pushes run every few seconds while a
 * turn streams, and `JSON.stringify` of an untrimmed long Code session (thousands of
 * events per turn) stalled the UI thread on each one — the lag that showed up only
 * in long, resumed sessions. The runtime copy is a transcript backup (list/save/
 * delete only; resume uses the harness checkpoints), so older events are not needed.
 */
export function syncPayload(session: Session): Session {
  return {
    ...session,
    updatedAt: session.updatedAt ?? Date.now(),
    messages: session.messages.map((message) => (message.events?.length ?? 0) > SYNC_EVENTS_PER_MESSAGE
      ? { ...message, events: message.events.slice(-SYNC_EVENTS_PER_MESSAGE) }
      : message),
  };
}

async function performPush(id: string, pending: PendingPush): Promise<void> {
  // A newer local snapshot has replaced this retry; never let an older
  // in-flight request delete or reschedule the newer entry.
  if (pendingPushes.get(id) !== pending) return;

  const payload = syncPayload(pending.session);
  try {
    const response = await apiFetch(`${getAgentRuntime()}/v1/conversations/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`conversation sync failed (${response.status})`);
    if (pendingPushes.get(id) === pending) pendingPushes.delete(id);
  } catch {
    if (pendingPushes.get(id) !== pending) return;
    const retryDelay = RETRY_DELAYS_MS[pending.attempt];
    if (retryDelay === undefined) {
      pendingPushes.delete(id);
      return;
    }
    pending.attempt += 1;
    schedulePush(id, pending, retryDelay);
  }
}

/** Upsert a session to the backend (debounced). Skips empty sessions. */
export function pushSession(session: Session): void {
  if (!session || session.messages.length === 0) return;
  const pending: PendingPush = { session, attempt: 0 };
  pendingPushes.set(session.id, pending);
  schedulePush(session.id, pending, 1200);
}

/**
 * Archive a session on the backend.
 *
 * The endpoint is a hard delete (`DELETE FROM hive_conversations`), not a soft
 * archive — the older comment here said otherwise and misled the diagnosis of the
 * "archived sessions come back" bug.
 *
 * Sequencing matters: cancel any queued push, then wait out one already on the wire,
 * and only then DELETE. Otherwise the upsert lands after the delete and the session
 * returns on the next `fetchRemoteSessions()` at startup.
 */
export async function archiveRemoteSession(id: string): Promise<void> {
  cancelPendingPush(id);
  const running = inFlightPushes.get(id);
  if (running) await running.catch(() => {});
  try {
    await apiFetch(`${getAgentRuntime()}/v1/conversations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  } catch {
    // Offline or unreachable: the local removal still stands, and the row is
    // re-archived on the next attempt. Silently swallowing this is what let the
    // bug look like a persistence failure rather than a missing call.
  }
}

/** @deprecated use archiveRemoteSession; retained for legacy callers. */
export const deleteRemoteSession = archiveRemoteSession;
