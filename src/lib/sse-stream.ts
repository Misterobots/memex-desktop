import { withFriendly } from "./friendly-errors";
import { getAgentRuntime } from "./runtime-urls";
import { desktop }         from "./desktop";
import { dropApprovals, pushApproval } from "./approvals";
import type { EventType, MemexMode, TokenUsage, ClarificationCard, RunEventType } from "../types/memex";
import type { AttachmentPayload } from "./composer-attachments";
import type { RoleEngineRoute } from "../../electron/routing-config";

export interface SSEEvent {
  type: EventType;
  content: string;
  run_id?: string;
  seq?: number;
  event_ts?: string;
  event?: {
    type: string;
    run_id: string;
    seq: number;
    ts: string;
    payload: Record<string, unknown>;
  };
  agent_name?: string;
  pioneer_name?: string;
  /** Structured payload for clarification_card events (rides outside `content`). */
  clarification?: ClarificationCard;
  /** Full raw delta for rich (non-text) events — lets new structured event types
   *  reach the UI without a parser change. Undefined for plain text tokens. */
  data?: Record<string, unknown>;
}

/** Map runtime/SSE events to the stable run-inspector event contract. */
export function runEventTypeForSSE(event: SSEEvent): RunEventType {
  const rawType = typeof event.data?.type === "string" ? event.data.type : event.type;
  if (rawType === "tool_start" || rawType === "tool_result" || event.type === "tool_call_start" || event.type === "tool_call_result") return "tool_call";
  if (rawType === "approval_requested" || rawType === "approval_granted" || rawType === "approval_denied" || rawType === "tool_approval_needed") return "permission";
  if (rawType === "memory_read") return "memory_read";
  if (rawType === "memory_write") return "memory_write";
  if (rawType === "file_change") return "file_write";
  if (rawType === "error") return "error";
  // A log line that merely starts with "Error:" is still an error entry in the
  // inspector, but streamed answer text, tool output and status text can
  // legitimately begin with those characters (a model quoting
  // `Error: ${err.message}` from source) and are not runtime errors.
  if (event.type === "log" && /^Error:/.test(event.content)) return "error";
  if (event.type === "message" || event.type === "response" || event.type === "thought") return "message_chunk";
  return "status";
}

export interface StreamOptions {
  messages: Array<{ role: string; content: string }>;
  mode: MemexMode;
  modeFlags: Record<string, boolean>;
  /** Backend-supported output shaping: concise, default, or explanatory. */
  style?: "concise" | "explanatory";
  /** Required quality reference for a Gauntlet Collective run. */
  gauntletBar?: string;
  /** Desktop-owned continuation contract; the runtime may use it but does not own it. */
  gauntletHandoff?: { id: string; role: string; phase: string; goal: string; qualityBar: string; effort: Record<string, string>; clarifications?: string[] };
  /** Explicit re-entry into a completed Collective perspective matrix. */
  collectiveDebate?: { parentCoordinationId: string; focus?: string };
  /** Ollama model id to route to (e.g. "qwen3-coder:30b"). A turn with none
   * resolved is refused by `streamChat`, never sent with a placeholder (plan D3c). */
  model?: string;
  /** Legacy role->model assignments, used only when no lane-aware roleRoutes are
   * available (older web clients/runtime compatibility). */
  roleModels?: Record<string, string>;
  /** Explicit per-role engine lane plus model, resolved by main from saved config. */
  roleRoutes?: Record<string, RoleEngineRoute>;
  /** Optional backend routing hint (for example, `general` for Routines). */
  skill?: string;
  /** Enable owner-scoped MemPalace recall and background extraction. */
  memoryEnabled?: boolean;
  /** Bounded text context selected in the desktop composer. */
  attachments?: AttachmentPayload[];
  visionAssistant?: string;
  sessionId?: string;
  /** Workspace identity sent with dev approval decisions. */
  workspaceKey?: string;
  alreadySteered?: boolean;
  /** Resume a server-side DevHarness checkpoint after explicit tool replay. */
  devResume?: boolean;
  coordinatorResume?: { coordination_id: string; replay_worker_ids: string[] };
  currentProjectId?: string;
  activeFile?: string;
  /** If provided, a RunRecord will be opened and closed around the stream. */
  runMeta?: { profile: string };
  /** Called as soon as the run record is created, with its ID. */
  onRunStarted?: (runId: string) => void;
  onEvent: (event: SSEEvent) => void;
  /** Token usage for the turn (OpenAI-style, arrives at end of stream). */
  onUsage?: (usage: TokenUsage) => void;
  onDone: () => void;
  onError: (err: Error) => void;
}

/** Translate runtime-specific event names into the renderer's stable contract. */
export function normalizeSSEDelta(delta: Record<string, unknown>): SSEEvent | null {
  const rawType = typeof delta.type === "string" ? delta.type : "message";
  const nested = delta.data && typeof delta.data === "object" ? delta.data as Record<string, unknown> : undefined;
  const controlType = rawType === "status" && typeof nested?.type === "string"
    && ["generation_rejected", "process_verdict", "verifier_unavailable"].includes(nested.type) ? nested.type : rawType;
  const typeMap: Record<string, EventType> = {
    design_artifact: "artifact", media_attachment: "artifact", artifact: "artifact",
    content: "message", error: "log", tool_start: "tool_call_start", tool_call: "tool_call_start",
    tool_approval_needed: "status", tool_result: "tool_call_result",
    file_change: "agent_event", todo: "status", approval_requested: "status",
    approval_granted: "status", approval_denied: "status", continuation: "status",
    narration: "status", swarm_plan: "status", report: "status", stuck: "status",
    work_item_error: "status", objection: "status", proof_candidate: "status",
    expert_consult: "status", consult_evidence: "status",
  };
  const knownTypes: EventType[] = ["message", "status", "thought", "response", "log", "agent_event", "clarification_card", "tool_call_start", "tool_call_result"];
  const isActivitySignal = rawType === "turn_metadata" || rawType === "stream_mode" || rawType === "model_queue_status";
  const eventType = typeMap[rawType] ?? (knownTypes.includes(rawType as EventType)
    ? rawType as EventType : isActivitySignal ? "status" : "log");
  const rawContent = delta.content;
  const turnMetadata = delta.turnMetadata as Record<string, unknown> | undefined;
  const name = typeof delta.tool_name === "string" ? delta.tool_name : typeof delta.name === "string" ? delta.name : "Command";
  const worker = typeof delta.pioneer_name === "string" ? delta.pioneer_name : typeof delta.agent_name === "string" ? delta.agent_name : typeof delta.role === "string" ? delta.role : "Worker";
  const task = typeof delta.task === "string" ? delta.task : typeof delta.phase_name === "string" ? delta.phase_name : undefined;
  const verdict = typeof delta.verdict === "string" ? delta.verdict : typeof delta.status === "string" ? delta.status : undefined;
  const content = typeof rawContent === "string" ? rawContent
    : rawType === "turn_metadata" ? `${String(turnMetadata?.agentName ?? "Memex")} started this turn.`
    : rawType === "stream_mode" ? `Stream mode: ${String(delta.streamMode ?? "working")}.`
    : rawType === "model_queue_status" ? "Model queue status received."
    : rawType === "tool_start" ? `${name} started.`
    : rawType === "tool_result" ? `${name} completed.`
    : rawType === "todo" ? typeof delta.summary === "string" ? delta.summary : "Updated task plan."
    : rawType === "file_change" ? typeof delta.path === "string" ? `Changed ${delta.path}.` : "Changed project files."
    : rawType === "swarm_worker_created" ? `${worker} started${task ? `: ${task}` : "."}`
    : rawType === "swarm_task_list" ? "Coordinator updated the worker plan."
    : rawType === "swarm_phase" ? `Phase ${String(delta.phase ?? "")}${task ? `: ${task}` : " updated"}.`
    : rawType === "gauntlet_critic_verdict" ? `Quality review${verdict ? `: ${verdict}` : " completed"}.`
    : isActivitySignal ? `Runtime event: ${rawType}.` : JSON.stringify(rawContent ?? {});
  return {
    type: eventType,
    content,
    run_id: typeof delta.run_id === "string" ? delta.run_id : undefined,
    seq: typeof delta.seq === "number" ? delta.seq : undefined,
    event_ts: typeof delta.event_ts === "string" ? delta.event_ts : undefined,
    event: delta.event && typeof delta.event === "object" ? delta.event as SSEEvent["event"] : undefined,
    agent_name: typeof delta.agent_name === "string" ? delta.agent_name : undefined,
    pioneer_name: typeof delta.pioneer_name === "string" ? delta.pioneer_name : undefined,
    clarification: delta.clarification as SSEEvent["clarification"],
    data: eventType === "message" || eventType === "response" ? undefined : { ...delta, type: controlType },
  };
}
/** Legacy D1c resolver retained for older runtime clients. */
export async function runRoleModels(): Promise<Record<string, string>> {
  const bridge = desktop();
  if (!bridge?.routing?.runMap) return {};
  try {
    return (await bridge.routing.runMap()) ?? {};
  } catch {
    return {};
  }
}

/** Lane-aware assignments from the main process. Missing bridge/read failures
 * preserve legacy role_models behavior and never invent a lane. */
export async function runRoleRoutes(): Promise<Record<string, RoleEngineRoute>> {
  const bridge = desktop();
  if (!bridge?.routing?.runRoutes) return {};
  try {
    return (await bridge.routing.runRoutes()) ?? {};
  } catch {
    return {};
  }
}

export function streamChat(opts: StreamOptions): () => void {
  const controller = new AbortController();
  const bridge     = desktop();
  // Collective and Gauntlet streams create durable coordinator records on the
  // runtime. Keep the id as soon as it arrives so stopping the renderer stream
  // can also stop the work that is consuming model/GPU capacity server-side.
  let durableTaskId = opts.gauntletHandoff?.id;
  let durableStopRequested = false;
  let durableStopSentFor: string | undefined;
  const stopDurableTask = (request: (id: string) => void) => {
    durableStopRequested = true;
    if (!durableTaskId || durableStopSentFor === durableTaskId) return;
    durableStopSentFor = durableTaskId;
    request(durableTaskId);
  };
  // `model` is a model id on the wire, not a mode. The runtime reads this exact field
  // as the model to bind every swarm role to, so a turn with no resolved selection
  // must fail loudly rather than arrive as a placeholder the server cannot load
  // (plan D3c; the old `?? "swarm"` fallback was load-bearing in SteeringCard).
  const resolvedModel = (opts.model ?? "").trim();
  if (!resolvedModel) {
    opts.onError?.(withFriendly(new Error("No model selected. Memex will not send a placeholder model in its place — choose one in the model picker.")));
    opts.onDone?.();
    return () => {};
  }
  let runId: string | undefined;
  /** Approvals this stream raised; they die with it (the runtime stops waiting). */
  const approvalCallIds = new Set<string>();
  let runtimeStreamError: Error | null = null;
  let generationSampleAt = 0;
  const streamStartedAt = Date.now();
  let firstDeltaLatencyMs: number | null = null;
  let generationChunks = 0;
  let generationChars = 0;
  let previousGenerationAt = 0;
  let longestGenerationGapMs = 0;
  const recording = Boolean(bridge?.runs && opts.runMeta);
  const pendingRunEvents: Array<{ type: RunEventType; payload: Record<string, unknown> }> = [];
  const recordRunEvent = (type: RunEventType, payload: Record<string, unknown>) => {
    if (!recording || !bridge?.runs) return;
    if (!runId) {
      pendingRunEvents.push({ type, payload });
      return;
    }
    void bridge.runs.addEvent(runId, type, payload);
  };
  const flushPendingRunEvents = () => {
    if (!runId || !bridge?.runs) return;
    for (const event of pendingRunEvents.splice(0)) void bridge.runs.addEvent(runId, event.type, event.payload);
  };

  // Open a run record if the bridge is available
  if (bridge?.runs && opts.runMeta) {
    const rawUserMsg = [...opts.messages].reverse().find((m: { role: string; content: string }) => m.role === "user")?.content ?? "";
    const cleanUserMsg = rawUserMsg.includes("\n\n---\n\n")
      ? rawUserMsg.split("\n\n---\n\n").slice(1).join("\n\n---\n\n").trim()
      : rawUserMsg;
    bridge.runs.start({
      sessionId: opts.sessionId ?? "default",
      mode:      opts.mode,
      model:     resolvedModel,
      profile:   opts.runMeta.profile,
      message:   cleanUserMsg.slice(0, 200),
    }).then((r) => {
      runId = r?.id;
      if (runId) {
        flushPendingRunEvents();
        opts.onRunStarted?.(runId);
      }
    });
  }

  const enhancedMessages = [...opts.messages];
  if (opts.currentProjectId) {
    const ctx = `You are an AI software engineering assistant working on the project located at "${opts.currentProjectId}".
Inside your execution sandbox, this project directory is mounted directly at "/workspace" as the root.
All project files, source code, and repositories are located in "/workspace".
For your own tool calls (read_file, edit_file, write_file, run_command), always use paths relative to "/workspace" or starting with "/workspace/". Do not search for "${opts.currentProjectId}" on the Linux sandbox filesystem.\nHowever, when writing commands or instructions in your response for the user to run on their own machine, use the user's host project path ("${opts.currentProjectId}") and host-native tooling (e.g. CMake/PowerShell on Windows if path is a Windows drive path), never sandbox-only "/workspace" or "/tmp" paths.`;
    const sysIdx = enhancedMessages.findIndex(m => m.role === "system");
    if (sysIdx >= 0) enhancedMessages[sysIdx] = { ...enhancedMessages[sysIdx], content: `${enhancedMessages[sysIdx].content}\n\n${ctx}` };
    else enhancedMessages.unshift({ role: "system", content: ctx });
  }

  const body = JSON.stringify({
    model: resolvedModel,
    // Each role travels once: a lane route when it has one, otherwise its model id in
    // role_models — the only way to bind a role to an API-provider model.
    ...(opts.roleRoutes && Object.keys(opts.roleRoutes).length > 0 ? { role_routes: opts.roleRoutes } : {}),
    ...(() => {
      const unrouted = Object.fromEntries(Object.entries(opts.roleModels ?? {}).filter(([role]) => !opts.roleRoutes?.[role]));
      return Object.keys(unrouted).length > 0 ? { role_models: unrouted } : {};
    })(),
    messages: enhancedMessages,
    stream: true,
    ...(opts.skill ? { skill: opts.skill } : {}),
    session_id: opts.sessionId ?? "default_session",
    // MemPalace memory is part of the desktop contract: the runtime recalls
    // relevant owner-scoped memories and extracts durable facts after a turn.
    memory_enabled: opts.memoryEnabled ?? true,
    already_steered: opts.alreadySteered ?? false,
    dev_resume: opts.devResume ?? false,
    coordinator_resume: opts.coordinatorResume,
    workspace_key: opts.workspaceKey ?? opts.sessionId ?? "default-workspace",
    ...(opts.currentProjectId ? { current_project_id: opts.currentProjectId } : {}),
    ...(opts.activeFile ? { active_file: opts.activeFile } : {}),
    ...(opts.style ? { style: opts.style } : {}),
    ...(opts.gauntletBar ? { gauntlet_bar: opts.gauntletBar } : {}),
    ...(opts.gauntletHandoff ? { gauntlet_handoff: opts.gauntletHandoff } : {}),
    ...(opts.collectiveDebate ? {
      debate_mode: true,
      parent_coordination_id: opts.collectiveDebate.parentCoordinationId,
      ...(opts.collectiveDebate.focus ? { debate_focus: opts.collectiveDebate.focus } : {}),
    } : {}),
    ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
    ...(opts.visionAssistant ? { vision_assistant: opts.visionAssistant } : {}),
    ...opts.modeFlags,
  });

  const consumeChunk = async (value: Uint8Array, final = false) => {
    buf += decoder.decode(value, { stream: !final });
    const lines = buf.split("\n");
    buf = final ? "" : lines.pop() ?? "";
    // A server/proxy may close immediately after the last SSE data line rather
    // than sending its optional line terminator. Process that final frame so a
    // long response's tail is not silently discarded at EOF.
    if (final && lines.length === 0 && buf) lines.push(buf);

    let deliveryStarted = performance.now();
    for (const line of lines) {
      if (performance.now() - deliveryStarted >= 4) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        deliveryStarted = performance.now();
      }
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6).trim();
      if (!data || data === "[DONE]") continue;

      let approvalEvent = false;
      try {
        const chunk = JSON.parse(data);
        if (chunk.usage) {
          const usage = {
            promptTokens: chunk.usage.prompt_tokens ?? 0,
            completionTokens: chunk.usage.completion_tokens ?? 0,
            totalTokens: chunk.usage.total_tokens ?? 0,
            costUsd: typeof chunk.usage.cost_usd === "number"
              ? chunk.usage.cost_usd
              : typeof chunk.usage.total_cost === "number" ? chunk.usage.total_cost : undefined,
          } satisfies TokenUsage;
          opts.onUsage?.(usage);
          recordRunEvent("status", { kind: "usage", usage });
        }
        const delta = chunk?.choices?.[0]?.delta;
        if (!delta || (!delta.type && !delta.content)) continue;
        const rawType = (delta.type as string) ?? "message";
        if (!opts.gauntletHandoff?.id && typeof delta.coordination_id === "string" && delta.coordination_id.trim()) {
          durableTaskId = delta.coordination_id.trim();
          if (durableStopRequested) {
            stopDurableTask((id) => {
              const url = `${getAgentRuntime()}/v1/tasks/${encodeURIComponent(id)}/stop`;
              if (bridge?.api) {
                void bridge.api.request({ url, method: "POST" }).catch(() => {});
              } else {
                void fetch(url, { method: "POST" }).catch(() => {});
              }
            });
          }
        }

        if (rawType === "memory_write" && bridge) {
          const policy = await bridge.workspace.getPolicy();
          if (policy.mode === "ask") {
            const { approved } = await bridge.permissions.request({
              toolName: "memory_write",
              toolInput: { content: String(delta.content).slice(0, 100) },
              callId: `mw-${Date.now()}`,
            });
            if (!approved) continue;
          }
        }
        if (rawType === "tool_approval_needed" && bridge?.api) {
          approvalEvent = true;
          const callId = typeof delta.tool_call_id === "string" ? delta.tool_call_id : "";
          const toolName = typeof delta.tool_name === "string" ? delta.tool_name : "unknown_tool";
          if (!callId) continue;
          // Hand the request to the composer's approval panel and keep reading: the
          // stream must not stall behind a popup, and the answer goes out from there.
          approvalCallIds.add(callId);
          pushApproval({
            callId,
            toolName,
            toolInput: (delta.tool_input && typeof delta.tool_input === "object")
              ? delta.tool_input as Record<string, unknown> : {},
            sessionId: opts.sessionId ?? "",
            workspaceKey: opts.workspaceKey ?? opts.sessionId ?? "default-workspace",
            onExpired: ({ toolName: name, callId: id }) => {
              // The runtime stopped waiting (it skipped the tool and moved on). Say so.
              opts.onEvent({ type: "status", content: `The approval for ${name} expired before you answered, so that step was skipped. The run continues.`, data: { type: "approval_expired", tool_name: name, tool_call_id: id } } as Parameters<typeof opts.onEvent>[0]);
            },
          });
        }
        const normalized = normalizeSSEDelta(delta as Record<string, unknown>);
        if (normalized) {
          opts.onEvent(normalized);
          const runEventType = runEventTypeForSSE(normalized);
          // Only an explicit runtime error event fails the stream. Content that
          // merely looks like an error must never fail a run that completes.
          if (runEventType === "error" && normalized.data?.type === "error") {
            runtimeStreamError = new Error(normalized.content || "Agent runtime reported an error.");
          }
          const rawDeltaType = typeof normalized.data?.type === "string" ? normalized.data.type : "";
          if (rawDeltaType === "generation_delta") {
            const now = Date.now();
            firstDeltaLatencyMs ??= now - streamStartedAt;
            generationChunks++;
            generationChars += typeof normalized.data?.text === "string" ? normalized.data.text.length : 0;
            if (previousGenerationAt) longestGenerationGapMs = Math.max(longestGenerationGapMs, now - previousGenerationAt);
            previousGenerationAt = now;
            if (now - generationSampleAt >= 1000) {
              recordRunEvent("status", { type: "generation_timing", firstDeltaLatencyMs, chunks: generationChunks, characters: generationChars, longestGapMs: longestGenerationGapMs, attempt_id: normalized.data?.attempt_id, runtime_seq: normalized.seq });
              generationSampleAt = now;
            }
          }
          if (rawDeltaType !== "generation_delta") {
            recordRunEvent(runEventType, {
              ...normalized.data,
              content: normalized.content,
              agent_name: normalized.agent_name,
              pioneer_name: normalized.pioneer_name,
            });
          }
        }

      } catch (error) {
        // JSON/shape errors in ordinary telemetry are non-fatal, but an
        // approval bridge failure must surface: the backend is waiting on the
        // decision and silently swallowing this would leave the stream hung.
        if (approvalEvent) {
          opts.onError(withFriendly(error instanceof Error ? error : new Error("Approval bridge failed")));
        }
      }
    }
  };
  const decoder = new TextDecoder();
  let buf = "";

  // Electron streaming must stay in the authenticated native process. The
  // browser build retains ordinary fetch against its same-origin proxy.
  if (bridge?.api) {
    const streamId = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let status = 0;
    let failureDetail = "";
    let consumeQueue = Promise.resolve();
    let streamEnded = false;
    const finishWithError = (error: Error) => {
      if (streamEnded) return;
      streamEnded = true;
      dropApprovals(approvalCallIds);
      recordRunEvent("status", { type: "stream_summary", chunks: generationChunks, characters: generationChars, longestGapMs: longestGenerationGapMs, outcome: "error" });
      recordRunEvent("error", { message: error.message });
      if (runId) bridge.runs?.end(runId, "error");
      opts.onError(withFriendly(error));
    };
    const finishSuccessfully = () => {
      if (streamEnded) return;
      recordRunEvent("status", { type: "stream_summary", chunks: generationChunks, characters: generationChars, longestGapMs: longestGenerationGapMs, outcome: runtimeStreamError ? "error" : "complete" });
      if (runtimeStreamError) {
        finishWithError(runtimeStreamError);
        return;
      }
      streamEnded = true;
      dropApprovals(approvalCallIds);
      recordRunEvent("done", { status: "done" });
      if (runId) bridge.runs?.end(runId, "done");
      opts.onDone();
    };
    const cancel = bridge.api.stream(streamId, {
      url: (() => { let b = getAgentRuntime().trim().replace(/\/$/, ""); if (b.endsWith("/v1/chat/completions") || b.endsWith("/chat/completions")) return b; if (b.endsWith("/v1")) return `${b}/chat/completions`; return `${b}/v1/chat/completions`; })(),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }, (event) => {
      if (event.kind === "response") {
        const response = event.value as { status?: number; detail?: string };
        status = Number(response?.status ?? 0);
        failureDetail = response?.detail ?? "";
      } else if (event.kind === "chunk") {
        // Native IPC can deliver the next chunk before the previous async
        // chunk has finished (for example while an approval is being bridged).
        // Serialize consumption so activity, tokens, and approvals retain
        // their wire order and the done event cannot race the final chunk.
        consumeQueue = consumeQueue.then(() => consumeChunk(new Uint8Array(event.value as ArrayBufferLike)));
      } else if (event.kind === "done") {
        void consumeQueue.then(() => consumeChunk(new Uint8Array(), true)).then(() => {
          if (status < 200 || status >= 300) {
            const detail = failureDetail ? `: ${failureDetail.slice(0, 500)}` : "";
            finishWithError(new Error(`agent_runtime returned ${status}${detail}`));
          } else finishSuccessfully();
        }).catch((error) => finishWithError(error instanceof Error ? error : new Error(String(error))));
      } else if (event.kind === "error") {
        void consumeQueue.then(() => consumeChunk(new Uint8Array(), true)).then(() => {
          finishWithError(new Error(String(event.value ?? "Stream failed")));
        }).catch((error) => finishWithError(error instanceof Error ? error : new Error(String(error))));
      }
    });
    return () => {
      streamEnded = true;
      dropApprovals(approvalCallIds);
      cancel();
      if (runId) bridge.runs?.end(runId, "cancelled");
      // Stopping a coordinated mode must stop its durable coordinator too.
      // Aborting only the renderer's SSE reader left workers running and
      // turned a deliberate stop into a confusing later reconnect.
      if (durableTaskId || opts.modeFlags.swarm_mode || opts.modeFlags.gauntlet_mode) {
        stopDurableTask((id) => {
          void bridge.api.request({
            url: `${getAgentRuntime()}/v1/tasks/${encodeURIComponent(id)}/stop`,
            method: "POST",
          }).then((response) => {
            if (response.status >= 200 && response.status < 300 && opts.gauntletHandoff?.id === id) {
              void bridge.gauntlet?.patch(id, {
                status: "cancelled",
                nextAction: "Stopped by you. The preserved goal and quality bar remain available for an explicit future restart.",
              });
            }
          }).catch(() => {
            // Keep the packet active on a failed stop request so its automatic
            // status refresh can still reveal a coordinator that is running.
          });
        });
      }
    };
  }

  let fetchCompleted = false;
  fetch((() => { let b = getAgentRuntime().trim().replace(/\/$/, ""); if (b.endsWith("/v1/chat/completions") || b.endsWith("/chat/completions")) return b; if (b.endsWith("/v1")) return `${b}/chat/completions`; return `${b}/v1/chat/completions`; })(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`agent_runtime returned ${res.status}`);
      }

      const reader = res.body!.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await consumeChunk(value);
      }

      await consumeChunk(new Uint8Array(), true);

      if (runtimeStreamError) throw runtimeStreamError;

      recordRunEvent("done", { status: "done" });
      if (runId) bridge?.runs?.end(runId, "done");
      fetchCompleted = true;
      opts.onDone();
    })
    .catch((err) => {
      // A failure after the stream already completed successfully must not
      // add an error to a finished reply.
      if (fetchCompleted) return;
      if (err.name !== "AbortError") {
        recordRunEvent("error", { message: err instanceof Error ? err.message : String(err) });
        if (runId) bridge?.runs?.end(runId, "error");
        opts.onError(withFriendly(err instanceof Error ? err : new Error(String(err))));
      } else {
        if (runId) bridge?.runs?.end(runId, "cancelled");
      }
    });

  return () => {
    controller.abort();
    // Stopping a coordinated mode must stop its durable coordinator too.
    // Aborting only the renderer's fetch reader left workers running and
    // turned a deliberate stop into a confusing later reconnect (same fix as
    // the native-IPC branch above, mirrored here for the browser transport).
    if (durableTaskId || opts.modeFlags.swarm_mode || opts.modeFlags.gauntlet_mode) {
      stopDurableTask((id) => {
        void fetch(`${getAgentRuntime()}/v1/tasks/${encodeURIComponent(id)}/stop`, {
          method: "POST",
        }).then((response) => {
          if (response.status >= 200 && response.status < 300 && opts.gauntletHandoff?.id === id) {
            void bridge?.gauntlet?.patch(id, {
              status: "cancelled",
              nextAction: "Stopped by you. The preserved goal and quality bar remain available for an explicit future restart.",
            });
          }
        }).catch(() => {
          // Keep the packet active on a failed stop request so its automatic
          // status refresh can still reveal a coordinator that is running.
        });
      });
    }
  };
}
