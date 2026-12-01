import { archiveRemoteSession } from "./conv-sync";
import { pendingArchiveIds } from "./pending-archive";
import { useStore } from "./store";
import { showUndoToast } from "./undo-toast";

/**
 * Archive a conversation with a real undo window. The conversation leaves the local
 * list immediately, but the remote archive (the part that cannot be taken back) is
 * deferred until the toast times out or is dismissed. Undo puts the very same
 * session object back where it was. If the app quits inside the window the remote
 * archive is simply not sent and the conversation comes back on the next sync.
 */
export function archiveSessionWithUndo(id: string): boolean {
  const state = useStore.getState();
  const index = state.sessions.findIndex((s) => s.id === id);
  if (index < 0) return false;
  const session = state.sessions[index];
  const wasActiveIn = Object.entries(state.activeSessionIds).filter(([, activeId]) => activeId === id).map(([scope]) => scope);

  pendingArchiveIds.add(id);
  useStore.setState((s) => {
    const activeSessionIds = { ...s.activeSessionIds };
    for (const scope of wasActiveIn) delete activeSessionIds[scope];
    return { sessions: s.sessions.filter((x) => x.id !== id), activeSessionIds };
  });

  const title = session.title || "Untitled conversation";
  showUndoToast({
    message: `Archived “${title}”`,
    onUndo: () => {
      pendingArchiveIds.delete(id);
      useStore.setState((s) => {
        if (s.sessions.some((x) => x.id === id)) return {};
        const sessions = [...s.sessions];
        sessions.splice(Math.min(index, sessions.length), 0, session);
        const activeSessionIds = { ...s.activeSessionIds };
        for (const scope of wasActiveIn) if (!activeSessionIds[scope]) activeSessionIds[scope] = id;
        return { sessions, activeSessionIds };
      });
    },
    onCommit: () => {
      pendingArchiveIds.delete(id);
      void archiveRemoteSession(id);
    },
  });
  return true;
}
