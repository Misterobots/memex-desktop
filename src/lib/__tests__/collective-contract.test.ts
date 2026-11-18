import { afterEach, describe, expect, it, vi } from "vitest";
import { MODE_FLAGS, MODE_LABELS, modeLabel } from "../../types/memex";
import { normalizeSSEDelta, runRoleModels, runRoleRoutes, streamChat } from "../sse-stream";

afterEach(() => vi.unstubAllGlobals());

describe("Pioneer activity survives the trip to the roster", () => {
  it("keeps worker identity and event label on a tool event's data payload", () => {
    // The runtime stamps every worker event with worker_id + pioneer_name (2026-10-05
    // fix). The roster reducer reads them off event.data, so the normaliser must not
    // drop them while renaming the type — a tool_start that arrives as data-less
    // tool_call_start text is invisible to a Pioneer card.
    const event = normalizeSSEDelta({
      type: "tool_start", tool_name: "write_file", tool_call_id: "c1",
      worker_id: "w-3", pioneer_name: "Babbage", event_type: "tool",
      content: "write_file /workspace/user_projects/app/src/index.css",
    });
    expect(event?.type).toBe("tool_call_start");
    expect(event?.content).toBe("write_file /workspace/user_projects/app/src/index.css");
    expect(event?.data).toMatchObject({
      type: "tool_start", worker_id: "w-3", pioneer_name: "Babbage", event_type: "tool",
    });
    expect(event?.pioneer_name).toBe("Babbage");
  });

  it("keeps a worker-labelled thinking event readable", () => {
    const event = normalizeSSEDelta({
      type: "agent_event", content: "I will add the config directory first.",
      worker_id: "w-3", pioneer_name: "Babbage", agent_name: "swarm:architect", event_type: "thinking",
    });
    expect(event?.type).toBe("agent_event");
    expect(event?.data).toMatchObject({ worker_id: "w-3", event_type: "thinking" });
  });

  it("keeps bounded user-facing progress chunks attributed to their worker", () => {
    const event = normalizeSSEDelta({
      type: "agent_event", content: "I am checking the project files.",
      worker_id: "w-8", pioneer_name: "Ada", agent_name: "swarm:coder", event_type: "progress",
    });
    expect(event).toMatchObject({ type: "agent_event", content: "I am checking the project files.", pioneer_name: "Ada" });
    expect(event?.data).toMatchObject({ worker_id: "w-8", event_type: "progress" });
  });

  it("keeps a nested DevHarness activity payload attributable and readable", () => {
    // `_run_subagent` records attribution in StreamChunk.data. The Python
    // serializer lifts those fields before this normalizer sees the delta.
    const event = normalizeSSEDelta({
      type: "agent_event", content: "I will inspect the stream adapter.",
      data: { worker_id: "w-7", pioneer_name: "Knuth", event_type: "thinking" },
      worker_id: "w-7", pioneer_name: "Knuth", event_type: "thinking",
    });
    expect(event?.content).toBe("I will inspect the stream adapter.");
    expect(event?.data).toMatchObject({ worker_id: "w-7", pioneer_name: "Knuth", event_type: "thinking" });
  });
});

describe("Collective terminology and legacy wire compatibility", () => {
  it("labels legacy swarm values as Collective without changing serialization", () => {
    expect(MODE_LABELS.swarm).toBe("Collective");
    expect(modeLabel("swarm")).toBe("Collective");
    expect(modeLabel("future-mode")).toBe("future-mode");
    const saved = JSON.parse('{"mode":"swarm","events":[]}');
    expect(modeLabel(saved.mode)).toBe("Collective");
    expect(JSON.stringify(saved)).toBe('{"mode":"swarm","events":[]}');
    expect(MODE_FLAGS.swarm).toEqual({ swarm_mode: true, research_mode: true });
    expect(MODE_FLAGS.plan).toEqual({ swarm_mode: true, ultraplan_mode: true });
    // Perspective Research Mode only engages when research_mode reaches the
    // coordinator. Code is the single agent (DevHarness): it sends dev_mode only.
    expect(MODE_FLAGS.research).toEqual({ research_mode: true });
    expect(MODE_FLAGS.code).toEqual({ dev_mode: true });
    expect(MODE_LABELS.code).toBe("Code");
  });

  it("sends the legacy swarm model sentinel and swarm_mode to the runtime", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    // The sentinel is named here by the caller, not substituted by streamChat: after
    // D3c the transport refuses a turn with no resolved model, because the runtime
    // reads this field as the model to bind every swarm role to.
    await new Promise<void>((resolve, reject) => streamChat({
      messages: [{ role: "user", content: "Build a local example" }],
      model: "swarm",
      mode: "swarm", modeFlags: MODE_FLAGS.swarm, sessionId: "legacy-session",
      onEvent: vi.fn(), onDone: resolve, onError: reject,
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: "swarm", swarm_mode: true, research_mode: true, memory_enabled: true, session_id: "legacy-session" });
    expect(JSON.stringify(body)).not.toContain("collective");
  });

  it("serializes a Collective debate as an explicit continuation contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    await new Promise<void>((resolve, reject) => streamChat({
      messages: [{ role: "user", content: "Debate it out" }],
      model: "qwen3:14b", mode: "swarm", modeFlags: MODE_FLAGS.swarm,
      collectiveDebate: { parentCoordinationId: "coord-12345678", focus: "prioritize cost" },
      onEvent: vi.fn(), onDone: resolve, onError: reject,
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      debate_mode: true,
      parent_coordination_id: "coord-12345678",
      debate_focus: "prioritize cost",
      swarm_mode: true,
      research_mode: true,
    });
  });

  it("refuses a turn with no resolved model rather than substituting a placeholder", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();

    // Absent, empty and whitespace-only all count as unresolved. The old
    // `opts.model || "swarm"` turned all three into a model id the runtime would
    // happily bind every swarm role to, so the refusal has to cover all three.
    for (const model of [undefined, "", "   "]) {
      onError.mockClear();
      await new Promise<void>((resolve) => streamChat({
        messages: [{ role: "user", content: "Build something" }],
        model: model as string,
        mode: "swarm", modeFlags: MODE_FLAGS.swarm, onEvent: vi.fn(), onDone: resolve, onError,
      }));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(String(onError.mock.calls[0][0])).toContain("No model selected");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a standard Code turn to the single agent, not the coordinator", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    await new Promise<void>((resolve, reject) => streamChat({
      messages: [{ role: "user", content: "Fix the failing resolver test" }],
      model: "qwen3:14b",
      mode: "code", modeFlags: MODE_FLAGS.code, sessionId: "code-session",
      workspaceKey: "C:/alpha", onEvent: vi.fn(), onDone: resolve, onError: reject,
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ dev_mode: true });
    expect(body.code_coordinator).toBeUndefined();
    expect(body.swarm_mode).toBeUndefined();
    expect(body.research_mode).toBeUndefined();
    expect(body.gauntlet_mode).toBeUndefined();
  });

  it("serializes an explicit general routing hint when provided", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    await new Promise<void>((resolve, reject) => streamChat({
      messages: [{ role: "user", content: "Prepare a repeatable checklist" }],
      model: "qwen3:14b",
      mode: "chat", modeFlags: {}, skill: "general", sessionId: "routine-session",
      onEvent: vi.fn(), onDone: resolve, onError: reject,
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.skill).toBe("general");
  });
});

describe("D1c per-role map on the wire", () => {
  it("sends a routed role only as its lane route, and an unrouted role (e.g. an API model) as role_models", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    await new Promise<void>((resolve, reject) => streamChat({
      messages: [{ role: "user", content: "Split this across the team" }],
      model: "qwen3.6:27b",
      roleModels: { coder: "qwen3-coder:30b", verifier: "qwen3:8b" },
      roleRoutes: {
        coder: { engine_id: "ollama-coder", engine_kind: "ollama", base_url: "http://127.0.0.1:11435", model: "qwen3-coder:30b" },
      },
      mode: "swarm", modeFlags: MODE_FLAGS.swarm, sessionId: "role-map",
      onEvent: vi.fn(), onDone: resolve, onError: reject,
    }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("qwen3.6:27b");
    expect(body.role_models).toEqual({ verifier: "qwen3:8b" });
    expect(body.role_routes).toEqual({
      coder: { engine_id: "ollama-coder", engine_kind: "ollama", base_url: "http://127.0.0.1:11435", model: "qwen3-coder:30b" },
    });
  });

  it("resolves lane-aware role routes only from the desktop main-process bridge", async () => {
    await expect(runRoleRoutes()).resolves.toEqual({});
    const failing = vi.fn().mockRejectedValue(new Error("routing unavailable"));
    vi.stubGlobal("window", { memex: { routing: { runRoutes: failing } } });
    await expect(runRoleRoutes()).resolves.toEqual({});
    expect(failing).toHaveBeenCalledTimes(1);
    const routes = { researcher: { engine_id: "gpu1", engine_kind: "ollama", base_url: "http://127.0.0.1:11435", model: "qwen3:14b" } };
    vi.stubGlobal("window", { memex: { routing: { runRoutes: async () => routes } } });
    await expect(runRoleRoutes()).resolves.toEqual(routes);
  });

  it("omits role_models when the table named no role, rather than sending an empty object", async () => {
    for (const roleModels of [undefined, {}]) {
      // A fresh mock and a fresh Response per case: one body stream cannot be read twice.
      const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n"));
      vi.stubGlobal("fetch", fetchMock);
      await new Promise<void>((resolve, reject) => streamChat({
        messages: [{ role: "user", content: "Explain the plan" }],
        model: "qwen3:14b", roleModels,
        mode: "chat", modeFlags: {}, sessionId: "no-role-map",
        onEvent: vi.fn(), onDone: resolve, onError: reject,
      }));
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).not.toHaveProperty("role_models");
    }
  });

  it("sends nothing it could not read from the bridge", async () => {
    // This suite runs without a DOM, so `window` is genuinely absent here — the
    // same shape as the web build. An absent bridge, a rejected read, and a
    // readable table must answer {} , {} , and the real map: the field may only
    // ever carry assignments someone actually made.
    await expect(runRoleModels()).resolves.toEqual({});

    const failing = vi.fn().mockRejectedValue(new Error("routing unavailable"));
    vi.stubGlobal("window", { memex: { routing: { runMap: failing } } });
    await expect(runRoleModels()).resolves.toEqual({});
    expect(failing).toHaveBeenCalledTimes(1);

    vi.stubGlobal("window", { memex: { routing: { runMap: async () => ({ coder: "qwen3-coder:30b" }) } } });
    await expect(runRoleModels()).resolves.toEqual({ coder: "qwen3-coder:30b" });
  });
});

describe("durable Collective cancellation", () => {
  it("stops the coordinator by its streamed id when the visible stream is cancelled", async () => {
    const request = vi.fn().mockResolvedValue({ status: 200, statusText: "OK", headers: {}, body: "" });
    let onNativeEvent: ((event: { kind: string; value?: unknown }) => void) | undefined;
    const cancelNative = vi.fn();
    vi.stubGlobal("window", {
      memex: {
        api: {
          request,
          stream: vi.fn((_id, _request, onEvent) => { onNativeEvent = onEvent; return cancelNative; }),
        },
      },
    });
    const stop = streamChat({
      messages: [{ role: "user", content: "Run the two perspectives" }],
      model: "qwen3:14b", mode: "swarm", modeFlags: MODE_FLAGS.swarm,
      onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });

    const wire = `data: ${JSON.stringify({ choices: [{ delta: { type: "collective_run", coordination_id: "coord-cancel-test" } }] })}\n\n`;
    onNativeEvent?.({ kind: "chunk", value: new TextEncoder().encode(wire).buffer });
    stop();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(cancelNative).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringMatching(/\/v1\/tasks\/coord-cancel-test\/stop$/),
      method: "POST",
    }));
  });
});
