/** Conversation ids archived locally whose undo window has not closed yet. A sync pull must not resurrect them. */
export const pendingArchiveIds = new Set<string>();
