import { beforeEach, describe, expect, it, vi } from "vitest";
import { coalesceStreamEvents, foldDesignIntoStudio, foldResearchIntoChat, persistedSessions, quotaSafeStorage, useStore } from "../store";

describe("experience-owned sessions", () => {
  it("restores the last Code folder after the Chat shell clears its own workspace scope", () => {
    useStore.setState({ codeEnabled: true, cwd: "C:/acceptance", lastCodeCwd: null });
    useStore.getState().setShellMode("chat");
    useStore.getState().setCwd(null);
    expect(useStore.getState().cwd).toBeNull();
    useStore.getState().setShellMode("code");
    expect(useStore.getState().cwd).toBe("C:/acceptance");
    expect(useStore.getState().lastCodeCwd).toBe("C:/acceptance");
  });
  it("applies workspace verbosity before a thread exists and isolates Code projects", () => {
    useStore.getState().setWorkspaceDisplayMode("sites", undefined, "thought");
    useStore.getState().setWorkspaceDisplayMode("code", "C:/alpha", "summary");
    useStore.getState().createSession("sites");
    useStore.getState().createSession("code", "C:/alpha");
    useStore.getState().createSession("code", "C:/beta");
    expect(useStore.getState().activeSession("sites")?.displayMode).toBe("thought");
    expect(useStore.getState().activeSession("code", "C:/alpha")?.displayMode).toBe("summary");
    expect(useStore.getState().activeSession("code", "C:/beta")?.displayMode).toBe("normal");
  });

  it("stores drafts by task scope and clears only the submitted draft", () => {
    useStore.getState().setWorkspaceDraft("code:C:/alpha:new", "finish the parser");
    useStore.getState().setWorkspaceDraft("code:C:/beta:new", "review the tests");
    useStore.getState().clearWorkspaceDraft("code:C:/alpha:new");

    expect(useStore.getState().workspaceDrafts["code:C:/alpha:new"]).toBeUndefined();
    expect(useStore.getState().workspaceDrafts["code:C:/beta:new"]).toBe("review the tests");
  });
  it("keeps run controls independent for each workspace", () => {
    useStore.getState().setWorkspaceRunPreferences("research", undefined, { outputDetail: "high", reasoningSummary: "detailed" });
    useStore.getState().setWorkspaceRunPreferences("code", "C:/alpha", { reasoningEffort: "high" });
    expect(useStore.getState().workspaceRunPreferences.research).toMatchObject({ outputDetail: "high", reasoningSummary: "detailed", reasoningEffort: "medium" });
    expect(useStore.getState().workspaceRunPreferences["code:C:/alpha"]).toMatchObject({ outputDetail: "medium", reasoningSummary: "auto", reasoningEffort: "high" });
  });
  beforeEach(() => {
    useStore.setState({
      sessions: [],
      activeSessionIds: {},
      workspaceDisplayModes: {},
      workspaceRunPreferences: {},
      workspaceDrafts: {},
      activeTab: "chat",
      shellMode: "chat",
      codeEnabled: false,
      featureFlags: null,
      cwd: "",
      uiScale: 1,
      uiDensity: "comfortable",
      streamingSessions: {},
      stopStreams: {},
    });
  });

  it("keeps Chat, Research, Goals, and Design conversations separate", () => {
    const chatId = useStore.getState().createSession("chat");
    const researchId = useStore.getState().createSession("research");
    const goalId = useStore.getState().createSession("goals");
    const designId = useStore.getState().createSession("design");

    expect(useStore.getState().activeSession("chat")?.id).toBe(chatId);
    expect(useStore.getState().activeSession("research")?.id).toBe(researchId);
    expect(useStore.getState().activeSession("goals")?.id).toBe(goalId);
    expect(useStore.getState().activeSession("design")?.id).toBe(designId);
  });

  it("isolates Code conversations by project folder", () => {
    const first = useStore.getState().createSession("code", "C:\\work\\alpha");
    const second = useStore.getState().createSession("code", "C:\\work\\beta");

    expect(useStore.getState().activeSession("code", "C:\\work\\alpha")?.id).toBe(first);
    expect(useStore.getState().activeSession("code", "C:\\work\\beta")?.id).toBe(second);
    expect(useStore.getState().activeSession("code", "C:\\work\\missing")).toBeNull();
  });

  it("remembers a different active Code thread for each project", () => {
    const alphaFirst = useStore.getState().createSession("code", "C:\\work\\alpha");
    useStore.getState().createSession("code", "C:\\work\\alpha");
    useStore.getState().setActiveSession(alphaFirst, "code");
    const beta = useStore.getState().createSession("code", "C:\\work\\beta");

    expect(useStore.getState().activeSession("code", "C:\\work\\alpha")?.id).toBe(alphaFirst);
    expect(useStore.getState().activeSession("code", "C:\\work\\beta")?.id).toBe(beta);
  });

  it("tracks concurrent streams by their owning session", () => {
    const chatId = useStore.getState().createSession("chat");
    const goalId = useStore.getState().createSession("goals");
    const stop = () => undefined;

    useStore.getState().setStreaming(chatId, true, stop);

    expect(useStore.getState().streamingSessions[chatId]).toBe(true);
    expect(useStore.getState().streamingSessions[goalId]).not.toBe(true);
    expect(useStore.getState().stopStreams[chatId]).toBe(stop);
  });

  it("appends a batch of streamed events in one session update", () => {
    const id = useStore.getState().createSession("chat");
    useStore.getState().addMessage(id, { id: "assistant", role: "assistant", content: "", events: [], timestamp: 1 } as never);
    const first = { type: "message", content: "Hello" } as const;
    const second = { type: "thought", content: "Working" } as const;

    useStore.getState().appendEvents(id, "assistant", [first, second]);

    expect(useStore.getState().sessions.find((session) => session.id === id)?.messages[0].events).toEqual([first, second]);
  });

  it("coalesces adjacent generation_delta events of the same channel while preserving tool boundaries", () => {
    const events = coalesceStreamEvents(
      [{ type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "First " } }],
      [
        { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "thought." } },
        { type: "log", content: "", data: { type: "generation_delta", channel: "text", text: "Hello " } },
        { type: "log", content: "", data: { type: "generation_delta", channel: "text", text: "world!" } },
        { type: "tool_call_start", content: "run_command started.", data: { tool_name: "run_command", tool_call_id: "c1" } },
        { type: "log", content: "", data: { type: "generation_delta", channel: "text", text: "After tool." } },
      ],
    );

    expect(events).toHaveLength(4);
    expect((events[0].data as any).text).toBe("First thought.");
    expect((events[1].data as any).text).toBe("Hello world!");
    expect(events[2].type).toBe("tool_call_start");
    expect((events[3].data as any).text).toBe("After tool.");
  });

  it("keeps parallel sub-agents' thinking apart instead of folding it into the first worker", () => {
    const think = (worker_id: string, text: string) => ({
      type: "log" as const, content: "", agent_name: `${worker_id} (researcher)`, pioneer_name: worker_id,
      data: { type: "generation_delta", channel: "thinking", text, worker_id, pioneer_name: worker_id, status: "running" },
    });
    // Three Task workers stream at once, so their tokens interleave on the wire.
    const out = coalesceStreamEvents([], [
      think("ada", "A1 "), think("bob", "B1 "), think("cy", "C1 "), think("ada", "A2"), think("bob", "B2"), think("cy", "C2"),
    ]);
    const byWorker = (id: string) => out.filter((e) => (e.data as any).worker_id === id).map((e) => (e.data as any).text).join("");
    expect(byWorker("ada")).toBe("A1 A2");
    expect(byWorker("bob")).toBe("B1 B2");
    expect(byWorker("cy")).toBe("C1 C2");
    // Same worker, adjacent: still one event.
    expect(coalesceStreamEvents([], [think("ada", "x"), think("ada", "y")])).toHaveLength(1);
  });

  it("keeps the active response out of repeated localStorage snapshots until the stream finishes", () => {
    const session = {
      id: "streaming-session", title: "", experience: "chat", messages: [
        { id: "user", role: "user", content: "question", events: [] },
        { id: "assistant", role: "assistant", content: "", events: [] },
      ],
    } as any;
    const longAnswer = "live-response-".repeat(2_000);
    const live = { ...session, messages: [...session.messages] };
    live.messages[1] = { ...live.messages[1], content: longAnswer, events: [{ type: "message", content: longAnswer }] };

    const duringStream = persistedSessions([live], { "streaming-session": true });
    expect(JSON.stringify(duringStream)).not.toContain("live-response-");
    expect(live.messages[1].content).toBe(longAnswer);

    const completed = persistedSessions([live], {});
    expect(JSON.stringify(completed)).toContain("live-response-");
  });

  it("does not let a localStorage quota error interrupt conversation state updates", () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn(() => {
      throw new DOMException("storage full", "QuotaExceededError");
    }), removeItem: vi.fn() };
    const safeStorage = quotaSafeStorage(storage);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(() => safeStorage.setItem("memex-desktop", "large state")).not.toThrow();
    expect(storage.setItem).toHaveBeenCalledWith("memex-desktop", "large state");
    warn.mockRestore();
    vi.restoreAllMocks();
  });

  it("does not expose a Chat session on a non-conversational destination", () => {
    useStore.getState().createSession("chat");
    useStore.getState().setActiveTab("memory");

    expect(useStore.getState().activeSession()).toBeNull();
  });

  it("clamps the global UI scale and keeps density as a persisted preference", () => {
    useStore.getState().setUiScale(2);
    expect(useStore.getState().uiScale).toBe(1.25);
    useStore.getState().setUiScale(0.1);
    expect(useStore.getState().uiScale).toBe(0.9);
    useStore.getState().setUiDensity("compact");
    expect(useStore.getState().uiDensity).toBe("compact");
  });

  it("switches between focused shells while preserving shared Design and Routines destinations", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setActiveTab("design");
    useStore.getState().setShellMode("code");
    expect(useStore.getState()).toMatchObject({ shellMode: "code", activeTab: "studio", studioKind: "prototype" });

    useStore.getState().setActiveTab("research");
    useStore.getState().setShellMode("code");
    expect(useStore.getState()).toMatchObject({ shellMode: "code", activeTab: "dev" });

    useStore.getState().setActiveTab("goals");
    useStore.getState().setShellMode("chat");
    expect(useStore.getState()).toMatchObject({ shellMode: "chat", activeTab: "goals" });

    useStore.getState().setActiveTab("sites");
    useStore.getState().setShellMode("code");
    expect(useStore.getState()).toMatchObject({ shellMode: "code", activeTab: "studio", studioKind: "site" });
  });

  it("keeps Code unreachable until it is enabled, from every route", () => {
    useStore.getState().setActiveTab("dev");
    expect(useStore.getState().activeTab).toBe("chat");
    useStore.getState().setActiveTab("loadout");
    expect(useStore.getState().activeTab).toBe("chat");
    useStore.getState().setShellMode("code");
    expect(useStore.getState().shellMode).toBe("chat");
  });

  it("migrating from 10 folds Research threads into Chat and keeps their open conversation", async () => {
    const out: any = foldResearchIntoChat({
      activeTab: "research",
      sessions: [{ id: "r1", experience: "research", messages: [] }, { id: "c1", experience: "chat", messages: [] }],
      activeSessionIds: { research: "r1" },
    });
    expect(out.sessions.map((x: any) => x.experience)).toEqual(["chat", "chat"]);
    expect(out.activeTab).toBe("chat");
    expect(out.activeSessionIds).toEqual({ chat: "r1" });
  });

  it("the old Design, Sites and Art tabs open Studio on the matching kind, and the kind picks the conversation bucket", () => {
    useStore.getState().setActiveTab("art");
    expect(useStore.getState()).toMatchObject({ activeTab: "studio", studioKind: "image" });
    const id = useStore.getState().createSession();
    expect(useStore.getState().sessions.find((x) => x.id === id)?.experience).toBe("design");
    useStore.getState().openStudio("site");
    expect(useStore.getState()).toMatchObject({ activeTab: "studio", studioKind: "site" });
    const siteId = useStore.getState().createSession();
    expect(useStore.getState().sessions.find((x) => x.id === siteId)?.experience).toBe("sites");
  });

  it("Studio stays reachable while either Design or Art is allowed, and closes when both are revoked", () => {
    useStore.getState().setFeatureFlags({ design: false });
    useStore.getState().setActiveTab("studio");
    expect(useStore.getState().activeTab).toBe("studio");
    useStore.getState().setFeatureFlags({ design: false, art: false });
    expect(useStore.getState().activeTab).toBe("chat");
  });

  it("migrating from 11 turns the old Design, Sites and Art tabs into Studio kinds", () => {
    expect(foldDesignIntoStudio({ activeTab: "art" })).toMatchObject({ activeTab: "studio", studioKind: "image" });
    expect(foldDesignIntoStudio({ activeTab: "design", designSurface: "sites" })).toMatchObject({ activeTab: "studio", studioKind: "site" });
    expect(foldDesignIntoStudio({ activeTab: "sites" })).toMatchObject({ activeTab: "studio", studioKind: "site" });
    const plain = foldDesignIntoStudio({ activeTab: "chat", designSurface: "product" });
    expect(plain).toMatchObject({ activeTab: "chat", studioKind: "prototype" });
    expect("designSurface" in plain).toBe(false);
  });

  it("Research is no longer a place: asking for it lands in Chat", () => {
    useStore.getState().setActiveTab("research");
    expect(useStore.getState().activeTab).toBe("chat");
  });

  it("a revoked backend feature makes its tab unreachable and moves the user off it", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setActiveTab("memory");
    useStore.getState().setFeatureFlags({ memory: false });
    expect(useStore.getState().activeTab).toBe("chat");
    useStore.getState().setActiveTab("memory");
    expect(useStore.getState().activeTab).toBe("chat");
    useStore.getState().setActiveTab("studio");
    expect(useStore.getState().activeTab).toBe("studio");
  });

  it("the backend can switch Code off even when the user turned it on, without erasing their choice", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setActiveTab("dev");
    useStore.getState().setFeatureFlags({ code: false });
    expect(useStore.getState()).toMatchObject({ codeEnabled: true, activeTab: "chat", shellMode: "chat" });
    useStore.getState().setFeatureFlags({ code: true });
    useStore.getState().setActiveTab("dev");
    expect(useStore.getState().activeTab).toBe("dev");
  });

  it("unreadable permissions (null) restrict nothing", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setFeatureFlags(null);
    useStore.getState().setActiveTab("memory");
    expect(useStore.getState().activeTab).toBe("memory");
  });

  it("turning Code off leaves a code tab and drops the project", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setActiveTab("dev");
    useStore.setState({ cwd: "C:/proj" });
    useStore.getState().setCodeEnabled(false);
    expect(useStore.getState()).toMatchObject({ codeEnabled: false, shellMode: "chat", activeTab: "chat", cwd: null });
  });

  it("keeps Settings open across shell changes", () => {
    useStore.setState({ codeEnabled: true });
    useStore.getState().setActiveTab("settings");
    useStore.getState().setShellMode("code");

    expect(useStore.getState()).toMatchObject({ shellMode: "code", activeTab: "settings" });
  });

  it("titles a new thread from its first user prompt", () => {
    const id = useStore.getState().createSession("research");
    useStore.getState().addMessage(id, {
      id: "message-1",
      role: "user",
      content: "Compare durable job queue designs for this system",
      events: [],
      timestamp: Date.now(),
      mode: "research",
    });

    expect(useStore.getState().activeSession("research")?.title).toBe("Compare durable job queue designs for this system");
  });

  it("keeps a conversation pin on the canonical session record", () => {
    const id = useStore.getState().createSession("chat");
    useStore.getState().addMessage(id, { id: "message-1", role: "user", content: "Keep this thread", events: [], timestamp: 1, mode: "chat" });
    const before = useStore.getState().sessions.find((session) => session.id === id)!.updatedAt!;
    useStore.getState().setSessionPinned(id, true);
    const pinned = useStore.getState().sessions.find((session) => session.id === id)!;
    expect(pinned.pinned).toBe(true);
    expect(pinned.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it("renames a conversation through the canonical session record", () => {
    const id = useStore.getState().createSession("chat");
    useStore.getState().renameSession(id, "  Architecture decisions  ");

    expect(useStore.getState().sessions.find((session) => session.id === id)?.title).toBe("Architecture decisions");
    useStore.getState().renameSession(id, "   ");
    expect(useStore.getState().sessions.find((session) => session.id === id)?.title).toBe("Architecture decisions");
  });
});

/**
 * D9: the model belongs to the conversation.
 *
 * Before this, `selectedModel` was one global field, so a pick made on one thread was
 * the model for every thread — and a thread restored from an older store silently
 * inherited whatever was last used elsewhere. The owner's rule is that the choice is
 * persistent per session, and a *new* session displays the active profile's default
 * without recording it as a user choice. This lets a late profile read correct the
 * visible default while preserving sessions the user explicitly selected.
 *
 * These assert both directions, because the bug has two halves: a choice leaking
 * forward onto other threads, and a profile default arriving late and overwriting a
 * thread that had already been chosen.
 */
describe("per-session model selection", () => {
  const modelOf = (id: string) => useStore.getState().sessions.find((s) => s.id === id)?.model;

  beforeEach(() => {
    useStore.setState({
      selectedModel: "qwen3:14b",
      profileDefaultModel: "qwen3:14b",
    });
  });

  it("attaches a pick to its thread while new threads inherit the profile default", () => {
    const first = useStore.getState().createSession("chat");
    useStore.getState().setSelectedModel("qwen3-coder:30b");
    const second = useStore.getState().createSession("chat");

    expect(modelOf(first)).toBe("qwen3-coder:30b");
    // The new thread displays the profile default but does not pin it as a user choice.
    expect(modelOf(second)).toBeUndefined();
    expect(useStore.getState().selectedModel).toBe("qwen3:14b");
  });

  it("switching threads switches the model, and switching back restores it", () => {
    const a = useStore.getState().createSession("chat");
    useStore.getState().setSelectedModel("model-a");
    const b = useStore.getState().createSession("chat");
    useStore.getState().setSelectedModel("model-b");

    useStore.getState().setActiveSession(a);
    expect(useStore.getState().selectedModel).toBe("model-a");
    useStore.getState().setActiveSession(b);
    expect(useStore.getState().selectedModel).toBe("model-b");
  });

  it("a thread with no choice of its own inherits the profile default, not the last pick", () => {
    const chosen = useStore.getState().createSession("chat");
    useStore.getState().setSelectedModel("model-a");

    // New sessions keep the default implicit until the user chooses a model.
    const legacy = useStore.getState().createSession("chat");
    expect(modelOf(legacy)).toBeUndefined();

    useStore.getState().setActiveSession(legacy);
    expect(useStore.getState().selectedModel).toBe("qwen3:14b");
    useStore.getState().setActiveSession(chosen);
    expect(useStore.getState().selectedModel).toBe("model-a");
  });

  it("assigning a model to a thread that is not in view leaves the selection alone", () => {
    const a = useStore.getState().createSession("chat");
    useStore.getState().createSession("chat"); // b is now the thread in view

    useStore.getState().setSessionModel(a, "model-a");

    expect(modelOf(a)).toBe("model-a");
    expect(useStore.getState().selectedModel).toBe("qwen3:14b");
    useStore.getState().setActiveSession(a);
    expect(useStore.getState().selectedModel).toBe("model-a");
  });

  it("lets a late profile default replace the implicit seed, not an explicit choice", () => {
    useStore.getState().setProfileDefaultModel("qwen3:8b");
    const id = useStore.getState().createSession("chat");

    expect(modelOf(id)).toBeUndefined();
    expect(useStore.getState().selectedModel).toBe("qwen3:8b");

    useStore.getState().setProfileDefaultModel("qwen3:14b");
    useStore.getState().setActiveSession(id);
    expect(modelOf(id)).toBeUndefined();
    expect(useStore.getState().selectedModel).toBe("qwen3:14b");

    useStore.getState().setSelectedModel("qwen3-coder:30b");
    useStore.getState().setProfileDefaultModel("gemma4:e4b");
    expect(modelOf(id)).toBe("qwen3-coder:30b");
    expect(useStore.getState().selectedModel).toBe("qwen3-coder:30b");
  });

  it("carries a thread's model across a rehydrate, and re-reads the profile default", () => {
    // The restart path: zustand restores `sessions` from storage (each with its model)
    // but not `profileDefaultModel`, which the picker seeds again from the active
    // profile on load. Asserted through behaviour rather than by reaching into the
    // persist options, which are not attached where no storage exists.
    const a = useStore.getState().createSession("chat");
    useStore.getState().setSelectedModel("model-a");
    const stored = JSON.parse(JSON.stringify(useStore.getState().sessions));

    useStore.setState({ sessions: [], activeSessionIds: {}, selectedModel: "qwen3:14b", profileDefaultModel: "" });
    useStore.setState({ sessions: stored, activeSessionIds: { chat: a } });

    expect(modelOf(a)).toBe("model-a");
    expect(useStore.getState().selectedModel).toBe("qwen3:14b");

    // The profile answers, the default lands, and the thread that had chosen keeps its
    // own pick rather than being overwritten by it.
    useStore.getState().setProfileDefaultModel("qwen3:8b");
    expect(modelOf(a)).toBe("model-a");
  });
});

describe("coalescing Collective worker progress", () => {
  it("stores one event per uninterrupted run of a worker's progress tokens", () => {
    const tok = (worker_id: string, content: string) => ({
      type: "log" as const, content, agent_name: worker_id, data: { type: "agent_event", event_type: "progress", worker_id, content },
    });
    const out = coalesceStreamEvents([], [tok("a", "of"), tok("a", " wins"), tok("b", "x"), tok("a", " is")]);
    expect(out.map((e) => e.content)).toEqual(["of wins", "x", " is"]);
    expect((out[0].data as { content: string }).content).toBe("of wins");
  });
});
