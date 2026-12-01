import { friendlyErrorWithDetail } from "../../lib/friendly-errors";
import { coordinatorResumeText, isCoordinatorResumeRequest, mergePrefill } from "../../lib/composer-prefill";
import { Menu, MenuItem } from "../shared/Menu";
import { useShallow } from "zustand/react/shallow";
import { useRef, useState, useCallback, useEffect } from "react";
import { defaultRunPreferences, sessionScopeKey, useStore } from "../../lib/store";
import { runRoleModels, runRoleRoutes, streamChat } from "../../lib/sse-stream";
import { withSelectedModelRoutes } from "../../lib/model-routes";
import { runRoleNotices } from "../../lib/role-plan";
import { desktop, type GauntletHandoff } from "../../lib/desktop";
import {
  attachmentPayloads, formatAttachmentSize, makeTextAttachment, MAX_TEXT_ATTACHMENTS,
  makeImageAttachment, MAX_IMAGE_ATTACHMENT_BYTES, MAX_IMAGE_ATTACHMENT_TOTAL_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES, MAX_TEXT_ATTACHMENT_TOTAL_BYTES, type ComposerAttachment,
} from "../../lib/composer-attachments";
import { pushSession } from "../../lib/conv-sync";
import { extractConversationMemory } from "../../lib/memex-client";
import { collectiveDebateContinuation, debateFocusFromPrompt } from "../../lib/collective-continuation";
import { buildCodeTurnHistory } from "../../lib/code-continuation";
import { apiFetch } from "../../lib/api-fetch";
import { getAgentRuntime } from "../../lib/runtime-urls";
import { listTasksDetailed } from "../../lib/tasks-api";
import { MODE_FLAGS, MODE_LABELS, type AppTab, type ExperienceId, type MemexMode, type ChatMessage, type MessageEvent } from "../../types/memex";
import { ModelPickerPopover } from "./ModelPickerPopover";
import { ContextMeter } from "./ContextMeter";
import { RunControls } from "../chat/VerbosityControl";
import { RunStatusBar } from "../chat/RunStatusBar";
import { ApprovalPanel } from "./ApprovalPanel";
import { approvalsForSession, useApprovals } from "../../lib/approvals";
import { loadMidRunAction, saveMidRunAction, sendSteer, type MidRunAction } from "../../lib/dev-steer-api";

/** General conversation intentionally excludes production-only Gauntlet work. */
export const CHAT_MODES: MemexMode[] = ["chat", "swarm", "research", "design", "think", "plan"];
/** Code requests coordinate project work; Collective/Gauntlet add their own research and review contracts. */
export const CODE_MODES: MemexMode[] = ["code", "swarm", "gauntlet", "plan", "think"];

const MODE_DOT: Record<MemexMode, string> = {
  chat:     "bg-muted",
  code:     "bg-sky-400",
  swarm:    "bg-accent",
  research: "bg-green",
  design:   "bg-yellow",
  think:    "bg-accent2",
  plan:     "bg-yellow",
  gauntlet: "bg-red-400",
  workshop: "bg-accent",
};

// One-line descriptions so the picker makes clear which mode does what. These
// describe the pipeline the runtime actually selects from the request flags,
// not what the button is nearest to.
const MODE_DESC: Record<MemexMode, string> = {
  chat:     "General conversation & Q&A",
  code:     "Direct project work — one agent reads, edits, runs, and calls Pioneers as needed",
  swarm:    "Coordinator researches through multiple Pioneer perspectives, then reconciles them",
  research: "Single-pass web/doc research & synthesis",
  design:   "Generate UI / HTML mockups",
  think:    "Extended step-by-step reasoning",
  plan:     "Plan a build before executing",
  gauntlet: "Pioneer builders and critics iterate against a quality bar",
  workshop: "Refine an idea into a brief",
};

function syncSessionById(sessionId: string): void {
  const session = useStore.getState().sessions.find((item) => item.id === sessionId);
  if (session) pushSession(session);
}

export interface SlashCommand {
  cmd: string;
  label: string;
  category: "Flow" | "Workflow" | "Utility";
  description: string;
  targetMode?: MemexMode;
  /** Opens a destination instead of inserting text into the composer. */
  navigateTo?: AppTab;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  // Agent Flows
  {
    cmd: "/flow-blockout",
    label: "Blockout Flow",
    category: "Flow",
    description: "Rough, rapid first-pass draft of nonexistent structure (schemas, folder layouts, configs). Output is judged/refined by human.",
    targetMode: "plan",
  },
  {
    cmd: "/flow-batch-edit",
    label: "Batch Edit Flow",
    category: "Flow",
    description: "Apply one mechanical change across N existing files/records matching a predicate. Always states rollback before first write.",
    targetMode: "chat",
  },
  {
    cmd: "/flow-audit",
    label: "Audit Flow",
    category: "Flow",
    description: "Read-only sweep checking a large set against explicit rules (dead links, broken exports, policy violations). Never mutates.",
    targetMode: "code",
  },
  {
    cmd: "/flow-scaffold",
    label: "Scaffold Flow",
    category: "Flow",
    description: "Generate boilerplate skeleton for one new unit (component, service, route, module) with structure in place but logic empty.",
    targetMode: "code",
  },
  {
    cmd: "/flow-variants",
    label: "Variants Flow",
    category: "Flow",
    description: "Generate N named derivatives from one parent template plus a parameter table. Pattern is identical, only values change.",
    targetMode: "chat",
  },
  {
    cmd: "/agent-flows",
    label: "Agent Flows Guide",
    category: "Flow",
    description: "Routing guide and 3-part selection gate (enumerable, mechanical, verifiable) for picking the right agent flow.",
    targetMode: "chat",
  },

  // Memex Workflows
  {
    cmd: "/build",
    label: "Code Build",
    category: "Workflow",
    description: "Direct project work: the Code agent plans, edits, runs, and calls Pioneers where the scope needs them.",
    targetMode: "code",
  },
  {
    cmd: "/swarm",
    label: "Collective (legacy alias)",
    category: "Workflow",
    description: "Alias for Collective: the coordinator researches the question through multiple Pioneer perspectives.",
    targetMode: "swarm",
  },
  {
    cmd: "/collective",
    label: "Collective",
    category: "Workflow",
    description: "Pioneer perspectives research the same question from different domains, then the coordinator reconciles it.",
    targetMode: "swarm",
  },
  {
    cmd: "/plan",
    label: "Plan Mode",
    category: "Workflow",
    description: "Explicit planning and exploration phase with ultraplan before modifying files.",
    targetMode: "plan",
  },
  {
    cmd: "/workshop",
    label: "Product Workshop",
    category: "Workflow",
    description: "Two-phase discovery: interactive grill-me questions → Product Brief → pipeline actions.",
    targetMode: "workshop",
  },
  {
    cmd: "/grill",
    label: "Grill Me",
    category: "Workflow",
    description: "Deep discovery interview to align on requirements and eliminate ambiguity.",
    targetMode: "workshop",
  },
  {
    cmd: "/design",
    label: "Design Studio",
    category: "Workflow",
    description: "Generate self-contained UI/HTML mockups and Open Design projects.",
    targetMode: "design",
  },
  {
    cmd: "/research",
    label: "Deep Research",
    category: "Workflow",
    description: "Single-agent web and documentation research with synthesis. For multi-perspective analysis, use Collective.",
    targetMode: "research",
  },
  {
    cmd: "/think",
    label: "Extended Thinking",
    category: "Workflow",
    description: "Extended step-by-step reasoning for difficult problems before responding.",
    targetMode: "think",
  },
  {
    cmd: "/gauntlet",
    label: "Pioneer Gauntlet",
    category: "Workflow",
    description: "Pioneer builders and critics iterate against an explicit quality bar.",
    targetMode: "gauntlet",
  },
  {
    cmd: "/cad",
    label: "CAD Modeling",
    category: "Workflow",
    description: "Generate OpenSCAD 3D models with 2D preview renders and STL export.",
    targetMode: "chat",
  },

  // Utilities
  {
    cmd: "/compact",
    label: "Compact Context",
    category: "Utility",
    description: "Summarize earlier conversation turns to reclaim token budget.",
  },
  {
    cmd: "/skills",
    label: "Skills & Plugins",
    category: "Utility",
    description: "Open the skills and plugins manager.",
    navigateTo: "skills",
  },
  {
    cmd: "/clear",
    label: "Clear Thread",
    category: "Utility",
    description: "Clear active conversation messages and reset thread state.",
  },
  {
    cmd: "/model",
    label: "Model Info / Switch",
    category: "Utility",
    description: "Show active model and context window or switch model.",
  },
  {
    cmd: "/help",
    label: "Help",
    category: "Utility",
    description: "List all available slash commands, workflows, and shortcuts.",
  },
];

interface InputBarProps {
  /** Extra request flags merged into every send (e.g. { dev_mode: true }). */
  extraFlags?: Record<string, boolean>;
  /** When set, the composer is locked to this mode and the mode pill is hidden. */
  lockMode?: MemexMode;
  lockModeLabel?: string;
  /** Placeholder override. */
  placeholder?: string;
  /** Routes messages into the owning product history, not the last app-wide chat. */
  experience?: ExperienceId;
  /** Further isolates Code conversations to the open project. */
  workspaceKey?: string;
  /** Prevents submission while preserving an explanatory composer state. */
  disabledReason?: string;
  /** Drops example/starter text into the composer (e.g. an empty-state suggestion click). */
  prefillText?: string;
  /** Limits the composer to modes appropriate for its owning workspace. */
  modeOptions?: MemexMode[];
  /** Used when the global picker selection does not belong to this workspace. */
  defaultMode?: MemexMode;
}

export function InputBar({ extraFlags = {}, lockMode, lockModeLabel, placeholder, experience = "chat", workspaceKey, disabledReason, prefillText, modeOptions, defaultMode }: InputBarProps) {
  const [text, setText] = useState("");
  const [historyIndex, setHistoryIndex] = useState(-1);
  const draftBeforeHistoryRef = useRef("");
  const [coordinatorResume, setCoordinatorResume] = useState<{ sessionId: string; coordination_id: string; replay_worker_ids: string[] } | null>(null);
  const [modeOpen, setModeOpen] = useState(false);
  const [modeNotice, setModeNotice] = useState("");
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState("");
  const [gauntletBar, setGauntletBar] = useState("");
  const [gauntletError, setGauntletError] = useState("");
  const [sendError, setSendError] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modeRef = useRef<HTMLDivElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const {
    mode: globalMode, setMode, createSession, featureFlags,
    addMessage, appendEvent, applyStreamBatch, updateMessageRunId, setMessageUsage,
    setStreaming, streamingSessions, stopStreams, activeSession, selectedModel, workspaceRunPreferences, cwd
  } = useStore(useShallow((s) => ({ mode: s.mode, setMode: s.setMode, createSession: s.createSession, featureFlags: s.featureFlags, addMessage: s.addMessage, appendEvent: s.appendEvent, applyStreamBatch: s.applyStreamBatch, updateMessageRunId: s.updateMessageRunId, setMessageUsage: s.setMessageUsage, setStreaming: s.setStreaming, streamingSessions: s.streamingSessions, stopStreams: s.stopStreams, activeSession: s.activeSession, selectedModel: s.selectedModel, workspaceRunPreferences: s.workspaceRunPreferences, cwd: s.cwd })));

  const availableModes = (modeOptions ?? CHAT_MODES).filter((m) => !(m === "research" && featureFlags?.research === false));
  const mode = lockMode ?? (availableModes.includes(globalMode) ? globalMode : (defaultMode ?? availableModes[0]));
  // Only the id is needed while rendering; message history is read on demand so
  // streamed chunks into this session do not redraw the composer.
  const currentSessionId = useStore((s) => s.activeSession(experience, workspaceKey)?.id);
  const [visionAssistant, setVisionAssistant] = useState(() => {
    try { return localStorage.getItem("memex.visionAssistant") ?? ""; } catch { return ""; }
  });
  const [visionRoute, setVisionRoute] = useState<{ mode: string; detail: string } | null>(null);
  const hasImages = attachments.some((item) => item.mimeType.startsWith("image/"));
  useEffect(() => {
    setVisionRoute(null);
    if (!hasImages) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ model: selectedModel, ...(visionAssistant.trim() ? { assistant: visionAssistant.trim() } : {}) });
    void apiFetch(`${getAgentRuntime()}/api/v1/vision/route?${query}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Vision route unavailable");
        const route = await response.json();
        if (!controller.signal.aborted) setVisionRoute(route);
      }).catch(() => {
        if (!controller.signal.aborted) setVisionRoute({ mode: "unavailable", detail: "Could not verify image support. Check the runtime connection or select another model." });
      });
    return () => controller.abort();
  }, [hasImages, selectedModel, visionAssistant]);
  const streaming = currentSessionId ? !!streamingSessions[currentSessionId] : false;
  const stopStream = currentSessionId ? stopStreams[currentSessionId] : undefined;
  // Mid-run messages: only the Code agent can take steering; everything else interrupts.
  const canSteer = !!extraFlags.dev_mode;
  const [midRunAction, setMidRunAction] = useState<MidRunAction>(loadMidRunAction);
  const [steerNotice, setSteerNotice] = useState("");
  const resubmitAfterStop = useRef(false);
  const effectiveMidRun: MidRunAction = !canSteer && midRunAction === "steer" ? "interrupt" : midRunAction;
  const submitRef = useRef<(override?: { text: string }) => void>(() => {});
  // "Queue next": messages held in the renderer until the active run finishes.
  const [queued, setQueued] = useState<Array<{ id: string; sessionId: string; text: string }>>([]);
  const queuedRef = useRef(queued);
  queuedRef.current = queued;
  const sessionQueue = queued.filter((item) => item.sessionId === currentSessionId);
  const [inputFocused, setInputFocused] = useState(false);
  const wasStreaming = useRef<{ id?: string; streaming: boolean }>({ id: currentSessionId, streaming });
  useEffect(() => {
    const previous = wasStreaming.current;
    wasStreaming.current = { id: currentSessionId, streaming };
    if (streaming) return;
    if (resubmitAfterStop.current) {
      resubmitAfterStop.current = false;
      submitRef.current();
      return;
    }
    // The run in this conversation just finished: send the first queued message.
    if (previous.streaming && previous.id === currentSessionId) {
      const next = queuedRef.current.find((item) => item.sessionId === currentSessionId);
      if (next) {
        setQueued((items) => items.filter((item) => item.id !== next.id));
        submitRef.current({ text: next.text });
      }
    }
  }, [streaming, currentSessionId]);
  // Tool approvals waiting on the user replace the text box; the draft stays in `text`.
  const allApprovals = useApprovals((s) => s.items);
  const pendingApprovals = approvalsForSession(allApprovals, currentSessionId);
  const waitingApproval = pendingApprovals.find((a) => a.status !== "expired");
  const runStatusEvents = useStore((s) => {
    const last = s.activeSession?.(experience, workspaceKey)?.messages.at(-1);
    return last?.role === "assistant" ? last.events : undefined;
  });
  const runPreferences = workspaceRunPreferences[sessionScopeKey(experience, workspaceKey)] ?? defaultRunPreferences;
  const draftKey = `${sessionScopeKey(experience, workspaceKey)}:${currentSessionId ?? "new"}`;
  const gauntletDraftKey = `${draftKey}:gauntlet-bar`;
  const draftKeyRef = useRef("");
  const gauntletDraftKeyRef = useRef("");
  const skipDraftPersistRef = useRef(true);
  const skipGauntletDraftPersistRef = useRef(true);
  useEffect(() => {
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
  }, [currentSessionId]);

  // Drafts follow the active task rather than the mounted composer. This keeps
  // a partially written request intact when the user opens the editor, tasks,
  // terminal, or another project, while keeping separate Code tasks isolated.
  useEffect(() => {
    draftKeyRef.current = draftKey;
    skipDraftPersistRef.current = true;
    setText(useStore.getState().workspaceDrafts[draftKey] ?? "");
  }, [draftKey]);
  useEffect(() => {
    gauntletDraftKeyRef.current = gauntletDraftKey;
    skipGauntletDraftPersistRef.current = true;
    setGauntletBar(useStore.getState().workspaceDrafts[gauntletDraftKey] ?? "");
  }, [gauntletDraftKey]);
  // A store write re-serialises every persisted session into localStorage on the UI
  // thread, so writing per keystroke made typing lag. Coalesce to the last value and
  // flush it when the task changes or the composer unmounts so nothing typed is lost.
  const pendingDraftRef = useRef<{ key: string; text: string } | null>(null);
  const flushDraft = useCallback(() => {
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (pending) useStore.getState().setWorkspaceDraft(pending.key, pending.text);
  }, []);
  useEffect(() => {
    if (draftKeyRef.current !== draftKey || skipDraftPersistRef.current) {
      skipDraftPersistRef.current = false;
      return;
    }
    pendingDraftRef.current = { key: draftKey, text };
    const timer = window.setTimeout(flushDraft, 400);
    return () => window.clearTimeout(timer);
  }, [draftKey, text, flushDraft]);
  useEffect(() => flushDraft, [draftKey, flushDraft]);
  useEffect(() => {
    if (gauntletDraftKeyRef.current !== gauntletDraftKey || skipGauntletDraftPersistRef.current) {
      skipGauntletDraftPersistRef.current = false;
      return;
    }
    useStore.getState().setWorkspaceDraft(gauntletDraftKey, gauntletBar);
  }, [gauntletDraftKey, gauntletBar]);

  // The textarea grows with its text through CSS `field-sizing: content` (below).
  // Measuring it here instead (height = auto, then read scrollHeight) forced a
  // synchronous layout of the whole conversation on every keystroke, so typing
  // slowed down in proportion to how long the open conversation was.

  // Prefill never replaces what the user is typing: an empty composer takes the
  // text as before, a non-empty one gets it appended on a new paragraph.
  const applyPrefill = useCallback((incoming: string) => {
    setText((current) => mergePrefill(current, incoming));
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!prefillText) return;
    applyPrefill(prefillText);
  }, [prefillText, applyPrefill]);

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.sessionId !== activeSession(experience, workspaceKey)?.id) return;
      setCoordinatorResume(detail);
      applyPrefill(coordinatorResumeText(detail.coordination_id));
    };
    window.addEventListener("chat:coordinator-resume", receive);
    return () => window.removeEventListener("chat:coordinator-resume", receive);
  }, [experience, workspaceKey, activeSession, applyPrefill]);

  // Native quick-entry and capability-recovery cards hand off a proposed
  // follow-up through this event. Prefill rather than auto-send so the user
  // reviews the action before a local tool or workspace is used.
  useEffect(() => {
    const receivePrefill = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail !== "string" || !detail.trim()) return;
      applyPrefill(detail);
    };
    window.addEventListener("chat:prefill", receivePrefill);
    return () => window.removeEventListener("chat:prefill", receivePrefill);
  }, [applyPrefill]);

  useEffect(() => {
    if (!modeOpen) return;
    const handler = (e: MouseEvent) => {
      if (!modeRef.current?.contains(e.target as Node)) setModeOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModeOpen(false); };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", handler); document.removeEventListener("keydown", onKey); };
  }, [modeOpen]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (!plusMenuRef.current?.contains(e.target as Node)) setPlusMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPlusMenuOpen(false); };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", handler); document.removeEventListener("keydown", onKey); };
  }, [plusMenuOpen]);

  const addTextAttachments = useCallback(async (paths: string[]) => {
    const bridge = desktop();
    if (!bridge) {
      setAttachmentNotice("Text attachments are available in the desktop app.");
      return;
    }
    try {
      if (!paths.length) return;
      const next = [...attachments];
      const skipped: string[] = [];
      for (const path of paths) {
        if (next.length >= MAX_TEXT_ATTACHMENTS) {
          skipped.push("the four-file limit");
          break;
        }
        try {
          const stat = await bridge.fs.stat(path);
          const currentBytes = next.filter((item) => !item.mimeType.startsWith("image/")).reduce((total, item) => total + item.size, 0);
          if (stat.size > MAX_TEXT_ATTACHMENT_BYTES) {
            skipped.push("files over 128 KB");
            continue;
          }
          if (currentBytes + stat.size > MAX_TEXT_ATTACHMENT_TOTAL_BYTES) {
            skipped.push("the 384 KB total limit");
            continue;
          }
          const attachment = makeTextAttachment(path, await bridge.fs.readFile(path), stat.size);
          if (!attachment) {
            skipped.push("unsupported or oversized files");
            continue;
          }
          if (currentBytes + attachment.size > MAX_TEXT_ATTACHMENT_TOTAL_BYTES) {
            skipped.push("the 384 KB total limit");
            continue;
          }
          if (!next.some((item) => item.id === attachment.id)) next.push(attachment);
        } catch {
          skipped.push("files that could not be read");
        }
      }
      setAttachments(next);
      setAttachmentNotice(skipped.length
        ? `Skipped ${[...new Set(skipped)].join(", ")}.`
        : next.length ? "Text context is ready to send." : "No supported text files were selected.");
    } catch {
      setAttachmentNotice("Could not read the selected text file.");
    }
  }, [attachments]);

  const chooseTextAttachments = useCallback(async () => {
    setPlusMenuOpen(false);
    const bridge = desktop();
    if (!bridge) {
      setAttachmentNotice("Text attachments are available in the desktop app.");
      return;
    }
    try {
      await addTextAttachments(await bridge.dialog.openFiles({ title: "Attach text files", multiSelections: true }));
    } catch {
      setAttachmentNotice("Could not open the text-file picker.");
    }
  }, [addTextAttachments]);

  const chooseImageAttachments = useCallback(async () => {
    setPlusMenuOpen(false);
    const bridge = desktop();
    if (!bridge) {
      setAttachmentNotice("Image attachments are available in the desktop app.");
      return;
    }
    try {
      const paths = await bridge.dialog.openFiles({ title: "Attach images", multiSelections: true });
      if (!paths.length) return;
      const next = [...attachments];
      const skipped: string[] = [];
      for (const path of paths) {
        if (next.length >= MAX_TEXT_ATTACHMENTS) {
          skipped.push("the four-attachment limit");
          break;
        }
        try {
          const stat = await bridge.fs.stat(path);
          const imageBytes = next.filter((item) => item.mimeType.startsWith("image/")).reduce((total, item) => total + item.size, 0);
          if (stat.size > MAX_IMAGE_ATTACHMENT_BYTES) {
            skipped.push("images over 5 MB");
            continue;
          }
          if (imageBytes + stat.size > MAX_IMAGE_ATTACHMENT_TOTAL_BYTES) {
            skipped.push("the 10 MB image limit");
            continue;
          }
          const attachment = makeImageAttachment(path, await bridge.fs.readFileBase64(path), stat.size);
          if (!attachment) {
            skipped.push("unsupported images");
            continue;
          }
          if (!next.some((item) => item.id === attachment.id)) next.push(attachment);
        } catch {
          skipped.push("images that could not be read");
        }
      }
      setAttachments(next);
      setAttachmentNotice(skipped.length
        ? `Skipped ${[...new Set(skipped)].join(", ")}.`
        : next.length ? "Image context is ready to send." : "No supported images were selected.");
    } catch {
      setAttachmentNotice("Could not open the image picker.");
    }
  }, [attachments]);

  // Code's explorer deliberately emits an explicit attachment request rather
  // than treating a file opened for editing as prompt context. The composer is
  // the only place that reads and serializes the file, so its existing bounds
  // and the workspace firewall remain the one authority.
  useEffect(() => {
    const receiveExplorerAttachment = (event: Event) => {
      const path = (event as CustomEvent<unknown>).detail;
      if (typeof path === "string" && path.trim()) void addTextAttachments([path]);
    };
    window.addEventListener("chat:attach-file", receiveExplorerAttachment);
    return () => window.removeEventListener("chat:attach-file", receiveExplorerAttachment);
  }, [addTextAttachments]);

  // `override` is a queued message sent when the previous run ended: it carries
  // text only, so the composer's live draft and attachments are left untouched.
  const submit = useCallback(async (override?: { text: string }) => {
    if (!override && hasImages && (!visionRoute || visionRoute.mode === "unavailable")) {
      setAttachmentNotice(visionRoute?.detail ?? "Checking the supported image path. Your draft and attachments are retained.");
      return;
    }
    const content = (override?.text ?? text).trim();
    if (!content || streaming || disabledReason) return;
    const recoveryRequested = coordinatorResume?.sessionId === activeSession(experience, workspaceKey)?.id && isCoordinatorResumeRequest(content, coordinatorResume?.coordination_id) ? coordinatorResume : undefined;
    // Browser/dev mode has no durable desktop checkpoint to resolve a resume
    // request from, so it still requires the bar up front.
    if (!recoveryRequested && mode === "gauntlet" && !gauntletBar.trim() && !desktop()?.gauntlet) {
      setGauntletError("Choose a named, fetchable reference for the quality bar before starting the Gauntlet.");
      return;
    }
    const session = activeSession(experience, workspaceKey);
    const sessionId = session?.id ?? createSession(experience, workspaceKey);
    // A debate must name the specific completed Collective it is continuing.
    // The current stream stores that ID on its assistant message; the board
    // lookup is a narrowly scoped recovery path for older conversations.
    let collectiveDebate = mode === "swarm"
      ? collectiveDebateContinuation(content, session?.messages ?? [], [], sessionId)
      : null;
    if (mode === "swarm" && debateFocusFromPrompt(content) !== null && !collectiveDebate) {
      const tasks = await listTasksDetailed("all");
      collectiveDebate = collectiveDebateContinuation(content, session?.messages ?? [], tasks.tasks, sessionId);
      if (!collectiveDebate) {
        setModeNotice("Memex could not identify a completed Collective in this conversation, so it has not started a new run. Open the matrix's Debate action, or run Collective first.");
        return;
      }
    }

    const outgoingAttachments = override ? [] : attachmentPayloads(attachments);
    const attachmentMetadata = outgoingAttachments.map(({ name, mimeType, size }) => ({ name, mimeType, size }));
    // Everything the clear below removes, so a send that never reaches the
    // model can hand it all back. Anything typed since is kept and the failed
    // draft goes ahead of it.
    const snapshot = override ? null : { text, attachments, gauntletBar };
    const userMessageId = `msg-${Date.now()}-u`;
    const assistantId = `msg-${Date.now()}-a`;
    const restoreComposer = (reason: string) => {
      // The turn never started, so drop the optimistic user message and the
      // error-bearing reply: the restored draft will be sent again and would
      // otherwise duplicate the user message in the transcript.
      useStore.getState().removeMessages(sessionId, [userMessageId, assistantId]);
      syncSessionById(sessionId);
      setSendError(`Message not sent: ${reason}${snapshot ? " Your draft and attachments were restored." : ""}`);
      if (!snapshot) return;
      setText((current) => !current.trim() ? snapshot.text : current.includes(snapshot.text) ? current : `${snapshot.text.replace(/\s+$/, "")}

${current}`);
      setAttachments((current) => {
        const ids = new Set(current.map((item) => item.id));
        return [...snapshot.attachments.filter((item) => !ids.has(item.id)), ...current];
      });
      setGauntletBar((current) => current.trim() ? current : snapshot.gauntletBar);
    };
    setSendError("");
    if (!override) {
      useStore.getState().clearWorkspaceDraft(draftKey);
      useStore.getState().clearWorkspaceDraft(gauntletDraftKey);
      setText("");
      setHistoryIndex(-1);
      draftBeforeHistoryRef.current = "";
      setCoordinatorResume(null);
      setAttachments([]);
      setAttachmentNotice("");
      setGauntletBar("");
    }
    setModeNotice("");

    addMessage(sessionId, {
      id: userMessageId, role: "user", content,
      ...(attachmentMetadata.length ? { attachments: attachmentMetadata } : {}),
      events: [], timestamp: Date.now(), mode,
    } as ChatMessage);

    addMessage(sessionId, {
      id: assistantId, role: "assistant", content: "",
      events: [], timestamp: Date.now(), mode,
    } as ChatMessage);
    const isFollowup = (session?.messages ?? []).length > 0;
    const activityLabel = experience === "code" ? (isFollowup ? "Resuming Code agent…" : "Starting Code agent…")
      : experience === "sites" ? "Request sent — preparing the site workspace…"
      : experience === "product_design" ? "Request sent — preparing the design workspace…"
      : experience === "research" ? "Request sent — preparing research…"
      : "Request sent — preparing Memex…";
    appendEvent(sessionId, assistantId, { type: "status", content: activityLabel, receivedAt: Date.now(), data: { type: "stream_started" } });

    // Persist an initial turn checkpoint before the first model token. The
    // debounced/retrying sync queue coalesces subsequent stream updates, so a
    // browser or runtime interruption still leaves the in-flight turn
    // resumable remotely instead of only in localStorage.
    const syncSession = () => syncSessionById(sessionId);
    syncSession();

    const previousMessages = session?.messages ?? [];
    const history: Array<{ role: string; content: string }> = experience === "code" && mode === "code"
      ? buildCodeTurnHistory(previousMessages, content)
      : [...previousMessages.map((m) => ({ role: m.role, content: m.content })), { role: "user", content }];


    let accumulated = "";
    let streamFinished = false;
    let streamEstablished = false;
    let needsTurnBreak = false;
    // SSE often yields many tiny token/activity deltas. Applying each delta to
    // Zustand re-copies the session/message arrays and serializes persisted
    // history on every token. Keep the wire stream lossless, but publish one
    // coherent snapshot at most every 50 ms.
    let pendingStreamEvents: MessageEvent[] = [];
    let streamFlushTimer: ReturnType<typeof setTimeout> | undefined;
    let contentDirty = false;
    let lastStreamSyncAt = Date.now();
    let diagnosticRunId: string | undefined;
    let lastBatchMetricAt = 0;
    let batchCount = 0;
    let batchEventCount = 0;
    let maxBatchEvents = 0;
    let maxApplyMs = 0;
    let streamFlushScheduledAt = 0;
    let maxFlushDelayMs = 0;
    const flushStreamUpdates = (syncNow = false) => {
      if (streamFlushScheduledAt) maxFlushDelayMs = Math.max(maxFlushDelayMs, Date.now() - streamFlushScheduledAt);
      streamFlushScheduledAt = 0;
      if (streamFlushTimer !== undefined) clearTimeout(streamFlushTimer);
      streamFlushTimer = undefined;
      if (pendingStreamEvents.length || contentDirty) {
        const eventsBatch = pendingStreamEvents;
        const contentSnap = contentDirty ? accumulated : undefined;
        pendingStreamEvents = [];
        contentDirty = false;
        const applyStarted = performance.now();
        applyStreamBatch(sessionId, assistantId, eventsBatch, contentSnap);
        batchCount++;
        batchEventCount += eventsBatch.length;
        maxBatchEvents = Math.max(maxBatchEvents, eventsBatch.length);
        maxApplyMs = Math.max(maxApplyMs, performance.now() - applyStarted);
        if (diagnosticRunId && (syncNow || Date.now() - lastBatchMetricAt >= 1000)) {
          void desktop()?.runs?.addEvent(diagnosticRunId, "status", {
            type: "renderer_batch_timing", batches: batchCount, events: batchEventCount,
            largestBatchEvents: maxBatchEvents, slowestApplyMs: Math.round(maxApplyMs * 100) / 100,
            longestScheduledFlushDelayMs: maxFlushDelayMs,
          });
          lastBatchMetricAt = Date.now();
        }
      }
      const now = Date.now();
      if (syncNow || now - lastStreamSyncAt >= 5000) {
        lastStreamSyncAt = now;
        syncSession();
      }
    };
    const queueStreamEvent = (event: MessageEvent, contentChanged = false) => {
      pendingStreamEvents.push(event);
      contentDirty ||= contentChanged;
      if (streamFlushTimer === undefined) {
        streamFlushScheduledAt = Date.now();
        streamFlushTimer = setTimeout(() => flushStreamUpdates(false), 32);
      }
    };
    // Create the durable contract before streaming. The hosted runtime gets a
    // copy, but resuming is always based on this desktop-owned record.
    let handoffId: string | undefined;
    let handoffPacket: GauntletHandoff | null = null;
    const bridge = desktop();
    let roleSetup: [Awaited<ReturnType<typeof runRoleModels>>, Awaited<ReturnType<typeof runRoleRoutes>>] = [{}, {}];
    try {
      if (!recoveryRequested && mode === "gauntlet" && bridge?.gauntlet) {
        const mentionedId = content.match(/Resume Gauntlet checkpoint\s+([\w-]+)/i)?.[1];
        const continuationText = content.replace(/^\s*start\s+fresh\s*[:,-]?\s*/i, "").trim() || content;
        const sessionPackets = await bridge.gauntlet.forSession(sessionId);
        const startFresh = /\bstart\s+fresh\b/i.test(content);
        const stopped = sessionPackets.find((candidate) => candidate.status === "cancelled") ?? null;
        const previous = mentionedId
          ? await bridge.gauntlet.get(mentionedId)
          : startFresh ? null
          : stopped ?? (/\bresume\b/i.test(content) ? sessionPackets.find((candidate) => candidate.status === "ready" || candidate.status === "accepted") ?? null : null);
        if (!previous && !gauntletBar.trim()) {
          setGauntletError("Choose a named, fetchable reference for the quality bar before starting the Gauntlet.");
          if (override) setText(content);
          restoreComposer("the Gauntlet needs a quality bar.");
          return;
        }
        const created = previous && (previous.status === "cancelled" || previous.status === "needs_input")
          ? await bridge.gauntlet.resume(previous.id, content) ?? previous
          : previous ?? await bridge.gauntlet.create({
          sessionId, workspaceKey, role: "coordinator", goal: continuationText, qualityBar: gauntletBar.trim(),
          effort: { model: selectedModel, outputDetail: runPreferences.outputDetail, reasoningSummary: runPreferences.reasoningSummary, reasoningEffort: runPreferences.reasoningEffort },
        });
        // Coordinator ownership is bookkeeping for durable recovery, not a
        // decision the user should have to make before their requested work can
        // start.  Record it as soon as a new desktop checkpoint exists.
        const packet = !previous && created.status === "ready"
          ? await bridge.gauntlet.accept(created.id, "desktop coordinator") ?? created
          : created;
        handoffId = packet.id;
        handoffPacket = packet;
        appendEvent(sessionId, assistantId, {
          type: "status",
            content: previous
              ? `Resumed Gauntlet checkpoint ${packet.id.slice(0, 8)} — your added context is attached to the preserved original goal, quality bar, and effort policy.`
              : `Gauntlet checkpoint ${packet.id.slice(0, 8)} saved — coordinator ownership, goal, quality bar, and effort policy are preserved locally.`,
          receivedAt: Date.now(), data: { type: "gauntlet_checkpoint", handoffId: packet.id },
        });
        syncSession();
      }
      // Ordinary Code uses the composer model across coordinator and workers.
      // Saved multi-role assignments belong to explicitly selected orchestration modes.
      if (mode !== "code") {
        const [plannedModels, plannedRoutes] = await Promise.all([runRoleModels(), runRoleRoutes()]);
        roleSetup = [plannedModels, await withSelectedModelRoutes(selectedModel, plannedModels, plannedRoutes)];
        // A role routed at an engine that is gone or not answering runs on your default
        // instead; say so in the transcript rather than substituting quietly.
        for (const notice of await runRoleNotices()) {
          appendEvent(sessionId, assistantId, { type: "status", content: notice, receivedAt: Date.now(), data: { type: "role_engine_fallback" } });
        }
      }
    } catch (err) {
      // The turn never reached the model: say so in the transcript and give the
      // composer its draft and attachments back.
      const reason = err instanceof Error ? err.message : String(err);
      appendEvent(sessionId, assistantId, { type: "log", content: `Error: ${reason}` });
      setStreaming(sessionId, false);
      syncSession();
      restoreComposer(`${reason}.`);
      return;
    }
    const [roleModels, roleRoutes] = roleSetup;
    const stopStream = streamChat({
      messages: history,
      mode,
      model: selectedModel,
      roleModels,
      roleRoutes,
      // Routines are ordinary repeatable-work requests, not Product Workshop
      // discovery sessions. Tell the router to keep this workspace in the
      // conversational path even when the prompt is ambiguous.
      skill: experience === "goals" ? "general" : undefined,
      style: runPreferences.outputDetail === "low" ? "concise" : runPreferences.outputDetail === "high" ? "explanatory" : undefined,
      gauntletBar: handoffPacket?.qualityBar ?? (mode === "gauntlet" ? gauntletBar.trim() : undefined),
      gauntletHandoff: mode === "gauntlet" && handoffId ? {
        id: handoffId, role: "coordinator", phase: "scope",
        goal: handoffPacket?.goal ?? content,
        qualityBar: handoffPacket?.qualityBar ?? gauntletBar.trim(),
          effort: {
          model: handoffPacket?.effort.model ?? selectedModel,
          outputDetail: handoffPacket?.effort.outputDetail ?? runPreferences.outputDetail,
          reasoningSummary: handoffPacket?.effort.reasoningSummary ?? runPreferences.reasoningSummary,
          reasoningEffort: handoffPacket?.effort.reasoningEffort ?? runPreferences.reasoningEffort,
          },
          clarifications: handoffPacket?.clarifications ?? [],
      } : undefined,
      collectiveDebate: collectiveDebate ?? undefined,
      coordinatorResume: recoveryRequested ?? undefined,
      attachments: outgoingAttachments,
      visionAssistant: visionAssistant.trim() || undefined,
      modeFlags: { ...MODE_FLAGS[mode], ...extraFlags, ...(runPreferences.reasoningEffort === "high" ? { ultrathink_mode: true } : {}) },
      sessionId,
      workspaceKey,
      currentProjectId: cwd ?? undefined,
      runMeta: { profile: "default" },
      onRunStarted: (runId) => {
        streamEstablished = true;
        diagnosticRunId = runId;
        updateMessageRunId(sessionId, assistantId, runId);
        if (handoffId && bridge?.gauntlet) {
          void bridge.gauntlet.patch(handoffId, { runId, phase: "scope", nextAction: "Coordinator is preparing the first builder handoff against the preserved quality bar." });
        }
        syncSession();
      },
      onUsage: (usage) => {
        setMessageUsage(sessionId, assistantId, usage);
        syncSession();
      },
      onEvent: (event) => {
        streamEstablished = true;
        let contentChanged = false;
        if (event.type === "tool_call_start" || event.type === "tool_call_result") {
          needsTurnBreak = true;
        }
        if (event.type === "message" || event.type === "response") {
          if (needsTurnBreak && accumulated && !accumulated.endsWith("\n\n")) {
            accumulated += accumulated.endsWith("\n") ? "\n" : "\n\n";
          }
          needsTurnBreak = false;
          accumulated += event.content;
          contentChanged = true;
        }
        queueStreamEvent({ ...event, receivedAt: Date.now() } as MessageEvent, contentChanged);
      },
      onDone: () => {
        if (streamFinished) return;
        streamFinished = true;
        flushStreamUpdates(true);
        appendEvent(sessionId, assistantId, { type: "status", content: "Response stream ended.", receivedAt: Date.now(), data: { type: "stream_complete" } });
        setStreaming(sessionId, false);
        // Code runs through DevHarness, which deliberately bypasses the
        // standard chat router's memory extraction hook. Mirror the completed
        // turn directly to MemPalace so Code has the same durable memory
        // behavior without double-extracting standard routes.
        if (extraFlags.dev_mode && accumulated.trim()) {
          void (async () => {
            const ownerId = await bridge?.identity.get().catch(() => "desktop") ?? "desktop";
            const count = await extractConversationMemory(`User: ${content}\nAssistant: ${accumulated}`, ownerId);
            if (count > 0) {
              appendEvent(sessionId, assistantId, { type: "status", content: `MemPalace stored ${count} durable memor${count === 1 ? "y" : "ies"}.`, receivedAt: Date.now(), data: { type: "memory_extract_complete", count } });
              syncSession();
            }
          })();
        }
        if (handoffId && bridge?.gauntlet) {
          const producedAnswer = accumulated.trim().length > 0;
          const needsCoordinatorInput = useStore.getState().activeSession(experience, workspaceKey)?.messages
            .find((message) => message.id === assistantId)?.events
            .some((event) => event.type === "clarification_card");
          void bridge.gauntlet.patch(handoffId, needsCoordinatorInput ? {
            status: "needs_input", phase: "scope",
            pending: ["Answer the coordinator's project-routing question", "Continue with the same quality bar and effort policy"],
            nextAction: "The coordinator needs a project decision. Answer its card; the original Gauntlet contract will be retained.",
          } : producedAnswer ? {
            // A finished SSE transport is not proof that the remote critic or
            // verification loop completed. Keep the durable run active and
            // let the automatic coordinator reconciliation report the actual
            // phase/completion state.
            nextAction: "Response stream ended; refreshing the durable coordinator state automatically.",
          } : {
            nextAction: "No response arrived on this transport; checking the durable coordinator state automatically before treating the run as blocked.",
          });
        }
        syncSession();
      },
      onError: (err) => {
        // An error arriving after onDone must not paint a red error onto a
        // reply that already finished successfully.
        if (streamFinished) return;
        streamFinished = true;
        flushStreamUpdates(true);
        appendEvent(sessionId, assistantId, { type: "log", content: `Error: ${err.message}` });
        setStreaming(sessionId, false);
        // No event ever arrived, so this was a transport failure rather than a
        // run that went wrong: put the draft back and show why, inline.
        if (!streamEstablished) restoreComposer(`${friendlyErrorWithDetail(err.message)}.`);
        if (handoffId && bridge?.gauntlet) {
          void bridge.gauntlet.patch(handoffId, {
            nextAction: "The connection ended unexpectedly; refreshing durable coordinator status automatically before any resume is offered.",
          });
        }
        syncSession();
      },
    });
    const stop = () => {
      flushStreamUpdates();
      stopStream();
    };
    setStreaming(sessionId, true, stop);
  }, [coordinatorResume, text, streaming, disabledReason, mode, experience, workspaceKey, extraFlags, runPreferences, gauntletBar, attachments, draftKey, gauntletDraftKey, hasImages, visionRoute, visionAssistant]);
  submitRef.current = submit;

  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);

  const isSlash = text.startsWith("/") && !text.trimStart().includes(" ") && !slashDismissed;
  const slashQuery = isSlash ? text.trimStart().slice(1).toLowerCase() : "";
  const slashMatches = isSlash
    ? SLASH_COMMANDS.filter((c) => c.cmd.slice(1).toLowerCase().startsWith(slashQuery) || c.label.toLowerCase().includes(slashQuery))
    : [];

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const selectSlashCommand = useCallback((cmd: SlashCommand) => {
    if (cmd.navigateTo) {
      setText("");
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
      setSlashDismissed(true);
      useStore.getState().setActiveTab(cmd.navigateTo);
      return;
    }
    setText(cmd.cmd + " ");
    if (cmd.targetMode && availableModes.includes(cmd.targetMode)) {
      setMode(cmd.targetMode);
      setModeNotice("");
    } else if (cmd.targetMode) {
      // The runtime reads slash prefixes from the message text itself, so an
      // unoffered command still shapes the run while the composer keeps showing
      // this workspace's mode. Say so instead of completing it silently.
      setModeNotice(lockMode
        ? `${cmd.cmd} selects ${MODE_LABELS[cmd.targetMode]}, but this composer always runs ${MODE_LABELS[lockMode]}.`
        : `${cmd.cmd} selects ${MODE_LABELS[cmd.targetMode]}, which this workspace doesn't offer — the command can still steer the run while the mode shown stays ${MODE_LABELS[mode]}.`);
    }
    setSlashDismissed(true);
    textareaRef.current?.focus();
  }, [availableModes, lockMode, mode, setMode]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isSlash && slashMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        selectSlashCommand(slashMatches[slashIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const textarea = textareaRef.current;
      const userMessages = (useStore.getState().activeSession(experience, workspaceKey)?.messages ?? [])
        .filter((m) => m.role === "user" && m.content?.trim())
        .map((m) => m.content);

      if (e.key === "ArrowUp") {
        const isAtStart = textarea ? (textarea.selectionStart === 0 && textarea.selectionEnd === 0) : !text;
        const canRecall = historyIndex !== -1 || isAtStart;
        if (canRecall && userMessages.length > 0) {
          e.preventDefault();
          if (historyIndex === -1) {
            draftBeforeHistoryRef.current = text;
            const newIdx = userMessages.length - 1;
            setHistoryIndex(newIdx);
            setText(userMessages[newIdx]);
          } else if (historyIndex > 0) {
            const newIdx = historyIndex - 1;
            setHistoryIndex(newIdx);
            setText(userMessages[newIdx]);
          }
          setTimeout(() => {
            if (textareaRef.current) {
              const len = textareaRef.current.value.length;
              textareaRef.current.setSelectionRange(len, len);
            }
          }, 0);
          return;
        }
      } else if (e.key === "ArrowDown") {
        if (historyIndex !== -1) {
          e.preventDefault();
          if (historyIndex < userMessages.length - 1) {
            const newIdx = historyIndex + 1;
            setHistoryIndex(newIdx);
            setText(userMessages[newIdx]);
          } else {
            setHistoryIndex(-1);
            setText(draftBeforeHistoryRef.current);
          }
          setTimeout(() => {
            if (textareaRef.current) {
              const len = textareaRef.current.value.length;
              textareaRef.current.setSelectionRange(len, len);
            }
          }, 0);
          return;
        }
      }
    }

    // Enter sends; Shift+Enter inserts a newline. Skip while an IME composition
    // is active so Enter can confirm candidates instead of sending.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (streaming) void sendMidRun();
      else submit();
    }
    if (e.key === "Escape" && streaming && stopStream) {
      stopRun();
    }
  };

  function stopRun(note = "Stopped by you.") {
    // A deliberate Stop cancels "send when it finishes": hand queued messages back
    // to the composer rather than firing them into a run the user just abandoned.
    if (note === "Stopped by you." && sessionQueue.length) {
      const returned = sessionQueue.map((item) => item.text).join("\n\n");
      setQueued((items) => items.filter((item) => item.sessionId !== currentSessionId));
      setText((current) => current.trim() ? `${returned}\n\n${current}` : returned);
      setSteerNotice("Queued message returned to the composer.");
    }
    stopStream?.();
    if (currentSessionId) {
      const message = useStore.getState().activeSession(experience, workspaceKey)?.messages.at(-1);
      if (message) appendEvent(currentSessionId, message.id, { type: "status", content: note, data: { type: "cancelled" } });
      setStreaming(currentSessionId, false);
      syncSessionById(currentSessionId);
    }
  }

  async function sendMidRun(action: MidRunAction = effectiveMidRun) {
    const content = text.trim();
    if (!content || !currentSessionId) return;
    if (action === "steer" && canSteer) {
      const accepted = await sendSteer(currentSessionId, content);
      if (accepted) {
        const message = useStore.getState().activeSession(experience, workspaceKey)?.messages.at(-1);
        if (message) appendEvent(currentSessionId, message.id, { type: "status", content: `You steered: ${content}`, data: { type: "steer_sent" } });
        setText("");
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
        setSteerNotice("");
        return;
      }
      setSteerNotice("The run couldn't take steering right now, so your message is still here. Send it when the run finishes, or interrupt.");
      return;
    }
    if (action === "queue") {
      setQueued((items) => [...items, { id: `q-${Date.now()}-${items.length}`, sessionId: currentSessionId, text: content }]);
      setText("");
      setHistoryIndex(-1);
      draftBeforeHistoryRef.current = "";
      setSteerNotice(attachments.length ? "Queued. Attachments stay in the composer and are not queued." : "");
      return;
    }
    // Interrupt: stop the run, then send this as the next message once streaming clears.
    resubmitAfterStop.current = true;
    stopRun("Interrupted by you.");
  }

  function chooseMidRun(action: MidRunAction) {
    setMidRunAction(action);
    saveMidRunAction(action);
  }

  return (
    <div className="memex-composer px-6 pb-5 pt-2 flex-shrink-0">
      <div className="max-w-conversation mx-auto">
        {streaming && runStatusEvents && <RunStatusBar events={runStatusEvents} waitingSince={waitingApproval?.receivedAt} />}
        {pendingApprovals.length > 0 ? <ApprovalPanel items={pendingApprovals} /> : <div className="bg-surface border border-border rounded-2xl px-3 pt-3 pb-2 focus-within:border-accent/50 transition-colors shadow-lg shadow-black/10 relative">
          {isSlash && slashMatches.length > 0 && (
            <div
              className="absolute bottom-full mb-2 left-0 right-0 max-h-72 overflow-y-auto rounded-xl border border-border/80 bg-surface shadow-2xl z-50 py-1 divide-y divide-border/20 backdrop-blur-md"
              id="slash-command-listbox"
              role="listbox"
              aria-label="Slash commands"
            >
              {slashMatches.map((cmd, idx) => (
                <button
                  key={cmd.cmd}
                  id={`slash-option-${idx}`}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={idx === slashIndex}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onClick={() => selectSlashCommand(cmd)}
                  className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-start gap-2.5 group ${
                    idx === slashIndex ? "bg-accent/15 text-text" : "text-text/85 hover:bg-surface2/60"
                  }`}
                  title={cmd.description}
                >
                  <span className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-accent">{cmd.cmd}</span>
                      <span className="font-medium text-text/90">{cmd.label}</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        cmd.category === "Flow"
                          ? "bg-purple-500/15 text-purple-400 border border-purple-500/30"
                          : cmd.category === "Workflow"
                          ? "bg-accent/15 text-accent border border-accent/30"
                          : "bg-surface2 text-muted border border-border/50"
                      }`}>
                        {cmd.category}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted leading-relaxed line-clamp-2 group-hover:text-text/80">
                      {cmd.description}
                    </p>
                  </span>
                  <span className="text-[10px] font-mono text-muted/60 px-1.5 py-0.5 rounded bg-surface2/80 mt-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                    Tab ↹
                  </span>
                </button>
              ))}
            </div>
          )}
          {modeNotice && (
            <p role="status" className="mb-2 px-2 text-xs text-yellow">
              {modeNotice}
              <button onClick={() => setModeNotice("")} className="ml-2 text-muted underline hover:text-text">Dismiss</button>
            </p>
          )}
          {sendError && (
            <p role="alert" className="mb-2 px-2 text-xs text-red">
              {sendError}
              <button onClick={() => setSendError("")} className="ml-2 text-muted underline hover:text-text">Dismiss</button>
            </p>
          )}
          {mode === "gauntlet" && <label className="mb-2 block px-2 text-xs text-muted">Quality bar
            <input aria-label="Gauntlet quality bar" value={gauntletBar} onChange={(event) => { setGauntletBar(event.target.value); setGauntletError(""); }} placeholder="A named, fetchable reference — URL, product, repo, or publication" className="mt-1 w-full rounded-md border border-border/60 bg-canvas px-2 py-1.5 text-xs text-text placeholder-faint focus:outline-none focus:border-accent" />
            {gauntletError && <span role="alert" className="mt-1 block text-xs text-yellow">{gauntletError}</span>}
          </label>}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1" data-testid="composer-attachments">
              {attachments.map((attachment) => (
                <span key={attachment.id} className="inline-flex max-w-full items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-xs text-text">
                  {attachment.mimeType.startsWith("image/") && <img src={`data:${attachment.mimeType};base64,${attachment.data}`} alt="" className="h-5 w-5 rounded object-cover" />}
                  <span className="truncate">{attachment.name}</span>
                  <span className="shrink-0 text-faint">{formatAttachmentSize(attachment.size)}</span>
                  <button type="button" aria-label={`Remove ${attachment.name}`} title={`Remove ${attachment.name}`} onClick={() => setAttachments((items) => items.filter((item) => item.id !== attachment.id))} className="shrink-0 text-muted hover:text-text">×</button>
                </span>
              ))}
            </div>
          )}
          {sessionQueue.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1" data-testid="queued-messages">
              {sessionQueue.map((item) => (
                <span key={item.id} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface2/60 px-2 py-1 text-xs text-text">
                  <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted">Queued next</span>
                  <span className="truncate">{item.text}</span>
                  <button type="button" aria-label="Remove queued message" title="Remove queued message"
                    onClick={() => setQueued((items) => items.filter((entry) => entry.id !== item.id))}
                    className="shrink-0 text-muted hover:text-text">×</button>
                </span>
              ))}
            </div>
          )}
          {attachmentNotice && <p role="status" className="mb-2 px-2 text-xs text-muted">{attachmentNotice}</p>}
          {hasImages && <div className="mb-2 space-y-1 px-2 text-xs text-muted">
            <p role="status">{visionRoute?.detail ?? "Checking image support…"}</p>
            <label className="flex items-center gap-2">Local vision assistant
              <input aria-label="Local vision assistant" className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1" placeholder="Automatic installed model" value={visionAssistant} onChange={(event) => {
                setVisionAssistant(event.target.value);
                try { localStorage.setItem("memex.visionAssistant", event.target.value); } catch { /* Preference only. */ }
              }} />
            </label>
          </div>}
          <div className="flex items-start gap-2">
            <div className="relative" ref={plusMenuRef}>
              <button 
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface2 text-faint hover:text-text hover:bg-surface2/80 transition-colors"
                title="Attach"
                aria-label="Attach files or add tools"
                aria-haspopup="menu"
                aria-expanded={plusMenuOpen}
                onClick={() => setPlusMenuOpen(!plusMenuOpen)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14"></path></svg>
              </button>
              {plusMenuOpen && (
                <Menu label="Attach and tools" onClose={() => setPlusMenuOpen(false)} className="absolute bottom-full left-0 mb-2 w-52 rounded-xl border border-border bg-surface/95 shadow-2xl z-50 p-2 text-sm text-text flex flex-col gap-0.5 backdrop-blur-md">
                  <div className="px-2 py-1 text-[10px] font-bold tracking-widest text-muted uppercase">Add</div>
                  <MenuItem onClick={() => void chooseTextAttachments()} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-surface2/60 transition-colors text-text/90 hover:text-text"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-faint"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.4l-6.6-6.6z"></path><path d="M14 2v7h7"></path></svg>Attach text files</MenuItem>
                  <p className="px-2 pb-1 text-[10px] leading-snug text-faint">Up to 4 total attachments. Text files: 128 KB each; contents are sent with this turn and are not saved in drafts.</p>
                  <MenuItem onClick={() => void chooseImageAttachments()} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-surface2/60 transition-colors text-text/90 hover:text-text"><span className="text-sm text-faint">▣</span>Attach images</MenuItem>
                  <p className="px-2 pb-1 text-[10px] leading-snug text-faint">PNG, JPEG, WebP, or GIF. Up to 5 MB each and 10 MB total; images are not saved in drafts.</p>
                  <div className="h-px bg-border/40 my-1 mx-2" />
                  <div className="px-2 py-1 text-[10px] font-bold tracking-widest text-muted uppercase">Tools</div>
                  <MenuItem onClick={() => { setPlusMenuOpen(false); setText("/sites "); textareaRef.current?.focus(); }} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-surface2/60 transition-colors text-text/90 hover:text-text"><span className="text-sm">🌐</span>Sites</MenuItem>
                  <MenuItem onClick={() => { setPlusMenuOpen(false); setText("/apps "); textareaRef.current?.focus(); }} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-surface2/60 transition-colors text-text/90 hover:text-text"><span className="text-sm">📱</span>Apps</MenuItem>
                  <MenuItem onClick={() => { setPlusMenuOpen(false); setText("/plugins "); textareaRef.current?.focus(); }} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs font-medium hover:bg-surface2/60 transition-colors text-text/90 hover:text-text"><span className="text-sm">🔌</span>Plugins</MenuItem>
                </Menu>
              )}
            </div>
            <textarea
              ref={textareaRef}
              value={text}
              disabled={!!disabledReason}
              onChange={(e) => {
                setText(e.target.value);
                setHistoryIndex(-1);
                if (!e.target.value.startsWith("/")) {
                  setSlashDismissed(false);
                }
              }}
              onKeyDown={handleKeyDown}
              {...(isSlash && slashMatches.length > 0 ? { "aria-controls": "slash-command-listbox", "aria-activedescendant": `slash-option-${slashIndex}` } : {})}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              placeholder={disabledReason ?? (streaming
                ? (effectiveMidRun === "steer" ? "Steer the run… (Enter to steer, Esc to stop)"
                  : effectiveMidRun === "queue" ? "Queue next… (Enter to queue, Esc to stop)"
                  : "Type to interrupt… (Enter to interrupt, Esc to stop)")
                : placeholder ?? "Message Memex…")}
              rows={1}
              // 15px (or the larger UI size setting); grows to about 8 lines, then scrolls.
              style={{ fieldSizing: "content", fontSize: "max(15px, var(--memex-ui-font-size, 14px))" } as React.CSSProperties}
              className="memex-conversation-text flex-1 min-w-0 bg-transparent px-1 text-text resize-none focus:outline-none placeholder-faint min-h-[1.714rem] max-h-[12.5rem] overflow-y-auto leading-relaxed"
            />
          </div>
          <div className="flex items-center justify-between mt-1.5">
            {/* Mode selector + model picker */}
            <div className="flex items-center gap-1">
              {lockMode ? (
                <span className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted">
                  <span className={`w-1.5 h-1.5 rounded-full ${MODE_DOT[mode]}`} />
                  {lockModeLabel ?? MODE_LABELS[mode]}
                </span>
              ) : (
                <div ref={modeRef} className="relative">
                  <button
                    onClick={() => setModeOpen((o) => !o)}
                    className={`flex h-7 items-center gap-1.5 px-2 rounded-md text-xs transition-colors
                      ${modeOpen ? "bg-surface2 text-text" : "text-muted hover:text-text hover:bg-surface2"}`}
                    title="Select mode"
                    aria-label={`Mode: ${MODE_LABELS[mode]}. Change mode`}
                    aria-haspopup="menu"
                    aria-expanded={modeOpen}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${MODE_DOT[mode]}`} />
                    {MODE_LABELS[mode]}
                    <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M2 3.5l3 3 3-3" />
                    </svg>
                  </button>
                  {modeOpen && (
                    <Menu label="Mode" onClose={() => setModeOpen(false)} className="absolute bottom-full mb-2 left-0 w-60 bg-canvas border border-border/60 rounded-xl shadow-2xl z-50 overflow-hidden py-1">
                      {availableModes.map((m) => (
                        <MenuItem
                          key={m}
                          onClick={() => { setMode(m); setModeOpen(false); setModeNotice(""); }}
                          className={`w-full text-left flex items-start gap-2 px-3 py-1.5 text-xs transition-colors
                            ${m === globalMode ? "bg-accent/10 text-text" : "text-text/80 hover:bg-surface2/60"}`}
                        >
                          <span className={`mt-1 w-1.5 h-1.5 rounded-full flex-shrink-0 ${MODE_DOT[m]}`} />
                          <span className="flex-1 min-w-0">
                            <span className="flex items-center gap-1.5">
                              <span className="font-medium">{MODE_LABELS[m]}</span>
                              {m === globalMode && (
                                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" className="text-accent">
                                  <path d="M1.5 5l3 3 4-5" />
                                </svg>
                              )}
                            </span>
                            <span className="block text-[10px] text-muted leading-snug">{MODE_DESC[m]}</span>
                          </span>
                        </MenuItem>
                      ))}
                    </Menu>
                  )}
                </div>
              )}
              <ModelPickerPopover />
              <RunControls experience={experience} workspaceKey={workspaceKey} />
              <ContextMeter />
            </div>

            <div className="flex items-center gap-1.5">
            {streaming && (
              <div className="flex items-center gap-1.5">
                <div role="radiogroup" aria-label="When you send during a run" className="flex h-7 items-center rounded-md border border-border/60 bg-surface2/40 p-0.5">
                  {([
                    ["steer", "Steer", "Send to the agent while it keeps working. It reads your message after its current step."],
                    ["queue", "Queue next", "Hold this message and send it automatically when the run finishes."],
                    ["interrupt", "Interrupt", "Stop the run and send your message as a new turn."],
                  ] as const).map(([value, label, desc]) => {
                    const unavailable = value === "steer" && !canSteer;
                    const selected = effectiveMidRun === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={unavailable}
                        onClick={() => chooseMidRun(value)}
                        title={unavailable ? "Only Code can take steering; other modes interrupt." : desc}
                        className={`h-6 rounded px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${selected ? "bg-accent text-canvas" : "text-muted hover:text-text"}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => void sendMidRun()}
                  disabled={!text.trim()}
                  className="h-7 rounded-md border border-border/60 px-2 text-[11px] font-medium text-text hover:bg-surface2 disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-transparent"
                  title={`Send with “${effectiveMidRun === "queue" ? "Queue next" : effectiveMidRun === "steer" ? "Steer" : "Interrupt"}” (Enter)`}
                >
                  Send
                </button>
              </div>
            )}
            <button
              onClick={streaming ? () => stopRun() : () => void submit()}
              disabled={!streaming && (!text.trim() || !!disabledReason)}
              className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors ${
                streaming
                  ? "bg-red/90 text-white hover:bg-red"
                  : "bg-accent text-canvas hover:bg-accentdim disabled:bg-surface2 disabled:text-faint disabled:cursor-not-allowed"
              }`}
              title={streaming ? "Stop" : "Send"}
            >
              {streaming ? (
                <span className="w-2.5 h-2.5 bg-current rounded-sm" />
              ) : (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M8 13V3M8 3L4 7M8 3l4 4" />
                </svg>
              )}
            </button>
            </div>
          </div>
          {steerNotice && <p role="status" className="mt-1 text-[11px] text-muted">{steerNotice}</p>}
          {!text && inputFocused && !streaming && !isSlash && (
            <p data-testid="composer-hint" className="mt-1 px-1 text-[11px] text-faint">Enter to send · Shift+Enter for a new line · / for commands</p>
          )}
        </div>}
      </div>
    </div>
  );
}
