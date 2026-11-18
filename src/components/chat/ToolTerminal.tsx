import { useState } from "react";
import { CopyButton } from "./CopyButton";
import type { MessageEvent } from "../../types/memex";
import { sanitizeActivityText } from "../../lib/workspace-outputs";

export interface TerminalSession {
  id: string;
  toolName: string;
  shellLabel: string;
  commandLine: string;
  cwd?: string;
  actor?: string;
  status: "running" | "done" | "failed" | "approval";
  exitCode?: number;
  progress?: string;
  output?: string;
  startEvent?: MessageEvent;
  eventIndex?: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function cleanStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = sanitizeActivityText(value).trim();
  return trimmed || undefined;
}

/** Format a tool call's arguments as a realistic terminal command line. */
export function formatTerminalCommand(toolName: string, rawInput: unknown, fallbackContent?: string): {
  shellLabel: string;
  commandLine: string;
  cwd?: string;
} {
  const input = typeof rawInput === "string"
    ? (() => { try { return asRecord(JSON.parse(rawInput)); } catch { return { command: rawInput }; } })()
    : asRecord(rawInput);
  const cwd = cleanStr(input.cwd ?? input.workdir ?? input.working_directory);

  switch (toolName) {
    case "run_command":
    case "bash":
    case "shell": {
      const cmd = cleanStr(input.command ?? input.cmd) ?? (typeof rawInput === "string" ? cleanStr(rawInput) : undefined) ?? "sh";
      return { shellLabel: "bash", commandLine: cmd, cwd };
    }
    case "install_tool": {
      const cmd = cleanStr(input.command) ?? cleanStr(input.package) ?? "install_tool";
      return { shellLabel: "bash · install", commandLine: cmd, cwd };
    }
    case "git": {
      const sub = cleanStr(input.command ?? input.subcommand ?? input.args) ?? "status";
      return { shellLabel: "git", commandLine: sub.startsWith("git ") ? sub : `git ${sub}`, cwd };
    }
    case "read_file": {
      const path = cleanStr(input.path ?? input.file_path ?? input.file) ?? "";
      const start = typeof input.start_line === "number" ? input.start_line : undefined;
      const end = typeof input.end_line === "number" ? input.end_line : undefined;
      const range = start && end ? `sed -n '${start},${end}p' ${path}` : start ? `tail -n +${start} ${path}` : `cat ${path || "file"}`;
      return { shellLabel: "fs · read", commandLine: range, cwd };
    }
    case "write_file": {
      const path = cleanStr(input.path ?? input.file_path ?? input.file) ?? "file";
      return { shellLabel: "fs · write", commandLine: `write ${path}`, cwd };
    }
    case "edit_file": {
      const path = cleanStr(input.path ?? input.file_path ?? input.file) ?? "file";
      return { shellLabel: "fs · patch", commandLine: `patch ${path}`, cwd };
    }
    case "list_directory": {
      const path = cleanStr(input.path ?? input.directory ?? input.dir) ?? ".";
      return { shellLabel: "fs · ls", commandLine: `ls -la ${path}`, cwd };
    }
    case "glob": {
      const pattern = cleanStr(input.pattern ?? input.glob) ?? "*";
      const path = cleanStr(input.path ?? input.directory) ?? ".";
      return { shellLabel: "search · glob", commandLine: `find ${path} -name "${pattern}"`, cwd };
    }
    case "grep": {
      const pattern = cleanStr(input.pattern ?? input.query) ?? "";
      const path = cleanStr(input.path ?? input.include) ?? ".";
      return { shellLabel: "search · grep", commandLine: `grep -rn "${pattern}" ${path}`, cwd };
    }
    case "web_search": {
      const query = cleanStr(input.query ?? input.q) ?? "";
      return { shellLabel: "web · search", commandLine: `search "${query}"` };
    }
    case "web_fetch": {
      const url = cleanStr(input.url) ?? "";
      return { shellLabel: "web · fetch", commandLine: `curl -sL ${url}` };
    }
    case "kb_search": {
      const query = cleanStr(input.query) ?? "";
      return { shellLabel: "kb · search", commandLine: `kb-search "${query}"` };
    }
    case "Task": {
      const desc = cleanStr(input.description ?? input.prompt) ?? "subagent";
      const sub = cleanStr(input.subagent_type) ?? "worker";
      return { shellLabel: `pioneer · ${sub}`, commandLine: `spawn --role ${sub} "${desc}"` };
    }
    default: {
      const direct = cleanStr(input.command ?? input.path ?? input.query);
      if (direct) return { shellLabel: toolName, commandLine: `${toolName} ${direct}`, cwd };
      const keys = Object.keys(input);
      if (keys.length > 0) {
        const flags = keys.slice(0, 3).map((k) => {
          const v = input[k];
          const s = typeof v === "string" ? v : JSON.stringify(v);
          return `--${k} ${s && s.length > 48 ? s.slice(0, 45) + "…" : s}`;
        }).join(" ");
        return { shellLabel: toolName, commandLine: `${toolName} ${flags}`, cwd };
      }
      const fallback = cleanStr(fallbackContent);
      return {
        shellLabel: toolName || "terminal",
        commandLine: fallback && !/^(Using tool:|Running |Ran )/i.test(fallback) ? fallback : (toolName || "command"),
        cwd,
      };
    }
  }
}

function parseExitAndOutput(rawOutput: string | undefined, isError: boolean): {
  output?: string;
  exitCode?: number;
  failed: boolean;
} {
  if (rawOutput === undefined) return { failed: isError };
  const exitMatch = rawOutput.match(/\[exit (\d+)\]\s*$/);
  const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
  const failed = isError || (exitCode !== undefined && exitCode !== 0) || /^(Error|Refused|Denied)\b/i.test(rawOutput.trim());
  return { output: rawOutput, exitCode, failed };
}

/**
 * Pair tool_start / tool_progress / tool_result events into chronological
 * terminal sessions. A session stays `status: "running"` only until its
 * matching `tool_result` arrives (or a later tool starts when no call_id was set).
 */
export function terminalSessionsFromEvents(events: MessageEvent[]): TerminalSession[] {
  const sessions: TerminalSession[] = [];
  const byCallId = new Map<string, TerminalSession>();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const data = asRecord(event.data);
    const rawType = String(data.type ?? event.type);
    const eventType = String(data.event_type ?? data.kind ?? "");
    const isStart = event.type === "tool_call_start" || rawType === "tool_start" || eventType === "tool_start";
    const isProgress = rawType === "tool_progress" || eventType === "tool_progress";
    const isApproval = rawType === "tool_approval_needed" || eventType === "tool_approval_needed";
    const isResult = event.type === "tool_call_result" || rawType === "tool_result" || eventType === "tool_result";

    if (!isStart && !isProgress && !isApproval && !isResult) continue;

    const toolName = cleanStr(data.tool_name ?? data.name ?? data.tool) ?? "run_command";
    if (toolName === "TodoWrite" || toolName === "todo_write") continue;

    const callId = cleanStr(data.tool_call_id ?? data.call_id) ?? "";
    const actor = cleanStr(event.pioneer_name ?? event.agent_name ?? data.pioneer_name ?? data.agent_name);
    const rawInput = data.tool_input ?? data.input ?? data.arguments ?? data.command;

    if (isStart || isApproval) {
      // If a previous unnamed session was still marked running, starting a new
      // tool means the previous one has moved on.
      if (!callId) {
        for (const prev of sessions) {
          if (prev.status === "running") prev.status = "done";
        }
      }
      const existing = callId ? byCallId.get(callId) : undefined;
      const formatted = formatTerminalCommand(toolName, rawInput, event.content);
      if (existing) {
        if (rawInput !== undefined) {
          existing.commandLine = formatted.commandLine;
          existing.shellLabel = formatted.shellLabel;
          existing.cwd = formatted.cwd;
        }
        if (isApproval) existing.status = "approval";
        continue;
      }
      const session: TerminalSession = {
        id: callId || `tool-${i}`,
        toolName,
        shellLabel: formatted.shellLabel,
        commandLine: formatted.commandLine,
        cwd: formatted.cwd,
        actor,
        status: isApproval ? "approval" : "running",
        startEvent: event,
        eventIndex: i,
      };
      sessions.push(session);
      if (callId) byCallId.set(callId, session);
      continue;
    }

    if (isProgress) {
      const target = (callId ? byCallId.get(callId) : undefined)
        ?? [...sessions].reverse().find((s) => s.toolName === toolName && s.status === "running");
      const progressValue = data.tool_progress;
      const statusMsg = cleanStr(data.status_msg ?? data.status ?? event.content);
      const progressText = typeof progressValue === "number"
        ? `${progressValue}%${statusMsg ? ` · ${statusMsg}` : ""}`
        : statusMsg;
      if (target) {
        target.progress = progressText;
      } else {
        const formatted = formatTerminalCommand(toolName, rawInput, event.content);
        const session: TerminalSession = {
          id: callId || `tool-${i}`,
          toolName,
          shellLabel: formatted.shellLabel,
          commandLine: formatted.commandLine,
          cwd: formatted.cwd,
          actor,
          status: "running",
          progress: progressText,
          startEvent: event,
          eventIndex: i,
        };
        sessions.push(session);
        if (callId) byCallId.set(callId, session);
      }
      continue;
    }

    if (isResult) {
      const rawOut = data.tool_output ?? data.output ?? data.result ?? data.content ?? event.content;
      const outStr = typeof rawOut === "string"
        ? rawOut
        : rawOut !== undefined && rawOut !== null
          ? JSON.stringify(rawOut, null, 2)
          : "";
      const { output, exitCode, failed } = parseExitAndOutput(outStr, data.is_error === true);
      const target = (callId ? byCallId.get(callId) : undefined)
        ?? [...sessions].reverse().find((s) => s.toolName === toolName && (s.status === "running" || s.status === "approval"))
        ?? [...sessions].reverse().find((s) => s.status === "running" || s.status === "approval");

      if (target) {
        target.status = failed ? "failed" : "done";
        target.output = output;
        target.exitCode = exitCode ?? (failed ? 1 : 0);
      } else {
        const formatted = formatTerminalCommand(toolName, rawInput, undefined);
        sessions.push({
          id: callId || `tool-${i}`,
          toolName,
          shellLabel: formatted.shellLabel,
          commandLine: formatted.commandLine,
          cwd: formatted.cwd,
          actor,
          status: failed ? "failed" : "done",
          output,
          exitCode: exitCode ?? (failed ? 1 : 0),
          startEvent: event,
          eventIndex: i,
        });
      }
    }
  }

  return sessions;
}

/** Render one simulated terminal window for an active or completed tool invocation. */
export function ToolTerminal({ session, live = false }: { session: TerminalSession; live?: boolean }) {
  const [visibleChars, setVisibleChars] = useState(8_000);
  const [copied, setCopied] = useState(false);
  const isRunning = live && (session.status === "running" || session.status === "approval");
  const [readerExpanded, setReaderExpanded] = useState<boolean | null>(null);
  const expanded = readerExpanded ?? isRunning;
  const output = session.output ?? "";
  const shownOutput = output.slice(0, visibleChars);
  const remaining = output.length - shownOutput.length;
  const failureSummary = session.status === "failed"
    ? (output.split("\n").filter(line => /(?:Error|Exception):/.test(line)).at(-1) ?? output.split("\n").find(line => line.trim()) ?? "Command failed").slice(0, 200)
    : "";

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(output ? `$ ${session.commandLine}\n${output}` : session.commandLine);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div
      role="region"
      aria-label={`Terminal: ${session.toolName}`}
      className="overflow-hidden rounded-lg border border-border/80 bg-terminal font-mono [font-size:var(--memex-code-font-size,0.8928rem)] shadow-sm"
    >
      {/* Terminal titlebar */}
      <div className="flex items-center gap-2 border-b border-border/60 bg-surface/90 px-3 py-1.5 font-sans text-[0.785rem] text-muted">
        <span aria-hidden className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-red/60" />
          <span className="h-2 w-2 rounded-full bg-yellow/60" />
          <span className="h-2 w-2 rounded-full bg-green/60" />
        </span>
        <span className="ml-1 font-medium text-text/90">{session.shellLabel}</span>
        {session.cwd && <span className="truncate text-[0.714rem] text-faint">in {session.cwd}</span>}
        {session.actor && <span className="rounded bg-surface2 px-1.5 py-0.5 text-[0.714rem] text-muted">{session.actor}</span>}
        <div className="ml-auto flex items-center gap-2">
          {isRunning ? (
            <span className="flex items-center gap-1.5 text-[0.714rem] font-medium text-accent">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent status-dot-active" />
              {session.status === "approval" ? "awaiting approval" : "running"}
            </span>
          ) : session.status === "failed" ? (
            <span className="rounded bg-red/15 px-1.5 py-0.5 text-[0.714rem] font-medium text-red">
              {session.exitCode !== undefined ? `exit ${session.exitCode}` : "failed"}
            </span>
          ) : (
            <span className="rounded bg-green/15 px-1.5 py-0.5 text-[0.714rem] font-medium text-green">
              {session.exitCode !== undefined ? `exit ${session.exitCode}` : "done"}
            </span>
          )}
          <button
            type="button"
            aria-label="Toggle command details"
            aria-expanded={expanded}
            onClick={() => setReaderExpanded(!expanded)}
            className="rounded px-1.5 py-0.5 text-xs text-muted hover:text-text"
          >{expanded ? "Hide details" : "Show details"}</button>
          <button
            type="button"
            onClick={() => void copyText()}
            className="rounded px-1.5 py-0.5 font-sans text-[0.714rem] text-faint hover:bg-surface2 hover:text-text"
            aria-label="Copy command and output"
          >
            {copied ? "Copied" : "Copy all"}
          </button>
        </div>
      </div>

      {failureSummary && !expanded && <p className="break-words px-3 py-2 text-xs text-red">{failureSummary}</p>}
      {/* Terminal body */}
      <div hidden={!expanded} className="space-y-1.5 px-3 py-2.5">
        <div className="flex max-h-40 overflow-auto items-start gap-2 break-all leading-relaxed text-text" aria-label="Command input">
          <span aria-hidden className="select-none font-bold text-accent">$</span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{session.commandLine}</span>
          {session.commandLine && <CopyButton text={session.commandLine} label="Copy command" />}
          {isRunning && (
            <span
              aria-label="Terminal running cursor"
              className="mt-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-accent align-middle"
            />
          )}
        </div>

        {isRunning && session.progress && (
          <pre className="whitespace-pre-wrap break-words [font-size:var(--memex-code-font-size,0.8928rem)] leading-relaxed text-muted">{session.progress}</pre>
        )}

        {!isRunning && shownOutput && (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-border/40 pt-2 [font-size:var(--memex-code-font-size,0.8928rem)] leading-relaxed text-text/80">
            {shownOutput}
          </pre>
        )}

        {!isRunning && remaining > 0 && (
          <button
            type="button"
            onClick={() => setVisibleChars((c) => c + 8_000)}
            className="font-sans text-[0.714rem] text-accent hover:underline"
          >
            Show next {Math.min(8_000, remaining).toLocaleString()} characters ({remaining.toLocaleString()} remaining)
          </button>
        )}
      </div>
    </div>
  );
}
