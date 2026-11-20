export type AppTab = "chat" | "dev" | "research" | "goals" | "design" | "art" | "memory" | "eval" | "pulls" | "schedules" | "skills" | "sites" | "studio" | "review" | "admin" | "settings" | "loadout" | "help";
/** The top-level product workspace, independent from the selected destination. */
export type AppShellMode = "chat" | "code";

/** Conversational products own separate histories and lifecycle state. */
export type ExperienceId = "chat" | "code" | "research" | "goals" | "product_design" | "sites" | "design";

// ---------------------------------------------------------------------------
// Task board types (mobile Codex loop — mirrors agent_runtime /v1/tasks)
// ---------------------------------------------------------------------------
export type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_input" | "awaiting_judgment";
export type ApprovalState = "none" | "pending" | "approved" | "denied";

export interface Task {
  coordination_id:   string;
  session_id?:       string;
  title?:            string;
  status:            TaskStatus;
  phase:             number;        // 0..5
  phase_name?:       string;
  workers_total:     number;
  workers_completed: number;
  workers_failed:    number;
  /** Original user prompt, when retained by the task board for precise recovery. */
  prompt?:           string;
  scope?:            string;
  approval_state:    ApprovalState;
  preview_url?:      string;
  started_at:        number;
  updated_at?:       number;
  ended_at?:         number;
  has_diff?:         boolean;
  summary?:          string;        // detail only
  error?:            string;        // detail only
  /** Present only for tasks created against a git_url-linked repo (New Task
   *  composer / POST /v1/tasks with dev_project_id). */
  repo_url?:         string;
  branch?:           string;
  /** Present for any task created against a linked dev project — git_url-linked
   *  or blank/local — the reliable field to correlate a task back to its
   *  project. Use this, not repo_url matching (blank projects have no
   *  git_url at all). */
  dev_project_id?:   string;
}

export interface TaskWorker {
  worker_id:     string;
  role?:         string;
  task?:         string;
  phase?:        string;
  pioneer_name?: string;
  status:        string;
  output?:       string;
  started_at?:   number;
  completed_at?: number;
}

export type ChatDisplayMode = "none" | "normal" | "summary" | "thought";
export type OutputDetail = "low" | "medium" | "high";
export type ReasoningSummary = "auto" | "concise" | "detailed" | "none";
export type ReasoningEffort = "low" | "medium" | "high";

/** Per-workspace run controls, deliberately separate from the chosen model. */
export interface WorkspaceRunPreferences {
  outputDetail: OutputDetail;
  reasoningSummary: ReasoningSummary;
  reasoningEffort: ReasoningEffort;
}

/** Wire/storage identifiers remain legacy-compatible; use MODE_LABELS for UI copy. */
export type MemexMode =
  | "chat"
  | "code"
  | "swarm"
  | "research"
  | "design"
  | "think"
  | "plan"
  | "gauntlet"
  | "workshop";

/**
 * The runtime routes on these flags alone — the desktop never sends a mode
 * string, so this table is the whole contract between the two.
 */
export const MODE_FLAGS: Record<MemexMode, Record<string, boolean>> = {
  chat:     {},
  code:     { dev_mode: true },
  // Collective is perspective research: the coordinator only enters Perspective
  // Research Mode when it is orchestrating (swarm_mode) *and* asked to research
  // (research_mode). Either flag on its own yields a build loop or a single
  // librarian pass, neither of which is a Collective.
  swarm:    { swarm_mode: true, research_mode: true },
  research: { research_mode: true },
  design:   { design_mode: true },
  think:    { ultrathink_mode: true },
  plan:     { swarm_mode: true, ultraplan_mode: true },
  gauntlet: { swarm_mode: true, gauntlet_mode: true },
  workshop: { workshop_mode: true },
};

export const MODE_LABELS: Record<MemexMode, string> = {
  chat:     "Chat",
  code:     "Code",
  swarm:    "Collective",
  research: "Research",
  design:   "Design",
  think:    "Think",
  plan:     "Plan",
  gauntlet: "Gauntlet",
  workshop: "Workshop",
};

/** Display legacy values without renaming saved sessions or runtime contracts. */
export const modeLabel = (mode: string): string => MODE_LABELS[mode as MemexMode] ?? mode;

export type EventType =
  | "artifact"
  | "message"
  | "status"
  | "thought"
  | "response"
  | "log"
  | "agent_event"
  | "clarification_card"
  | "tool_call_start"
  | "tool_call_result";

export interface StreamDelta {
  content: string;
  type: EventType;
  agent_name?: string;
  pioneer_name?: string;
}

export interface StreamChunk {
  choices: Array<{ delta: StreamDelta; finish_reason: string | null }>;
}

export interface TokenUsage {
  promptTokens:     number;
  completionTokens: number;
  totalTokens:      number;
  /** Provider-reported estimate in USD; absent when the runtime has no price data. */
  costUsd?:         number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Safe attachment metadata shown with a sent user message; no paths or file contents. */
  attachments?: Array<{ name: string; mimeType: string; size: number }>;
  events: MessageEvent[];
  timestamp: number;
  mode: MemexMode;
  runId?: string;
  usage?: TokenUsage;
}

// ---------------------------------------------------------------------------
// Run Inspector types (mirrored from electron/run-store.ts)
// ---------------------------------------------------------------------------
export type RunStatus = "running" | "done" | "error" | "cancelled";
export type RunEventType =
  | "message_chunk"
  | "tool_call"
  | "permission"
  | "memory_read"
  | "memory_write"
  | "file_write"
  | "status"
  | "error"
  | "done";

export interface RunRecord {
  id:         string;
  sessionId:  string;
  startedAt:  string;  // ISO-8601
  endedAt?:   string;
  status:     RunStatus;
  mode:       MemexMode;
  model:      string;
  profile:    string;
  message:    string;
  eventCount: number;
}

export interface RunEvent {
  runId:   string;
  seq:     number;
  type:    RunEventType;
  ts:      string;  // ISO-8601
  payload: Record<string, unknown>;
}

export interface MessageEvent {
  type: EventType;
  content: string;
  agent_name?: string;
  pioneer_name?: string;
  /** Structured payload for clarification_card events (rides outside `content`). */
  clarification?: ClarificationCard;
  /** Full raw delta for rich (non-text) events — generic escape hatch so new
   *  structured event types are available to renderers without a parser change. */
  data?: Record<string, unknown>;
  /** Browser receipt time, used to make the live execution timeline legible. */
  receivedAt?: number;
}

export interface Session {
  id: string;
  title: string;
  experience: ExperienceId;
  /** Code sessions are additionally isolated to the project folder. */
  workspaceKey?: string;
  createdAt: number;
  updatedAt?: number;   // last activity — used for cross-device sync ordering
  messages: ChatMessage[];
  displayMode?: ChatDisplayMode;
  pinned?: boolean;
  /** D9 — the model chosen *for this conversation*. Absent means "never chosen here",
   * which resolves to the active profile's default; it is not the same state as a
   * session someone set back to a different model. A thread you put on qwen3:14b
   * should not move because another thread used something else. */
  model?: string;
}

/** What the native health loop pushes. The `ollama*` extras name the engines behind the Ollama line. */
export interface HealthPush {
  agentRuntime: ConnectionStatus["agentRuntime"];
  mempalace:    ConnectionStatus["mempalace"];
  ollama:       ConnectionStatus["ollama"];
  ollamaEngines?: Array<{ id: string; label: string; reachable: boolean; managedGpuLane?: boolean; source: string; baseUrl?: string }>;
  ollamaVia?: string | null;
  ollamaFix?: string;
  ollamaSuggestStart?: boolean;
  checkedAt: string;
}

export interface ConnectionStatus {
  agentRuntime: "connected" | "disconnected" | "checking";
  mempalace:    "connected" | "disconnected" | "checking";
  ollama:       "connected" | "disconnected" | "checking";
  /** Which Ollama engines back the "ollama" line (absent until the first native health push). */
  ollamaDetail?: Pick<HealthPush, "ollamaEngines" | "ollamaVia" | "ollamaFix" | "ollamaSuggestStart">;
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface ClarificationCard {
  question: string;
  context?: string;
  options?: Array<{ label: string; value: string; description?: string }>;
  allow_freetext?: boolean;
  card_type?: string;
}

// ---------------------------------------------------------------------------
// Eval Bench types (mirrored from electron/eval-store.ts)
// ---------------------------------------------------------------------------
export interface EvalCase {
  id:            string;
  name:          string;
  input:         string;
  mode:          MemexMode;
  model:         string;
  /** Ordered arena entrants. `model` remains the legacy/default entrant. */
  models?:       string[];
  expectedNotes: string;
  rubric:        string;
  workspaceRoot?: string;
  createdAt:     string;
}

export interface EvalResult {
  id:         string;
  caseId:     string;
  runId?:     string;
  /** The entrant that produced this result, absent on legacy records. */
  model?:     string;
  startedAt:  string;
  endedAt?:   string;
  latencyMs?: number;
  output:     string;
  score?:     number;
  notes?:     string;
}

// ---------------------------------------------------------------------------
// Skill Registry types
// ---------------------------------------------------------------------------
export interface SkillEntry {
  id:          string;
  name:        string;
  version:     string;
  enabled:     boolean;
  sourcePath:  string;
  description: string;
  modifiedAt:  string;
  scope?:       "project" | "user";
}
