import { useEffect, useRef, useState } from "react";
import { sessionScopeKey, tabAllowed, useStore } from "../../lib/store";
import { isDesktop } from "../../lib/desktop";
import { MessageBubble } from "./MessageBubble";
import type { AppTab, ChatDisplayMode, ExperienceId, MemexMode } from "../../types/memex";

const SUGGESTIONS: Array<{ tab: AppTab; label: string; description: string; desktopOnly?: boolean; code?: boolean; mode?: MemexMode }> = [
  { tab: "dev",      label: "Build code",       description: "Open the Code workspace", desktopOnly: true, code: true },
  { tab: "chat", mode: "research", label: "Research a topic", description: "Ask Memex to research it with sources" },
  { tab: "studio",   label: "Make something", description: "Prototypes, sites, decks, images and 3D in Studio" },
  { tab: "goals",    label: "Create a routine", description: "Build a repeatable workflow" },
];

function WelcomeScreen() {
  const { setActiveTab, setMode, codeEnabled, featureFlags } = useStore();
  const desktop = isDesktop();
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-6 select-none">
      <div className="max-w-conversation w-full text-center">
        <div className="w-10 h-1 rounded-full bg-accent/70 mb-5 mx-auto" aria-hidden="true" />
        <h1 className="text-2xl text-text font-medium mb-2">How can I help today?</h1>
        <p className="text-muted text-sm mb-8">
          Powered by the active Memex routing profile
        </p>
        <div className="grid grid-cols-1 min-[440px]:grid-cols-2 gap-2.5 max-w-md mx-auto">
          {SUGGESTIONS.filter((s) => tabAllowed({ codeEnabled, featureFlags }, s.tab) && !(s.mode === "research" && featureFlags?.research === false)).map((s) => {
            const unavailable = Boolean(s.desktopOnly && !desktop);
            return (
            <button
              key={s.label}
              disabled={unavailable}
              onClick={() => { if (unavailable) return; if (s.mode) setMode(s.mode); setActiveTab(s.tab); }}
              className="flex flex-col items-start gap-1 px-4 py-3 rounded-xl border min-[440px]:last:odd:col-span-2 border-border/60 bg-surface hover:bg-surface2 hover:border-accent/40 transition-colors text-left disabled:cursor-not-allowed disabled:opacity-55"
            >
              <span className="text-text text-sm font-medium">{s.label}</span>
              <span className="text-faint text-xs">{unavailable ? "Available in Memex Desktop" : s.description}</span>
            </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface Props {
  experience?: ExperienceId;
  workspaceKey?: string;
  displayMode?: ChatDisplayMode;
}

export function ConversationPane({ experience = "chat", workspaceKey, displayMode }: Props) {
  const { activeSession, streamingSessions, workspaceDisplayModes } = useStore();
  const session = activeSession(experience, workspaceKey);
  const streaming = session ? !!streamingSessions[session.id] : false;
  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedRef    = useRef(true);              // is the user parked at the bottom?
  const prevLenRef   = useRef(0);
  const prevSessionIdRef = useRef<string | null>(session?.id ?? null);
  const [atLatest, setAtLatest] = useState(true);

  const messages = session?.messages ?? [];
  const last = messages[messages.length - 1];
  // Grows as the assistant streams (content chars + event count) so the view
  // follows the live response, not just new-message boundaries.
  const streamSignal = (last?.content?.length ?? 0) + (last?.events?.length ?? 0);

  // Track whether the user is near the bottom; if they scroll up to read, we
  // stop auto-following so we don't yank them back down.
  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    pinnedRef.current = pinned;
    setAtLatest(pinned);
  };

  const jumpToLatest = () => {
    const el = containerRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setAtLatest(true);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sessionChanged = prevSessionIdRef.current !== (session?.id ?? null);
    if (sessionChanged) {
      prevSessionIdRef.current = session?.id ?? null;
      prevLenRef.current = messages.length;
      pinnedRef.current = true;
      setAtLatest(true);
      el.scrollTop = el.scrollHeight;
      return;
    }
    const isNewMessage = messages.length !== prevLenRef.current;
    prevLenRef.current = messages.length;
    // Sending a new user message deliberately moves to the new turn. An
    // assistant reply follows only when the reader was already at the tail.
    if (isNewMessage && last?.role === "user") {
      pinnedRef.current = true;
      setAtLatest(true);
    }
    if (pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [session?.id, messages.length, last?.role, streamSignal, streaming]);

  if (!session || messages.length === 0) {
    return <WelcomeScreen />;
  }

  return (
    <div ref={containerRef} onScroll={handleScroll} className="relative flex-1 overflow-y-auto">
      <div className="max-w-conversation mx-auto px-6 py-8 space-y-7">
        {messages.map((msg, i) => (
          <MessageBubble
            key={msg.id}
            message={msg}
            isActive={streaming && i === messages.length - 1 && msg.role === "assistant"}
            displayMode={displayMode ?? workspaceDisplayModes[sessionScopeKey(experience, workspaceKey)] ?? session.displayMode ?? "normal"}
            sessionId={session.id}
            experience={experience}
            workspaceKey={workspaceKey}
            retryPrompt={messages[i - 1]?.role === "user" ? messages[i - 1].content : undefined}
          />
        ))}
        <div className="h-16" />
      </div>
      {streaming && (
        <div className="sticky bottom-6 z-20 flex justify-center pointer-events-none">
          <div className="flex items-center gap-2 bg-surface/90 backdrop-blur border border-accent/40 text-text px-4 py-1.5 rounded-full shadow-lg pointer-events-auto">
            <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
            <span className="text-[10px] font-bold uppercase tracking-widest text-accent">Working</span>
          </div>
        </div>
      )}
      {!atLatest && <button
        type="button"
        onClick={jumpToLatest}
        aria-label="Jump to latest activity"
        title="Jump to latest activity"
        className="sticky bottom-4 left-full z-10 ml-[calc(100%-3.5rem)] flex h-8 w-8 -translate-x-4 items-center justify-center rounded-full border border-border bg-surface2 text-text shadow-lg hover:border-accent hover:text-accent"
      >
        ↓
      </button>}
    </div>
  );
}
