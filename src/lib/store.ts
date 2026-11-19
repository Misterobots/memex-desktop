import { deferredJSONStorage } from "./deferred-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { archiveRemoteSession, pushSession } from "./conv-sync";
import { pendingArchiveIds } from "./pending-archive";
import { createSessionPersister, indexedDbBackend, mergeSessionLists } from "./session-db";
import type { FeatureKey } from "./user-permissions";
import { studioKind, type StudioKind } from "./studio";
import { DEFAULT_APPEARANCE, type AppearancePreferences } from "./workspace-themes";
import type {
  ChatMessage, Session, ConnectionStatus, MemexMode, MessageEvent, AppTab, TokenUsage,
  ExperienceId, ChatDisplayMode, AppShellMode, WorkspaceRunPreferences,
} from "../types/memex";

const SHELL_TABS: Record<AppShellMode, AppTab[]> = {
  chat: ["chat", "goals", "studio"],
  code: ["dev", "skills", "goals", "eval", "review", "studio"],
};

/** Tabs that exist only in Code. While Code is turned off they are unreachable. */
export const CODE_ONLY_TABS: AppTab[] = ["dev", "skills", "eval", "pulls", "loadout", "review"];
export const isCodeTab = (tab: AppTab) => CODE_ONLY_TABS.includes(tab);

/** The per-user backend feature that gates a tab. Tabs not listed are never gated. */
const FEATURE_FOR_TAB: Partial<Record<AppTab, FeatureKey>> = {
  chat: "chat", research: "research", goals: "routines", schedules: "routines",
  design: "design", sites: "design", art: "art", memory: "memory",
  dev: "code", skills: "code", loadout: "code", pulls: "code", review: "code", eval: "eval",
};
export type FeatureFlags = Partial<Record<FeatureKey, boolean>> | null;

/** Code is available only if the user turned it on and the backend has not switched it off for them. */
export const codeAvailable = (s: { codeEnabled: boolean; featureFlags: FeatureFlags }) =>
  s.codeEnabled && s.featureFlags?.code !== false;

/** Whether a tab is reachable at all: Code must be available, and its feature must not be revoked. */
export const tabAllowed = (s: { codeEnabled: boolean; featureFlags: FeatureFlags }, tab: AppTab) => {
  if (isCodeTab(tab) && !codeAvailable(s)) return false;
  // Studio holds both Design and Art, so it stays while either is allowed.
  if (tab === "studio") return s.featureFlags?.design !== false || s.featureFlags?.art !== false;
  const feature = FEATURE_FOR_TAB[tab];
  return !feature || s.featureFlags?.[feature] !== false;
};

/** Design, Sites and Art became Studio kinds. */
export function foldDesignIntoStudio(persisted: any) {
  const tab = persisted.activeTab;
  if (tab === "design" || tab === "sites" || tab === "art") persisted.activeTab = "studio";
  persisted.studioKind = tab === "sites" || (tab === "design" && persisted.designSurface === "sites") ? "site"
    : tab === "art" ? "image" : "prototype";
  delete persisted.designSurface;
  return persisted;
}

/** Research threads join Chat's history; Research is a composer mode now, not a tab. */
export function foldResearchIntoChat(persisted: any) {
  const research = persisted.activeSessionIds?.research;
  persisted.sessions = (persisted.sessions ?? []).map((session: Session) =>
    session.experience === "research" ? { ...session, experience: "chat" } : session);
  if (persisted.activeSessionIds) {
    delete persisted.activeSessionIds.research;
    if (research && !persisted.activeSessionIds.chat) persisted.activeSessionIds.chat = research;
  }
  if (persisted.activeTab === "research") persisted.activeTab = "chat";
  return persisted;
}

export const experienceForTab = (tab: AppTab, kind: StudioKind = "prototype"): ExperienceId | null => {
  if (tab === "goals") return "goals";
  if (tab === "studio") return studioKind(kind).experience;
  if (tab === "design") return "product_design";
  if (tab === "sites") return "sites";
  if (tab === "art") return "design";
  if (tab === "dev") return "code";
  if (tab === "research") return "research";
  if (tab === "chat") return "chat";
  return null;
};

export const sessionMatches = (session: Session, experience: ExperienceId, workspaceKey?: string) =>
  session.experience === experience &&
  (experience !== "code" || session.workspaceKey === (workspaceKey || undefined));

export const sessionScopeKey = (experience: ExperienceId, workspaceKey?: string) =>
  experience === "code" ? `code:${workspaceKey || "unselected"}` : experience;

export const defaultRunPreferences: WorkspaceRunPreferences = {
  outputDetail: "medium", reasoningSummary: "auto", reasoningEffort: "medium",
};

let persistenceQuotaWarned = false;
type SyncStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void; removeItem: (key: string) => void };

export function quotaSafeStorage(storage: SyncStorage): SyncStorage {
  return {
    getItem: (key) => storage.getItem(key),
    removeItem: (key) => storage.removeItem(key),
    setItem: (key, value) => {
      try {
        storage.setItem(key, value);
      } catch (error) {
        // Browser storage is quota-limited. A full history must never make a
        // Zustand action throw through the SSE consumer and interrupt a live
        // response; completed turns are also synced to the runtime separately.
        if (!persistenceQuotaWarned) {
          persistenceQuotaWarned = true;
          console.warn("Memex could not persist the latest conversation snapshot locally; the live conversation remains available and normal runtime sync is unaffected.", error);
        }
      }
    },
  };
}

// The trimmed copy of each settled session, reused while that session object is
// unchanged. Without this, a session holding a long turn (>400 events) produced a
// fresh copy on every store change, defeating the snapshot serializer's cache and
// re-stringifying the largest conversation after every keystroke pause and every
// stream batch — the lag that grew as the turn did.
const settledTrimCache = new WeakMap<Session, Session>();
const trimmedMessageCache = new WeakMap<object, any>();

export function persistedSessions(sessions: Session[], streamingSessions: Record<string, boolean>): Session[] {
  return sessions.slice(0, 50).map((session) => {
    const isStreaming = Boolean(streamingSessions[session.id]);
    if (!isStreaming) {
      const cached = settledTrimCache.get(session);
      if (cached) return cached;
      const trimmed = trimSession(session, undefined);
      settledTrimCache.set(session, trimmed);
      return trimmed;
    }
    return trimSession(session, [...session.messages].reverse().find((message) => message.role === "assistant")?.id);
  });
}

function trimSession(session: Session, activeAssistantId: string | undefined): Session {
  // Fast path: nothing streaming and every message has a bounded event count.
  const needsEventTrim = session.messages.some((m) => (m.events?.length ?? 0) > 400);
  if (!activeAssistantId && !needsEventTrim) return session;
  return {
    ...session,
    messages: session.messages.map((message) => {
      if (message.id === activeAssistantId) {
        return { ...message, content: "", events: [] };
      }
      if ((message.events?.length ?? 0) > 400) {
        // Reuse the trimmed copy so a settled message keeps one identity across
        // saves; the serializer caches JSON per message object.
        let trimmed = trimmedMessageCache.get(message);
        if (!trimmed) {
          trimmed = { ...message, events: message.events.slice(-400) };
          trimmedMessageCache.set(message, trimmed);
        }
        return trimmed;
      }
      return message;
    }),
  };
}

// Composer drafts live under their own small key. Kept inside the main snapshot,
// every pause in typing rewrote all saved conversations (14 MB+) on the UI thread.
const DRAFTS_KEY = "memex-desktop-drafts";
function loadDrafts(): Record<string, string> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(DRAFTS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}
function saveDrafts(drafts: Record<string, string>) {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts)); } catch { /* Drafts are a convenience. */ }
}

const resilientLocalStorage = typeof localStorage === "undefined" ? undefined : deferredJSONStorage(localStorage);

/**
 * Coalesce adjacent token-level stream events (`generation_delta` of the same
 * channel, or consecutive plain `message`/`response`/`thought` chunks) so a
 * multi-turn coding stream does not store or sync thousands of 2-word event
 * objects while keeping tool boundaries and chronological order exact.
 */
export function coalesceStreamEvents(existing: MessageEvent[], incoming: MessageEvent[]): MessageEvent[] {
  if (!incoming.length) return existing;
  const out = existing.slice();
  for (const event of incoming) {
    let prevIndex = out.length - 1;
    // Parallel Task workers stream at once, so their tokens interleave. A sub-agent's
    // delta belongs to that worker's latest event, not to whichever worker spoke last
    // (folding them together put every worker's thinking under the first one).
    const incomingData = event.data as Record<string, any> | undefined;
    const incomingWorker = incomingData?.type === "generation_delta" ? incomingData.worker_id : undefined;
    if (typeof incomingWorker === "string" && incomingWorker) {
      for (let i = out.length - 1; i >= 0 && i > out.length - 61; i--) {
        if ((out[i].data as Record<string, any> | undefined)?.worker_id === incomingWorker) { prevIndex = i; break; }
      }
    }
    const prev = out[prevIndex];
    if (prev) {
      const prevData = prev.data as Record<string, any> | undefined;
      const nextData = event.data as Record<string, any> | undefined;
      if (
        prevData?.type === "generation_delta" &&
        nextData?.type === "generation_delta" &&
        typeof prevData.channel === "string" &&
        prevData.channel === nextData.channel &&
        prevData.attempt_id === nextData.attempt_id &&
        prevData.worker_id === nextData.worker_id &&
        typeof prevData.text === "string" &&
        typeof nextData.text === "string"
      ) {
        const mergedText = prevData.text + nextData.text;
        out[prevIndex] = {
          ...prev,
          content: prev.content && event.content ? prev.content + event.content : prev.content,
          data: {
            ...prevData,
            text: mergedText,
            ...(prevData.data && typeof prevData.data === "object"
              ? { data: { ...prevData.data, text: mergedText } }
              : {}),
          },
        };
        continue;
      }
      // A Collective worker streams its answer as one `agent_event` per token,
      // labelled `progress`. Kept apart, a single reply stored thousands of events.
      if (
        prevData?.type === "agent_event" &&
        nextData?.type === "agent_event" &&
        prevData.event_type === "progress" &&
        nextData.event_type === "progress" &&
        prevData.worker_id === nextData.worker_id &&
        prev.agent_name === event.agent_name
      ) {
        const merged = (prev.content ?? "") + (event.content ?? "");
        out[prevIndex] = {
          ...prev,
          content: merged,
          data: { ...prevData, content: merged },
        };
        continue;
      }
      if (
        !prevData &&
        !nextData &&
        (prev.type === "message" || prev.type === "response" || prev.type === "thought") &&
        prev.type === event.type &&
        prev.agent_name === event.agent_name &&
        prev.pioneer_name === event.pioneer_name
      ) {
        out[prevIndex] = {
          ...prev,
          content: (prev.content ?? "") + (event.content ?? ""),
        };
        continue;
      }
    }
    out.push(event);
  }
  return out;
}

interface AppState {
  // Sessions
  sessions: Session[];
  activeSessionIds: Record<string, string | undefined>;
  workspaceDisplayModes: Record<string, ChatDisplayMode>;
  setWorkspaceDisplayMode: (experience: ExperienceId, workspaceKey: string | undefined, mode: ChatDisplayMode) => void;
  workspaceRunPreferences: Record<string, WorkspaceRunPreferences>;
  setWorkspaceRunPreferences: (experience: ExperienceId, workspaceKey: string | undefined, preferences: Partial<WorkspaceRunPreferences>) => void;
  /** Unsent composer drafts keyed by task scope, persisted independently of messages. */
  workspaceDrafts: Record<string, string>;
  setWorkspaceDraft: (key: string, draft: string) => void;
  clearWorkspaceDraft: (key: string) => void;

  // UI state
  activeTab: AppTab;
  shellMode: AppShellMode;
  /** Whether Code is offered at all. Off by default so a chat-only user never meets it;
   * chosen during setup and changeable in Settings. */
  codeEnabled: boolean;
  setCodeEnabled: (enabled: boolean) => void;
  /** What the backend lets this user do (null until known or if unreadable). Not persisted. */
  featureFlags: FeatureFlags;
  setFeatureFlags: (flags: FeatureFlags) => void;
  /** What Studio is currently making. Decides the conversation bucket and backend mode. */
  studioKind: StudioKind;
  setStudioKind: (kind: StudioKind) => void;
  mode: MemexMode;
  cwd: string | null;
  lastCodeCwd: string | null;
  sidebarOpen: boolean;
  commandPaletteOpen: boolean;
  /** Global UI chrome scale. Kept separate from generated artifact sizing. */
  uiScale: number;
  /** Spacing preset for dense or comfortable workspace layouts. */
  uiDensity: "comfortable" | "compact";
  /** Customizable appearance, theme preset, color overrides, and typography. */
  appearance: AppearancePreferences;
  streamingSessions: Record<string, boolean>;
  stopStreams: Record<string, (() => void) | undefined>;

  // Connection
  connections: ConnectionStatus;
  /** D9 — the model for the conversation currently in view, not a global preference.
   * It is kept in step with `Session.model` for the active session: a pick writes
   * through to that session, and switching sessions reads back from the one you land
   * on. A session nobody has chosen for carries no model and inherits the profile
   * default. Every consumer means "what answers the next turn here", which is why this
   * stays one field rather than a lookup at ten call sites. */
  selectedModel: string;
  /** D9 — the active profile's default model, held separately from `selectedModel` so a
   * new session can be seeded from it. The picker refreshes this on profile load; it is
   * deliberately not persisted, because the active profile can change between launches
   * and a stale default is worse than one re-read at startup. */
  profileDefaultModel: string;
  setProfileDefaultModel: (model: string) => void;

  // Right Side Panel state
  sidePanelTabs: Array<{ id: string, type: "editor"|"terminal"|"browser"|"files"|"review"|"chat"|"pioneers"|"worktrees"|"decomp", title: string, path?: string }>;
  activeSideTabId: string | null;
  sidePanelOpen: boolean;

  // Actions — sessions
  createSession: (experience?: ExperienceId, workspaceKey?: string) => string;
  setActiveSession: (id: string, experience?: ExperienceId) => void;
  deleteSession: (id: string) => void;
  addMessage: (sessionId: string, msg: ChatMessage) => void;
  /** Drop messages by id (e.g. a send that failed before the run started). */
  removeMessages: (sessionId: string, ids: string[]) => void;
  mergeRemoteSessions: (remote: Session[]) => void;
  appendEvent: (sessionId: string, msgId: string, event: MessageEvent) => void;
  appendEvents: (sessionId: string, msgId: string, events: MessageEvent[]) => void;
  applyStreamBatch: (sessionId: string, msgId: string, events: MessageEvent[], content?: string) => void;
  updateMessageContent: (sessionId: string, msgId: string, content: string) => void;
  updateMessageRunId: (sessionId: string, msgId: string, runId: string) => void;
  setMessageUsage: (sessionId: string, msgId: string, usage: TokenUsage) => void;
  replaceMessages: (sessionId: string, messages: ChatMessage[]) => void;
  setSessionDisplayMode: (sessionId: string, displayMode: ChatDisplayMode) => void;
  setSessionPinned: (sessionId: string, pinned: boolean) => void;
  renameSession: (sessionId: string, title: string) => void;

  // Actions — UI
  setActiveTab: (tab: AppTab) => void;
  setShellMode: (mode: AppShellMode) => void;
  /** Opens Studio on the given kind. */
  openStudio: (kind?: StudioKind) => void;
  setMode: (mode: MemexMode) => void;
  setCwd: (cwd: string | null) => void;
  toggleSidebar: () => void;
  setUiScale: (scale: number) => void;
  setUiDensity: (density: "comfortable" | "compact") => void;
  setAppearance: (patch: Partial<AppearancePreferences>) => void;
  resetAppearanceColors: () => void;
  setCommandPalette: (open: boolean) => void;
  setStreaming: (sessionId: string, streaming: boolean, stop?: () => void) => void;
  
  // Actions - Side Panel
  setSidePanelTabs: (tabs: Array<{ id: string, type: "editor"|"terminal"|"browser"|"files"|"review"|"chat"|"pioneers"|"worktrees"|"decomp", title: string, path?: string }>) => void;
  setActiveSideTabId: (id: string | null) => void;
  setSidePanelOpen: (open: boolean) => void;

  // Actions — connection
  setConnections: (c: Partial<ConnectionStatus>) => void;
  setSelectedModel: (model: string) => void;
  /** D9 — set the model for one specific session, and make it the visible selection
   * when that session is the one in view. Used by session restore and by anything that
   * assigns a model to a thread it is not currently on. */
  setSessionModel: (sessionId: string, model: string) => void;

  activeSession: (experience?: ExperienceId, workspaceKey?: string) => Session | null;
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      sessions: [],
      activeSessionIds: {},
      workspaceDisplayModes: {},
      setWorkspaceDisplayMode: (experience, workspaceKey, mode) => set((s) => ({
        workspaceDisplayModes: { ...s.workspaceDisplayModes, [sessionScopeKey(experience, workspaceKey)]: mode },
        // Sync the active thread's preference without retimestamping unrelated history.
        sessions: s.sessions.map((session) => session.id === get().activeSession(experience, workspaceKey)?.id
          ? { ...session, displayMode: mode, updatedAt: Date.now() } : session),
      })),
      workspaceRunPreferences: {},
      setWorkspaceRunPreferences: (experience, workspaceKey, preferences) => set((s) => {
        const key = sessionScopeKey(experience, workspaceKey);
        return { workspaceRunPreferences: {
          ...s.workspaceRunPreferences,
          [key]: { ...defaultRunPreferences, ...s.workspaceRunPreferences[key], ...preferences },
        } };
      }),
      workspaceDrafts: loadDrafts(),
      setWorkspaceDraft: (key, draft) => set((s) => {
        const workspaceDrafts = { ...s.workspaceDrafts, [key]: draft };
        saveDrafts(workspaceDrafts);
        return { workspaceDrafts };
      }),
      clearWorkspaceDraft: (key) => set((s) => {
        const workspaceDrafts = { ...s.workspaceDrafts };
        delete workspaceDrafts[key];
        saveDrafts(workspaceDrafts);
        return { workspaceDrafts };
      }),
      activeTab: "chat",
      shellMode: "chat",
      codeEnabled: false,
      featureFlags: null,
      studioKind: "prototype",
      mode: "chat",
      cwd: "",
      lastCodeCwd: null,
      sidebarOpen: true,
      commandPaletteOpen: false,
      uiScale: 1,
      uiDensity: "comfortable",
      appearance: DEFAULT_APPEARANCE,
      
      sidePanelTabs: [],
      activeSideTabId: null,
      sidePanelOpen: false,

      streamingSessions: {},
      stopStreams: {},
      connections: {
        agentRuntime: "checking",
        mempalace:    "checking",
        ollama:       "checking",
      },
      // Code's responsive default.  The 27B model remains available as an
      // explicit deep-work choice, but should not make every new Code session
      // wait for a large cold GPU load.
      selectedModel: "qwen3:14b",
      profileDefaultModel: "qwen3:14b",

      createSession: (requestedExperience, requestedWorkspaceKey) => {
        const experience = requestedExperience ?? experienceForTab(get().activeTab, get().studioKind) ?? "chat";
        const workspaceKey = experience === "code" ? ((requestedWorkspaceKey ?? get().cwd) || undefined) : undefined;
        const id = `session-${experience}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const now = Date.now();
        const session: Session = {
          id,
          title: "New conversation",
          experience,
          workspaceKey,
          createdAt: now,
          updatedAt: now,
          messages: [],
          displayMode: get().workspaceDisplayModes[sessionScopeKey(experience, workspaceKey)] ?? "normal",
          // Leave `model` unset until the user makes a per-thread choice. The composer
          // derives the displayed model from `profileDefaultModel`; storing that value
          // here would make an early/stale profile default indistinguishable from an
          // explicit choice and prevent a late routing.default read from correcting it.
        };
        set((s) => ({
          sessions: [session, ...s.sessions],
          activeSessionIds: { ...s.activeSessionIds, [sessionScopeKey(experience, workspaceKey)]: id },
          // Seed the visible picker from the active profile without pinning that seed
          // to the session. An explicit later pick is recorded by setSelectedModel.
          selectedModel: s.profileDefaultModel || s.selectedModel,
        }));
        return id;
      },

      setActiveSession: (id, requestedExperience) => set((s) => {
        const session = s.sessions.find((item) => item.id === id);
        const experience = requestedExperience ?? session?.experience ?? "chat";
        return {
          activeSessionIds: {
            ...s.activeSessionIds,
            [sessionScopeKey(experience, session?.workspaceKey)]: id,
          },
          // D9: landing on a thread lands on its model. A thread nobody chose for
          // inherits the profile default rather than keeping whatever the thread you
          // left was using — otherwise the absence of a choice would look like a choice.
          selectedModel: session?.model || s.profileDefaultModel || s.selectedModel,
        };
      }),

      deleteSession: (id) => {
        // Archive lives here rather than at each call site: the sidebar's two
        // Archive buttons removed the session locally and never told the backend,
        // so the next startup pull re-added it. A rule held at three call sites
        // had already been broken at two.
        void archiveRemoteSession(id);
        set((s) => {
          const sessions = s.sessions.filter((x) => x.id !== id);
          const activeSessionIds = { ...s.activeSessionIds };
          for (const [scope, activeId] of Object.entries(activeSessionIds)) {
            if (activeId === id) delete activeSessionIds[scope];
          }
          return { sessions, activeSessionIds };
        });
      },

      removeMessages: (sessionId, ids) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId && sess.messages.some((m) => ids.includes(m.id))
              ? { ...sess, messages: sess.messages.filter((m) => !ids.includes(m.id)), updatedAt: Date.now() }
              : sess
          ),
        })),

      addMessage: (sessionId, msg) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? {
                  ...sess,
                  title: sess.messages.length === 0 && msg.role === "user"
                    ? (msg.content.trim().slice(0, 54) || sess.title)
                    : sess.title,
                  messages: [...sess.messages, msg],
                  updatedAt: Date.now(),
                }
              : sess
          ),
        })),

      // The newer copy of a session wins, but a reply left empty by a mid-stream save
      // is filled from the other copy (see mergeSessionCopies).
      mergeRemoteSessions: (remote) =>
        set((s) => ({ sessions: mergeSessionLists(s.sessions, pendingArchiveIds.size ? remote.filter((r) => !pendingArchiveIds.has(r.id)) : remote) })),

      appendEvent: (sessionId, msgId, event) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : { ...m, events: coalesceStreamEvents(m.events, [event]) }
              ),
            }
          ),
        })),

      appendEvents: (sessionId, msgId, events) => {
        if (!events.length) return;
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : { ...m, events: coalesceStreamEvents(m.events, events) }
              ),
            }
          ),
        }));
      },

      applyStreamBatch: (sessionId, msgId, events, content) => {
        if (!events.length && content === undefined) return;
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : {
                  ...m,
                  ...(events.length ? { events: coalesceStreamEvents(m.events, events) } : {}),
                  ...(content !== undefined ? { content } : {}),
                }
              ),
            }
          ),
        }));
      },

      updateMessageContent: (sessionId, msgId, content) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : { ...m, content }
              ),
            }
          ),
        })),

      updateMessageRunId: (sessionId, msgId, runId) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : { ...m, runId }
              ),
            }
          ),
        })),

      setMessageUsage: (sessionId, msgId, usage) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id !== sessionId ? sess : {
              ...sess,
              messages: sess.messages.map((m) =>
                m.id !== msgId ? m : { ...m, usage }
              ),
            }
          ),
        })),

      replaceMessages: (sessionId, messages) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, messages, updatedAt: Date.now() } : sess
          ),
        })),

      setSessionDisplayMode: (sessionId, displayMode) => set((s) => ({
        sessions: s.sessions.map((sess) => sess.id === sessionId ? { ...sess, displayMode, updatedAt: Date.now() } : sess),
      })),

      setSessionPinned: (sessionId, pinned) => {
        let changed: Session | undefined;
        set((s) => ({ sessions: s.sessions.map((session) => {
          if (session.id !== sessionId) return session;
          changed = { ...session, pinned, updatedAt: Date.now() };
          return changed;
        }) }));
        if (changed) pushSession(changed);
      },

      renameSession: (sessionId, title) => {
        const normalized = title.trim().slice(0, 120);
        if (!normalized) return;
        let changed: Session | undefined;
        set((s) => ({ sessions: s.sessions.map((session) => {
          if (session.id !== sessionId || session.title === normalized) return session;
          changed = { ...session, title: normalized, updatedAt: Date.now() };
          return changed;
        }) }));
        if (changed) pushSession(changed);
      },

      setActiveTab: (requested) => set((state) => {
        // While Code is off, every route into it (palette, file drop, menus) lands in Chat.
        // Research is a mode of the chat composer now, not a place of its own.
        // Pull requests are a section of Review now.
        let wanted: AppTab = requested === "research" ? "chat" : requested === "pulls" ? "review" : requested;
        // Design, Sites and Art are one Studio now; the old names open it on the matching kind.
        const legacyKind: StudioKind | undefined = requested === "design" ? "prototype" : requested === "sites" ? "site" : requested === "art" ? "image" : undefined;
        if (legacyKind) wanted = tabAllowed(state, requested) ? "studio" : "chat";
        const activeTab = tabAllowed(state, wanted) ? wanted : "chat";
        return {
          // Design and Routines belong to both shells, so they keep whichever is current;
          // every other tab says which shell the user is in.
          shellMode: isCodeTab(activeTab) ? "code" as const
            : ["chat", "research", "art", "memory"].includes(activeTab) ? "chat" as const
            : state.shellMode,
          activeTab,
          ...(legacyKind && activeTab === "studio" ? { studioKind: legacyKind } : {}),
        };
      }),
      setFeatureFlags: (featureFlags) => set((state) => {
        const next = { ...state, featureFlags };
        // A revoked feature must not leave the user parked on its screen.
        return tabAllowed(next, state.activeTab) || state.activeTab === "settings"
          ? { featureFlags }
          : { featureFlags, activeTab: "chat" as const, shellMode: "chat" as const };
      }),
      setCodeEnabled: (codeEnabled) => set((state) => codeEnabled ? { codeEnabled } : {
        codeEnabled,
        shellMode: "chat",
        cwd: null,
        activeTab: isCodeTab(state.activeTab) ? "chat" : state.activeTab,
      }),
      setShellMode: (shellMode) => set((state) => ({
        lastCodeCwd: state.cwd || state.lastCodeCwd,
        ...(shellMode === "code" && codeAvailable(state) && !state.cwd ? { cwd: state.lastCodeCwd } : {}),
        shellMode: shellMode === "code" && !codeAvailable(state) ? "chat" : shellMode,
        // Design (and its Sites subspace) plus Routines are shared. Keep those
        // contexts visible across the switch. Settings is a persistent utility
        // route opened from the account menu, so do not turn a shell switch into
        // a surprise redirect away from it.
        activeTab: state.activeTab === "settings" || SHELL_TABS[shellMode].includes(state.activeTab)
          ? state.activeTab
          : shellMode === "code" ? "dev" : "chat",
      })),
      setStudioKind: (studioKind) => set({ studioKind }),
      openStudio: (kind) => set((state) => tabAllowed(state, "studio")
        ? { activeTab: "studio" as const, studioKind: kind ?? state.studioKind }
        : {}),
      setMode:           (mode)              => set({ mode }),
      setCwd:            (cwd)               => set((state) => ({ cwd, lastCodeCwd: cwd || state.lastCodeCwd })),
      toggleSidebar:     ()                  => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      setUiScale:        (uiScale)           => set({ uiScale: Math.min(1.25, Math.max(0.9, uiScale)) }),
      setUiDensity:      (uiDensity)        => set({ uiDensity }),
      setAppearance:     (patch)            => set((s) => ({
        appearance: { ...DEFAULT_APPEARANCE, ...s.appearance, ...patch },
      })),
      resetAppearanceColors: ()             => set((s) => ({
        appearance: {
          ...DEFAULT_APPEARANCE,
          ...s.appearance,
          customAccent: undefined,
          customBackground: undefined,
          customSurface: undefined,
          customForeground: undefined,
        },
      })),
      setCommandPalette: (open)              => set({ commandPaletteOpen: open }),
      setStreaming: (sessionId, streaming, stop) => set((s) => ({
        streamingSessions: { ...s.streamingSessions, [sessionId]: streaming },
        stopStreams: { ...s.stopStreams, [sessionId]: streaming ? stop : undefined },
      })),

      setSidePanelTabs: (tabs) => set({ sidePanelTabs: tabs }),
      setActiveSideTabId: (id) => set({ activeSideTabId: id, sidePanelOpen: true }),
      setSidePanelOpen: (open) => set({ sidePanelOpen: open }),

      setConnections: (c) => set((s) => {
        const next = { ...s.connections, ...c };
        if (
          next.agentRuntime === s.connections.agentRuntime &&
          next.mempalace === s.connections.mempalace &&
          next.ollama === s.connections.ollama &&
          JSON.stringify(next.ollamaDetail ?? null) === JSON.stringify(s.connections.ollamaDetail ?? null)
        ) {
          return s;
        }
        return { connections: next };
      }),
      // D9 — a model pick belongs to the conversation in view. Writing it to the global
      // field alone is what made the choice leak into every other thread, so it is
      // recorded on the session as well. No session in view (a fresh shell, a tab with
      // no thread yet) leaves the field as a plain default rather than silently
      // attaching the choice to something unrelated.
      setSelectedModel:  (model)             => {
        const active = get().activeSession();
        set((s) => ({
          selectedModel: model,
          sessions: active
            ? s.sessions.map((session) => (session.id === active.id ? { ...session, model } : session))
            : s.sessions,
        }));
      },
      setSessionModel: (sessionId, model) => {
        const inView = get().activeSession()?.id === sessionId;
        set((s) => ({
          sessions: s.sessions.map((session) => (session.id === sessionId ? { ...session, model } : session)),
          ...(inView ? { selectedModel: model } : {}),
        }));
      },
      setProfileDefaultModel: (model) => set({ profileDefaultModel: model }),

      activeSession: (requestedExperience, requestedWorkspaceKey) => {
        const state = get();
        const experience = requestedExperience ?? experienceForTab(state.activeTab, state.studioKind);
        if (!experience) return null;
        const workspaceKey = experience === "code" ? ((requestedWorkspaceKey ?? state.cwd) || undefined) : undefined;
        const activeId = state.activeSessionIds[sessionScopeKey(experience, workspaceKey)];
        const active = state.sessions.find((session) => session.id === activeId);
        if (active && sessionMatches(active, experience, workspaceKey)) return active;
        return state.sessions.find((session) => sessionMatches(session, experience, workspaceKey)) ?? null;
      },
    }),
    {
      name: "memex-desktop",
      version: 12,
      storage: resilientLocalStorage,
      // mode is intentionally NOT persisted — it's a per-session intent, and a
      // sticky "swarm" silently turned greetings into build orchestration.
      // Each launch starts in the default "chat" mode.
      partialize: (s) => ({
        // Keep the active answer in renderer memory while it streams. Persisting
        // its full text and a duplicate copy in the event trace every UI batch
        // repeatedly serialized a growing transcript and could hit localStorage
        // quota, which in turn interrupted the same stream callback.
        // Conversations are saved per session in IndexedDB (session-db.ts); this
        // snapshot keeps only small UI state, so it always fits localStorage.
        activeSessionIds: s.activeSessionIds,
        workspaceDisplayModes: s.workspaceDisplayModes,
        workspaceRunPreferences: s.workspaceRunPreferences,
        activeTab: s.activeTab,
        shellMode: s.shellMode,
        codeEnabled: s.codeEnabled,
        studioKind: s.studioKind,
        cwd: s.cwd,
        lastCodeCwd: s.lastCodeCwd,
        sidebarOpen: s.sidebarOpen,
        uiScale: s.uiScale,
        uiDensity: s.uiDensity,
        appearance: s.appearance,
        selectedModel: s.selectedModel,
      }),
      // Drop any previously-persisted mode so existing installs reset to chat.
      // Snapshots written before drafts moved out still carry them; keep those,
      // with the dedicated drafts key taking precedence.
      merge: (persisted: any, current) => ({
        ...current,
        ...(persisted ?? {}),
        workspaceDrafts: { ...(persisted?.workspaceDrafts ?? {}), ...current.workspaceDrafts },
      }),
      migrate: (persisted: any, version) => {
        if (persisted && "mode" in persisted) delete persisted.mode;
        if (persisted && version < 2) {
          const oldActive = persisted.activeSessionId;
          persisted.sessions = (persisted.sessions ?? []).map((session: Session) => ({
            ...session,
            experience: session.experience ?? "chat",
          }));
          persisted.activeSessionIds = oldActive ? { chat: oldActive } : {};
          delete persisted.activeSessionId;
        }
        if (persisted && version < 3) {
          const activeIds = { ...(persisted.activeSessionIds ?? {}) };
          const legacyCodeId = activeIds.code;
          if (legacyCodeId) {
            const codeSession = (persisted.sessions ?? []).find((session: Session) => session.id === legacyCodeId);
            activeIds[sessionScopeKey("code", codeSession?.workspaceKey)] = legacyCodeId;
            delete activeIds.code;
          }
          persisted.activeSessionIds = activeIds;
        }
        // Earlier builds defaulted every experience to the 27B general model.
        // Move only that old default to the responsive Code default; a user who
        // picked any other model keeps their explicit choice.
        if (persisted && version < 4 && persisted.selectedModel === "qwen3.6:27b") {
          persisted.selectedModel = "qwen3:14b";
        }
        if (persisted && version < 5) {
          persisted.shellMode = ["dev", "skills", "eval", "pulls"].includes(persisted.activeTab) ? "code" : "chat";
        }
        if (persisted && version < 6) {
          persisted.designSurface = persisted.activeTab === "sites" ? "sites" : "product";
          if (persisted.activeTab === "sites") persisted.activeTab = "design";
        }
        if (persisted && version < 7) persisted.workspaceRunPreferences = {};
        if (persisted && version < 8) {
          persisted.uiScale = typeof persisted.uiScale === "number" ? persisted.uiScale : 1;
          persisted.uiDensity = persisted.uiDensity === "compact" ? "compact" : "comfortable";
        }
        if (persisted && version < 9) persisted.workspaceDrafts = persisted.workspaceDrafts ?? {};
        if (persisted && version < 10) {
          // Code is opt-in for new installs. An install that has already used it keeps it.
          const usedCode = (persisted.sessions ?? []).some((session: Session) => session.experience === "code")
            || ["dev", "skills", "eval", "pulls", "loadout"].includes(persisted.activeTab)
            || persisted.shellMode === "code"
            || Boolean(persisted.cwd);
          persisted.codeEnabled = usedCode;
        }
        if (persisted && version < 11) foldResearchIntoChat(persisted);
        if (persisted && version < 12) foldDesignIntoStudio(persisted);
        if (persisted) {
          persisted.appearance = { ...DEFAULT_APPEARANCE, ...(persisted.appearance ?? {}) };
        }
        return persisted;
      },
    }
  )
);

// ---------------------------------------------------------------------------
// Conversation persistence (IndexedDB, one record per session)
// ---------------------------------------------------------------------------
const sessionPersister = typeof indexedDB === "undefined" ? null : createSessionPersister(indexedDbBackend());
if (sessionPersister) {
  useStore.subscribe((state, previous) => {
    if (state.sessions !== previous.sessions || state.streamingSessions !== previous.streamingSessions) {
      sessionPersister.schedule(persistedSessions(state.sessions, state.streamingSessions));
    }
  });
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => { void sessionPersister.flush(); });
}

/**
 * Load saved conversations from IndexedDB and merge them into the store (with any
 * still held by an older localStorage snapshot), then start saving. Call once at
 * startup, before merging the runtime's copies.
 */
export async function hydrateSavedSessions(): Promise<void> {
  if (!sessionPersister) return;
  try {
    const rows = await indexedDbBackend().loadAll();
    const saved: Session[] = [];
    for (const row of rows) { try { saved.push(JSON.parse(row.json)); } catch { /* skip a corrupt record */ } }
    sessionPersister.markWritten(saved);
    if (saved.length) useStore.setState((s) => ({ sessions: mergeSessionLists(s.sessions, saved) }));
  } catch (error) {
    console.warn("Memex could not load saved conversations", error);
  }
  const state = useStore.getState();
  sessionPersister.schedule(persistedSessions(state.sessions, state.streamingSessions));
  await sessionPersister.enable();
}
