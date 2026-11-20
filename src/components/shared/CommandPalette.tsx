import { Dialog } from "./Dialog";
import { useShallow } from "zustand/react/shallow";
import { useState, useEffect, useRef } from "react";
import { tabAllowed, useStore } from "../../lib/store";
import type { AppTab } from "../../types/memex";
import { toggleSidebarForLayout } from "../../lib/sidebar";
import { openSession, searchSessions } from "../../lib/session-search";
import { requestSettingsSection, searchSettingsSections } from "../../lib/settings-sections";
import { requestMemoryQuery, searchMemories, type MemoryHit } from "../../lib/memory-search";
import { requestAgentsTarget, searchAgentContent, type AgentHit } from "../../lib/agent-search";
import { requestHelpPage, searchWiki } from "../../lib/wiki";

interface Command {
  id: string;
  label: string;
  description?: string;
  action: () => void;
}

export function CommandPalette() {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const sessions = useStore((s) => s.sessions);
  const { setCommandPalette, setActiveTab, createSession, codeEnabled, featureFlags } = useStore(useShallow((s) => ({ setCommandPalette: s.setCommandPalette, setActiveTab: s.setActiveTab, createSession: s.createSession, codeEnabled: s.codeEnabled, featureFlags: s.featureFlags })));

  useEffect(() => {
    // Dialog moves focus in and restores it on close; this just makes sure the search box has it.
    inputRef.current?.focus();
  }, []);

  const close = () => setCommandPalette(false);

  const COMMANDS: Command[] = [
    { id: "open-chat", label: "Open Chat", action: () => { setActiveTab("chat"); close(); } },
    { id: "open-code", label: "Open Code", action: () => { setActiveTab("dev"); close(); } },
    { id: "open-studio", label: "Open Studio", action: () => { setActiveTab("studio"); close(); } },
    { id: "open-routines", label: "Open Routines", action: () => { setActiveTab("goals"); close(); } },
    { id: "open-loadout", label: "Open Agents", action: () => { setActiveTab("loadout"); close(); } },
    { id: "open-memory", label: "Open Memory", action: () => { setActiveTab("memory"); close(); } },
    { id: "open-schedules", label: "Open Scheduled work", action: () => { setActiveTab("schedules"); close(); } },
    { id: "open-skills", label: "Open Skills & plugins", action: () => { setActiveTab("skills"); close(); } },
    { id: "open-review", label: "Open Review", action: () => { setActiveTab("review"); close(); } },
    { id: "open-settings", label: "Open Settings", action: () => { setActiveTab("settings"); close(); } },
    { id: "open-help", label: "Open Help", action: () => { setActiveTab("help"); close(); } },
    { id: "new-session", label: "New Chat thread", action: () => { createSession("chat"); setActiveTab("chat"); close(); } },
    { id: "open-arena", label: "Open Model Arena", action: () => { setActiveTab("eval"); close(); } },
    { id: "toggle-sidebar", label: "Toggle sidebar",  action: () => { toggleSidebarForLayout(); close(); } },
  ];

  // Destinations the user has no access to (Code switched off, or revoked by the backend) are not offered.
  const COMMAND_TAB: Record<string, AppTab> = {
    "open-chat": "chat", "open-code": "dev", "open-studio": "studio",
    "open-routines": "goals", "open-loadout": "loadout", "open-memory": "memory",
    "open-schedules": "schedules", "open-skills": "skills", "open-review": "review",
  };
  const available = COMMANDS.filter((c) => !COMMAND_TAB[c.id] || tabAllowed({ codeEnabled, featureFlags }, COMMAND_TAB[c.id]));
  const commandMatches = query
    ? available.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()))
    : available;
  // Conversations: titles and message text. Code sessions are hidden while Code is off.
  const sessionCommands: Command[] = query.trim()
    ? searchSessions(sessions.filter((x) => x.experience !== "code" || codeEnabled), query).map((hit) => ({
        id: `session-${hit.session.id}`,
        label: hit.session.title || "Untitled conversation",
        description: hit.matchedIn === "message" ? hit.snippet : "Conversation",
        action: () => { openSession(hit.session); close(); },
      }))
    : [];
  // Settings sections: jump straight to one (Settings is always reachable).
  const settingsCommands: Command[] = query.trim()
    ? searchSettingsSections(query).map((hit) => ({
        id: `setting-${hit.title}`,
        label: `Settings: ${hit.title}`,
        description: hit.category,
        action: () => { requestSettingsSection(hit.title); setActiveTab("settings"); close(); },
      }))
    : [];
  // Memories: only when the Memory tab is reachable, searched after a short pause.
  const memoryAllowed = tabAllowed({ codeEnabled, featureFlags }, "memory");
  const [memoryHits, setMemoryHits] = useState<MemoryHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (!memoryAllowed || q.length < 3) { setMemoryHits([]); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void searchMemories(q, 4, controller.signal).then((hits) => { if (!controller.signal.aborted) setMemoryHits(hits); });
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, memoryAllowed]);
  const memoryCommands: Command[] = memoryHits.map((hit) => ({
    id: `memory-${hit.id || hit.content.slice(0, 24)}`,
    label: hit.content.replace(/\s+/g, " ").slice(0, 80),
    description: "Memory",
    action: () => { requestMemoryQuery(query.trim()); setActiveTab("memory"); close(); },
  }));
  // Agent Builder: agent and team specs and role lessons (plan D4), when the Agents tab is reachable.
  const agentsAllowed = tabAllowed({ codeEnabled, featureFlags }, "loadout");
  const [agentHits, setAgentHits] = useState<AgentHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (!agentsAllowed || q.length < 2) { setAgentHits([]); return; }
    let live = true;
    const timer = window.setTimeout(() => { void searchAgentContent(q).then((hits) => { if (live) setAgentHits(hits); }); }, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [query, agentsAllowed]);
  const agentCommands: Command[] = agentHits.map((hit) => hit.kind === "lesson" ? {
    id: `lesson-${hit.role}-${hit.lesson.key}`,
    label: hit.lesson.lesson.replace(/\s+/g, " ").slice(0, 80),
    description: `Lesson (${hit.role})`,
    action: () => { requestAgentsTarget({ section: "lessons", role: hit.role }); setActiveTab("loadout"); close(); },
  } : {
    id: `${hit.kind}-${hit.spec.ref}`,
    label: hit.spec.name || hit.spec.ref,
    description: `${hit.kind === "team" ? "Team" : "Agent"} · ${hit.spec.ref}`,
    action: () => {
      requestAgentsTarget(hit.kind === "team" ? { section: "teams", ref: hit.spec.ref } : { section: "builds", ref: hit.spec.ref });
      setActiveTab("loadout"); close();
    },
  });
  // Help pages (docs/wiki, bundled with the app).
  const helpCommands: Command[] = query.trim().length >= 2
    ? searchWiki(query).map((p) => ({
        id: `help-${p.slug}`, label: `Help: ${p.title}`, description: "Help",
        action: () => { requestHelpPage(p.slug); setActiveTab("help"); close(); },
      }))
    : [];
  const filtered = [...sessionCommands, ...commandMatches, ...settingsCommands, ...agentCommands, ...helpCommands, ...memoryCommands];

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(filtered.length - 1, 0)));
  }, [filtered.length]);

  const runActive = () => {
    if (filtered.length > 0) filtered[activeIndex]?.action();
  };

  return (
    <Dialog
      label="Command palette"
      onClose={close}
      overlayClassName="fixed inset-0 z-50 flex items-start justify-center pt-20"
      className="bg-surface border border-border rounded-xl shadow-2xl w-full max-w-lg overflow-hidden"
    >
      <div>
        <input
          ref={inputRef}
          aria-label="Search conversations and commands"
          aria-controls="command-palette-options"
          aria-activedescendant={filtered[activeIndex] ? `command-option-${filtered[activeIndex].id}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((index) => filtered.length ? (index + 1) % filtered.length : 0);
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((index) => filtered.length ? (index - 1 + filtered.length) % filtered.length : 0);
            }
            if (e.key === "Home") {
              e.preventDefault();
              setActiveIndex(0);
            }
            if (e.key === "End") {
              e.preventDefault();
              setActiveIndex(Math.max(filtered.length - 1, 0));
            }
            if (e.key === "Enter") runActive();
          }}
          placeholder="Search conversations, settings, agents, lessons, memories or type a command…"
          className="w-full px-4 py-3 bg-transparent text-text text-sm border-b border-border focus:outline-none placeholder-muted"
        />
        <div id="command-palette-options" className="max-h-80 overflow-y-auto py-1" role="listbox" aria-label="Commands">
          {filtered.map((cmd, index) => (
            <button
              key={cmd.id}
              id={`command-option-${cmd.id}`}
              onClick={cmd.action}
              role="option"
              aria-selected={index === activeIndex}
              className={`w-full text-left px-4 py-2 text-sm transition-colors flex items-center justify-between focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent ${index === activeIndex ? "bg-canvas" : "hover:bg-canvas"}`}
            >
              <span className="text-text truncate">{cmd.label}</span>
              {cmd.description && <span className="text-muted text-xs truncate ml-3 max-w-[60%]">{cmd.description}</span>}
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted">Nothing found in conversations, commands, settings, agents, lessons or memories</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
