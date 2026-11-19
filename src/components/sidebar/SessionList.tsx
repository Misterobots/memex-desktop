import { useShallow } from "zustand/react/shallow";
import { useEffect, useMemo, useState } from "react";
import { sessionMatches, useStore } from "../../lib/store";
import type { ExperienceId, Session } from "../../types/memex";

interface Props {
  experience?: ExperienceId;
  workspaceKey?: string;
  newLabel?: string;
}

/** The only session fields this list draws. Message bodies are deliberately absent. */
type SessionMeta = Pick<Session, "id" | "title" | "pinned" | "createdAt" | "updatedAt">;

const sessionTime = (session: SessionMeta) => session.updatedAt ?? session.createdAt ?? 0;

function recencyLabel(session: SessionMeta): string {
  const elapsed = Math.max(0, Date.now() - sessionTime(session));
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(sessionTime(session));
}

export function SessionList({ experience = "chat", workspaceKey, newLabel = "New chat" }: Props) {
  const {
    setActiveSession, createSession, deleteSession, setSessionPinned, renameSession,
  } = useStore(useShallow((s) => ({ setActiveSession: s.setActiveSession, createSession: s.createSession, deleteSession: s.deleteSession, setSessionPinned: s.setSessionPinned, renameSession: s.renameSession })));
  // Streaming rewrites `sessions` on every chunk, but this list only shows titles,
  // pins and recency. Subscribe to a compact signature of those fields (recency to
  // the minute, which is all the label shows) so message traffic leaves it alone.
  const signature = useStore((s) => JSON.stringify(s.sessions
    .filter((session) => sessionMatches(session, experience, workspaceKey))
    .map((session) => [session.id, session.title, Boolean(session.pinned), Math.floor(sessionTime(session) / 60_000)])));
  const scoped = useMemo(() => useStore.getState().sessions
    .filter((session) => sessionMatches(session, experience, workspaceKey))
    .map(({ id, title, pinned, createdAt, updatedAt }): SessionMeta => ({ id, title, pinned, createdAt, updatedAt }))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || sessionTime(b) - sessionTime(a)),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- signature carries the store change
  [signature, experience, workspaceKey]);
  const activeSessionId = useStore((s) => s.activeSession(experience, workspaceKey)?.id);
  const [visibleCount, setVisibleCount] = useState(20);
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  useEffect(() => { setVisibleCount(20); setQuery(""); }, [experience, workspaceKey]);

  const filtered = query.trim()
    ? scoped.filter((session) => session.title.toLowerCase().includes(query.trim().toLowerCase()))
    : scoped;
  const startRename = (session: SessionMeta) => {
    setEditingId(session.id);
    setEditingTitle(session.title);
  };
  const commitRename = () => {
    if (!editingId) return;
    renameSession(editingId, editingTitle);
    setEditingId(null);
  };
  const cancelRename = () => {
    setEditingId(null);
    setEditingTitle("");
  };

  return (
    <div className="py-3">
      <div className="px-3 mb-2">
        <button
          onClick={() => createSession(experience, workspaceKey)}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-text bg-surface2 hover:bg-border/60 transition-colors"
        >
          <span className="text-accent text-base leading-none">+</span>
          {newLabel}
        </button>
      </div>

      <div className="px-3 pt-1 pb-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-faint font-medium uppercase tracking-wide">Recents</span>
          {scoped.length > 0 && <span className="text-[10px] text-faint">{scoped.length}</span>}
        </div>
      </div>

      {scoped.length > 0 && <div className="px-2 pb-2">
        <label className="sr-only" htmlFor={`session-search-${experience}-${workspaceKey ?? "global"}`}>Search conversations</label>
        <input
          id={`session-search-${experience}-${workspaceKey ?? "global"}`}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setVisibleCount(20); }}
          placeholder="Search conversations"
          className="w-full rounded-md border border-border/60 bg-canvas/40 px-2.5 py-1.5 text-xs text-text placeholder-faint focus:border-accent/60 focus:outline-none"
        />
      </div>}

      <div className="px-2" data-testid="session-list">
        {filtered.slice(0, visibleCount).map((session) => (
          <div
            key={session.id}
            className={`group relative flex items-center rounded-lg mb-0.5 transition-colors ${
              session.id === activeSessionId ? "bg-surface2" : "hover:bg-surface2/60"
            }`}
          >
            {editingId === session.id ? (
              <input
                autoFocus
                value={editingTitle}
                onChange={(event) => setEditingTitle(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); commitRename(); }
                  if (event.key === "Escape") { event.preventDefault(); cancelRename(); }
                }}
                aria-label={`Rename conversation: ${session.title}`}
                className="m-1 w-[calc(100%-0.5rem)] rounded border border-accent/60 bg-canvas px-2 py-1 text-sm text-text outline-none"
              />
            ) : (
              <>
                <button
                  onClick={() => setActiveSession(session.id, experience)}
                  aria-label={session.title}
                  data-session-row={session.id}
                  className={`flex-1 min-w-0 text-left pl-3 pr-24 py-2 ${
                    session.id === activeSessionId ? "text-text" : "text-muted group-hover:text-text"
                  }`}
                >
                  <span className="block truncate text-sm">{session.title}</span>
                  <span className="block truncate text-[10px] text-faint">
                    {session.pinned ? "Pinned · " : ""}{recencyLabel(session)}
                  </span>
                </button>
                <div className="absolute right-1 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch-reveal transition-opacity">
                  <button
                    onClick={() => setSessionPinned(session.id, !session.pinned)}
                    title={session.pinned ? "Unpin conversation" : "Pin conversation"}
                    aria-label={`${session.pinned ? "Unpin" : "Pin"} conversation: ${session.title}`}
                    className="rounded p-1 text-faint hover:bg-surface3 hover:text-accent"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M5 2.5h6M6 2.5v3l-2 2v1h8v-1l-2-2v-3M8 8.5v5" />
                    </svg>
                  </button>
                  <button
                    onClick={() => startRename(session)}
                    title="Rename conversation"
                    aria-label={`Rename conversation: ${session.title}`}
                    className="rounded p-1 text-faint hover:bg-surface3 hover:text-text"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M3 11.5V13h1.5L12 5.5 10.5 4 3 11.5Z" />
                      <path d="M9.5 5 11 6.5" />
                    </svg>
                  </button>
                  <button
                    onClick={() => {
                      if (!window.confirm(`Archive “${session.title}”? This removes it from recents on this device and Memex sync.`)) return;
                      deleteSession(session.id);
                    }}
                    title="Archive conversation"
                    aria-label={`Archive conversation: ${session.title}`}
                    className="rounded p-1 text-faint hover:bg-red/10 hover:text-red"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M2.5 4h11M6 4V2.5h4V4M5 4l.5 9a1 1 0 001 1h3a1 1 0 001-1L11 4" />
                    </svg>
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        {scoped.length === 0 && (
          <p className="px-3 py-2 text-xs text-faint">No conversations yet</p>
        )}
        {scoped.length > 0 && filtered.length === 0 && (
          <p className="px-3 py-2 text-xs text-faint">No conversations match “{query}”.</p>
        )}
        {filtered.length > visibleCount && (
          <button onClick={() => setVisibleCount((count) => Math.min(filtered.length, count + 20))} className="mx-2 mt-2 w-[calc(100%-1rem)] rounded-md px-3 py-2 text-left text-xs text-accent hover:bg-surface2">
            Show older · {filtered.length - visibleCount} remaining
          </button>
        )}
      </div>
    </div>
  );
}
