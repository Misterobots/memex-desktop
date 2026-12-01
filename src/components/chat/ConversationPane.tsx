import { useShallow } from "zustand/react/shallow";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sessionScopeKey, tabAllowed, useStore } from "../../lib/store";
import { isDesktop } from "../../lib/desktop";
import { currentActivity } from "../../lib/chat-narrative";
import { MessageBubble } from "./MessageBubble";
import { SessionSummary } from "./SessionSummary";
import { JudgmentCard } from "./JudgmentCard";
import type { AppTab, ChatDisplayMode, ExperienceId, MemexMode, Session } from "../../types/memex";

const SUGGESTIONS: Array<{ tab: AppTab; label: string; description: string; desktopOnly?: boolean; code?: boolean; mode?: MemexMode }> = [
  { tab: "dev",      label: "Build code",       description: "Open the Code workspace", desktopOnly: true, code: true },
  { tab: "chat", mode: "research", label: "Research a topic", description: "Ask Memex to research it with sources" },
  { tab: "studio",   label: "Make something", description: "Prototypes, sites, decks, images and 3D in Studio" },
  { tab: "goals",    label: "Create a routine", description: "Build a repeatable workflow" },
];

function WelcomeScreen() {
  const { setActiveTab, setMode, codeEnabled, featureFlags } = useStore(useShallow((s) => ({
    setActiveTab: s.setActiveTab, setMode: s.setMode, codeEnabled: s.codeEnabled, featureFlags: s.featureFlags,
  })));
  const desktop = isDesktop();
  const isAllowed = (tab: AppTab) => typeof tabAllowed === "function" ? tabAllowed({ codeEnabled, featureFlags }, tab) : true;

  return (
    <div className="flex-1 flex flex-col items-center justify-center px-6 select-none">
      <div className="max-w-conversation w-full text-center">
        <div className="w-10 h-1 rounded-full bg-accent/70 mb-5 mx-auto" aria-hidden="true" />
        <h1 className="text-2xl text-text font-medium mb-2">How can I help today?</h1>
        <p className="text-muted text-sm mb-8">
          Powered by the active Memex routing profile
        </p>
        <div className="grid grid-cols-1 min-[440px]:grid-cols-2 gap-2.5 max-w-md mx-auto">
          {SUGGESTIONS.filter((s) => isAllowed(s.tab) && !(s.mode === "research" && featureFlags?.research === false)).map((s) => {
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
  const storeResult = useStore((s) => s.activeSession(experience, workspaceKey));
  const session: Session | null = (typeof (storeResult as any)?.activeSession === "function"
    ? (storeResult as any).activeSession(experience, workspaceKey)
    : storeResult) ?? null;
  const streamingResult = useStore((s) => session ? !!s.streamingSessions[session.id] : false);
  const streaming = typeof streamingResult === "object"
    ? Boolean(session && (streamingResult as any)?.streamingSessions?.[session.id])
    : Boolean(streamingResult);
  const modesResult = useStore((s) => s.workspaceDisplayModes);
  const workspaceDisplayModes = (typeof (modesResult as any)?.workspaceDisplayModes === "object"
    ? (modesResult as any).workspaceDisplayModes
    : modesResult) ?? {};

  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const prevSessionIdRef = useRef<string | null>(session?.id ?? null);
  const prevLastUserIdRef = useRef<string | null>(
    [...(session?.messages ?? [])].reverse().find((m) => m.role === "user")?.id ?? null,
  );
  const [atLatest, setAtLatest] = useState(true);
  const atLatestRef = useRef(true);
  const lastScrollTopRef = useRef(0);

  const messages = session?.messages ?? [];
  const last = messages[messages.length - 1];
  const lastUserMessage = [...messages].reverse().find((m) => m.role === "user");
  const lastEvent = last?.events?.[last.events.length - 1];
  const lastEventData = lastEvent?.data as Record<string, unknown> | undefined;
  const lastDeltaLength = typeof lastEventData?.text === "string" ? lastEventData.text.length : (lastEvent?.content?.length ?? 0);
  const streamSignal = (last?.content?.length ?? 0) + (last?.events?.length ?? 0) + lastDeltaLength;

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    // Layout growth can fire scroll events before the resize observer catches
    // up. Only movement upward detaches a reader who was following the stream.
    const movedUp = el.scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (nearBottom || movedUp || !streaming) {
      setAtLatest(nearBottom);
      atLatestRef.current = nearBottom;
    }
  };

  const jumpToLatest = () => {
    const el = containerRef.current;
    if (!el) return;
    setAtLatest(true);
    atLatestRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  useEffect(() => {
    const el = containerRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (atLatestRef.current) { el.scrollTop = el.scrollHeight; lastScrollTopRef.current = el.scrollTop; }
      });
    });
    observer.observe(content);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [session?.id]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sessionChanged = prevSessionIdRef.current !== (session?.id ?? null);
    if (sessionChanged) {
      prevSessionIdRef.current = session?.id ?? null;
      prevLastUserIdRef.current = lastUserMessage?.id ?? null;
      setAtLatest(true);
      atLatestRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    const isNewUserTurn = Boolean(lastUserMessage && lastUserMessage.id !== prevLastUserIdRef.current);
    prevLastUserIdRef.current = lastUserMessage?.id ?? null;
    if (isNewUserTurn) {
      setAtLatest(true);
      atLatestRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }

    // Auto-scroll with current activity in the stream unless the reader has navigated off the latest message
    if (streaming && atLatestRef.current) {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }

    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    setAtLatest(nearBottom);
    atLatestRef.current = nearBottom;
  }, [session?.id, lastUserMessage?.id, messages.length, streamSignal, streaming]);

  if (!session || messages.length === 0) {
    return <WelcomeScreen />;
  }

  return (
    <div ref={containerRef} onScroll={handleScroll} style={{ overflowAnchor: "none" }} className="relative flex-1 overflow-y-auto">
      <div className="sticky top-0 z-30 flex justify-end bg-canvas/95 px-4 py-2"><SessionSummary key={session.id} session={session} /></div>
      {(() => {
        // Plan F3: the latest candidate proof of this session's runs gets its Accept / Reject card.
        const candidate = [...messages].reverse().flatMap((m) => [...(m.events ?? [])].reverse())
          .find((e) => e.data?.type === "proof_candidate" && typeof e.data?.run_id === "string");
        if (!candidate) return null;
        const ids = Array.isArray(candidate.data?.evidence_ids) ? (candidate.data!.evidence_ids as unknown[]).filter((v): v is string => typeof v === "string") : [];
        return <div className="mx-auto max-w-conversation px-6 pt-3"><JudgmentCard key={String(candidate.data!.run_id)} runId={String(candidate.data!.run_id)} evidenceIds={ids} /></div>;
      })()}
      <div ref={contentRef} className="max-w-conversation mx-auto px-6 py-8 space-y-7">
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
      {!atLatest && (
        <div className="sticky bottom-6 z-20 flex justify-center pointer-events-none">
          <button
            type="button"
            onClick={jumpToLatest}
            title="Jump to latest activity"
            className="flex items-center gap-2 bg-surface/95 backdrop-blur border border-accent/40 hover:border-accent text-text px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
            <span className="text-[0.785rem] font-medium text-accent max-w-[260px] truncate">
              {currentActivity(last?.events ?? []) || "Working"}
            </span>
            <span className="text-xs text-muted">↓</span>
          </button>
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
