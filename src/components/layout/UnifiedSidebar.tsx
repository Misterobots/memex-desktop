import { Menu, MenuItem } from "../shared/Menu";
import { useEffect, useState } from "react";
import { useStore, sessionMatches, isCodeTab, codeAvailable, tabAllowed } from "../../lib/store";
import { desktop } from "../../lib/desktop";
import { requestSandbox } from "../shared/SandboxSetup";
import { SessionList } from "../sidebar/SessionList";
import { CreateProjectModal } from "./CreateProjectModal";
import { ProjectCard } from "./ProjectCard";
import type { AppTab } from "../../types/memex";
import { NARROW_PX, SIDEBAR_OVERLAY_EVENT, SIDEBAR_OVERLAY_STATE_EVENT } from "../../lib/sidebar";
import { studioKind, studioKindForExperience } from "../../lib/studio";
import { TAB_FOR_EXPERIENCE } from "../../lib/session-search";
import { archiveSessionWithUndo } from "../../lib/archive-undo";

function basename(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

const svg = (children: JSX.Element) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">{children}</svg>
);

/**
 * The workspaces of the Chat shell. Sites is a surface *inside* Design and
 * schedules are a tab *inside* Routines, so neither gets a second entry here.
 */
type NavItem = { tab: AppTab; label: string; icon: JSX.Element; modes: Array<"chat" | "code"> };
const WORKSPACE_NAV: NavItem[] = [
  // The deck of saved agent builds. The route id stays "loadout": that is the grid's
  // established tab, and renaming it would touch persisted state and every caller.
  { tab: "loadout", modes: ["code"], label: "Agents", icon: svg(<><circle cx="8" cy="5" r="2.5" /><path d="M3 14c.4-3 2-4.5 5-4.5s4.6 1.5 5 4.5" /></>) },
  { tab: "studio", modes: ["chat", "code"], label: "Studio", icon: svg(<><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M5 6h6M5 8.5h4M5 11h2" /><path d="M12.5 1.5v3M11 3h3" /></>) },
  { tab: "review", modes: ["code"], label: "Review", icon: svg(<><path d="M2 8s2.2-4.5 6-4.5S14 8 14 8s-2.2 4.5-6 4.5S2 8 2 8z" /><circle cx="8" cy="8" r="1.8" /></>) },
  { tab: "goals", modes: ["chat", "code"], label: "Routines", icon: svg(<><circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="3" /><circle cx="8" cy="8" r="0.5" fill="currentColor" /></>) },
  { tab: "skills", modes: ["code"], label: "Skills", icon: svg(<><path d="M3 2.5h7.5a2 2 0 012 2V13l-3-1.5L6.5 13V4.5a2 2 0 00-2-2z" /><path d="M10 6h3M11.5 4.5v3" /></>) },
  { tab: "help", modes: ["chat", "code"], label: "Help", icon: svg(<><circle cx="8" cy="8" r="6" /><path d="M6.3 6.2a1.8 1.8 0 113 1.4c-.7.5-1.3.9-1.3 1.8" /><circle cx="8" cy="11.6" r="0.5" fill="currentColor" /></>) },
  { tab: "memory", modes: ["chat", "code"], label: "Memory", icon: svg(<><ellipse cx="8" cy="4" rx="5.5" ry="2" /><path d="M2.5 4v8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V4" /><path d="M2.5 8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2" /></>) },
];


export interface UserProject {
  id: string;
  name: string;
  path: string;
}

export function UnifiedSidebar() {
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const codeOn = useStore((s) => s.codeEnabled);
  const featureFlags = useStore((s) => s.featureFlags);
  const shellMode = useStore((s) => s.shellMode);
  const studioKindId = useStore((s) => s.studioKind);
  const setStudioKind = useStore((s) => s.setStudioKind);
  const setShellMode = useStore((s) => s.setShellMode);
  const cwd = useStore((s) => s.cwd);
  const setCwd = useStore((s) => s.setCwd);
  const activeTab = useStore((s) => s.activeTab);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const createSession = useStore((s) => s.createSession);
  const activeSession = useStore((s) => s.activeSession);
  const setActiveSession = useStore((s) => s.setActiveSession);
  const sessionMeta = useStore(
    (s) => s.sessions.map((sess) => ({
      id: sess.id,
      title: sess.title,
      pinned: sess.pinned,
      experience: sess.experience,
      workspaceKey: sess.workspaceKey,
    })),
    (a, b) => a.length === b.length && a.every((item, idx) =>
      item.id === b[idx].id &&
      item.title === b[idx].title &&
      item.pinned === b[idx].pinned &&
      item.experience === b[idx].experience &&
      item.workspaceKey === b[idx].workspaceKey
    )
  );
  // Recents is how a user gets back to a conversation, so it starts open and
  // remembers the choice instead of hiding history behind a footer toggle.
  const [recentsOpen, setRecentsOpen] = useState(() => {
    try { return localStorage.getItem("memex.layout.recentsOpen") !== "0"; } catch { return true; }
  });
  const toggleRecents = () => setRecentsOpen((open) => {
    try { localStorage.setItem("memex.layout.recentsOpen", open ? "0" : "1"); } catch { /* storage unavailable */ }
    return !open;
  });
  // Below this width a permanent rail would leave the workspace unusable, so the
  // sidebar becomes a dismissible overlay instead.
  // The overlay's open state is transient and separate from the saved `sidebarOpen`
  // preference, which only governs the wide layout (see lib/sidebar.ts).
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < NARROW_PX);
  const [overlayOpen, setOverlayOpen] = useState(false);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(SIDEBAR_OVERLAY_STATE_EVENT, { detail: overlayOpen }));
    if (!overlayOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOverlayOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [overlayOpen]);
  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth < NARROW_PX;
      setNarrow(next);
      if (!next) setOverlayOpen(false);
    };
    const onToggle = () => setOverlayOpen((open) => !open);
    window.addEventListener("resize", onResize);
    window.addEventListener(SIDEBAR_OVERLAY_EVENT, onToggle);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener(SIDEBAR_OVERLAY_EVENT, onToggle);
    };
  }, []);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [projectMenuOpen, setProjectMenuOpen] = useState<string | null>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState<string | null>(null);
  // The "…" menus close on a click anywhere else or Escape, not only on their own button.
  useEffect(() => {
    if (!projectMenuOpen && !sessionMenuOpen) return;
    const close = () => { setProjectMenuOpen(null); setSessionMenuOpen(null); };
    const onPointer = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.("[data-sidebar-menu]")) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [projectMenuOpen, sessionMenuOpen]);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  const [projects, setProjects] = useState<UserProject[]>(() => {
    try {
      const stored = localStorage.getItem("memex.projects");
      if (stored) return JSON.parse(stored);
      // Migrate from customProjects if any exists
      const legacy = localStorage.getItem("memex.layout.customProjects");
      if (legacy) {
        const parsed = JSON.parse(legacy);
        return parsed.map((p: any) => ({
          id: p.id || `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: p.name,
          path: p.path,
        }));
      }
      return [];
    } catch {
      return [];
    }
  });

  const [archivedProjects, setArchivedProjects] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem("memex.layout.archivedProjects");
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });

  const archiveProject = (projectKey: string) => {
    setArchivedProjects(prev => {
      const next = new Set(prev);
      next.add(projectKey);
      try { localStorage.setItem("memex.layout.archivedProjects", JSON.stringify(Array.from(next))); } catch {}
      return next;
    });
  };

  const removeProject = (project: UserProject) => {
    if (useStore.getState().lastCodeCwd === project.path) useStore.setState({ lastCodeCwd: null });
    setProjects(prev => {
      const next = prev.filter(p => p.id !== project.id && p.path.toLowerCase() !== project.path.toLowerCase());
      try { localStorage.setItem("memex.projects", JSON.stringify(next)); } catch {}
      return next;
    });
    if (cwd === project.path) {
      setCwd(null);
      setActiveTab("chat");
    }
  };

  const handleCreateProject = (name: string, folderPath: string) => {
    const newProj: UserProject = {
      id: `proj-${Date.now()}`,
      name: name.trim() || basename(folderPath),
      path: folderPath,
    };
    setProjects(prev => {
      const next = [...prev.filter(p => p.path.toLowerCase() !== folderPath.toLowerCase()), newProj];
      try { localStorage.setItem("memex.projects", JSON.stringify(next)); } catch {}
      return next;
    });
    setArchivedProjects(prev => {
      if (!prev.has(newProj.id) && !prev.has(folderPath)) return prev;
      const next = new Set(prev);
      next.delete(newProj.id);
      next.delete(folderPath);
      try { localStorage.setItem("memex.layout.archivedProjects", JSON.stringify(Array.from(next))); } catch {}
      return next;
    });
    desktop()?.workspace.addRoot(folderPath);
    setCwd(folderPath);
    createSession("code", folderPath);
    setActiveTab("dev");
    setExpandedProjects(prev => new Set(prev).add(folderPath));
  };

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try { return Math.min(420, Math.max(180, Number(localStorage.getItem("memex.layout.unifiedSidebarWidth")) || 248)); } catch { return 248; }
  });
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!resizing) {
      try { localStorage.setItem("memex.layout.unifiedSidebarWidth", String(sidebarWidth)); } catch {}
      return;
    }
    const onMove = (e: PointerEvent) => {
      // The left sidebar width matches the pointer's X coordinate (bounded)
      const newWidth = Math.max(180, Math.min(420, e.clientX));
      setSidebarWidth(newWidth);
    };
    const onUp = () => setResizing(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [resizing, sidebarWidth]);

  // Close menus on click outside
  useEffect(() => {
    const handler = () => {
      setProjectMenuOpen(null);
      setSessionMenuOpen(null);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, []);

  const toggleProject = (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedProjects(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };



  if (narrow ? !overlayOpen : !sidebarOpen) return null;


  // Chat and Code are separate shells: each shows only its own sessions and tools. Design
  // and Routines are shared, so there the saved shell decides. With Code off there is only Chat.
  const codeEnabled = codeAvailable({ codeEnabled: codeOn, featureFlags });
  // Studio keeps its own threads and library beside the work, so the sidebar does not repeat them.
  const onStudio = (activeTab as AppTab) === "studio";
  const inCode = codeEnabled && (isCodeTab(activeTab) || (shellMode === "code" && (activeTab === "studio" || activeTab === "goals" || activeTab === "schedules")));
  const pinnedSessions = sessionMeta.filter(s => s.pinned && (s.experience === "code") === inCode);
  const navItems = WORKSPACE_NAV.filter((item) => item.modes.includes(inCode ? "code" : "chat") && tabAllowed({ codeEnabled: codeOn, featureFlags }, item.tab));
  // Run a navigation, then get out of the way when the sidebar is an overlay.
  const go = (fn: () => void) => () => { fn(); if (narrow) setOverlayOpen(false); };
  const openSession = (s: (typeof sessionMeta)[number]) => {
    setCwd(s.experience === "code" ? (s.workspaceKey ?? null) : null);
    setActiveSession(s.id);
    const kind = studioKindForExperience(s.experience);
    if (kind) setStudioKind(kind);
    setActiveTab(TAB_FOR_EXPERIENCE[s.experience] ?? "chat");
  };
  const togglePin = (id: string) => {
    const session = useStore.getState().sessions.find((item) => item.id === id);
    if (session) useStore.getState().setSessionPinned(id, !session.pinned);
  };
  const archiveSession = (id: string) => {
    archiveSessionWithUndo(id);
  };
  const visibleProjects = projects.filter(p => !archivedProjects.has(p.id) && !archivedProjects.has(p.path));

  return (
    <>
    {narrow && <div className="fixed inset-x-0 bottom-0 top-11 z-30 bg-black/50" aria-hidden="true" onClick={() => setOverlayOpen(false)} />}
    <aside
      style={{ width: narrow ? "min(82vw, 320px)" : sidebarWidth }}
      className={`flex flex-shrink-0 flex-col border-r border-border/60 bg-surface text-sm overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${narrow ? "fixed bottom-0 left-0 top-11 z-40 shadow-2xl" : "relative"}`}
    >
      
      {/* App Toggle and More Menu */}
      <div className="px-3 pt-3 pb-2 flex items-center gap-2">
        {codeEnabled ? <div className="flex bg-surface2 rounded-lg p-1 flex-1">
          <button
            onClick={go(() => { setShellMode("chat"); setCwd(null); setActiveTab("chat"); })}
            className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-colors ${!inCode ? "bg-surface text-text shadow-sm" : "text-faint hover:text-text"}`}
          >
            Chat
          </button>
          <button
            onClick={go(() => { setShellMode("code"); setActiveTab("dev"); requestSandbox(); })}
            className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-colors ${inCode ? "bg-surface text-text shadow-sm" : "text-faint hover:text-text"}`}
          >
            Code
          </button>
        </div> : <h2 className="flex-1 px-1 text-sm font-semibold text-text">Memex</h2>}
      </div>

      {inCode && <ProjectCard path={cwd || null} />}

      {/* Workspaces. Each of these was previously reachable only from the empty-chat
          welcome cards, so once a conversation existed there was no way back to them. */}
      <nav aria-label="Main navigation" className="px-2 py-2 space-y-0.5">
        {!inCode && <button
          onClick={go(() => { setCwd(null); setActiveTab("chat"); createSession("chat"); })}
          className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-left text-text hover:bg-surface2 transition-colors"
        >
          <span className="text-faint">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2 4.5A1.5 1.5 0 013.5 3h9A1.5 1.5 0 0114 4.5v6a1.5 1.5 0 01-1.5 1.5H6l-3 2.5v-2.5H3.5A1.5 1.5 0 012 10.5v-6z" />
            </svg>
          </span>
          <span>New chat</span>
        </button>}

        {navItems.map((item) => {
          const active = (activeTab === item.tab || (item.tab === "goals" && activeTab === "schedules")) && (inCode || !cwd);
          return (
            <button
              key={item.tab}
              onClick={go(() => { if (!inCode) setCwd(null); setActiveTab(item.tab); })}
              aria-current={active ? "page" : undefined}
              className={`w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${active ? "bg-surface2 text-text" : "text-muted hover:bg-surface2 hover:text-text"}`}
            >
              <span className={active ? "text-accent" : "text-faint"}>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Pinned */}
      <div className="px-2 pb-2">
        <h3 className="px-3 py-1.5 text-xs font-semibold text-faint">Pinned</h3>
        <div className="space-y-0.5 mt-0.5">
          {pinnedSessions.length > 0 ? pinnedSessions.map(s => (
            <button key={s.id} onClick={go(() => openSession(s))} className="w-full text-left px-3 py-1.5 rounded-md text-text hover:bg-surface2 truncate text-sm">
              {s.title}
            </button>
          )) : (
            <div className="px-3 py-1.5 text-xs text-muted">No pinned items</div>
          )}
        </div>
      </div>

      {/* Projects: Code only */}
      {inCode && <div className="px-2 pb-2">
        <div className="flex items-center justify-between px-3 py-1.5">
          <h3 className="text-xs font-semibold text-faint">Projects</h3>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setCreateProjectOpen(true)}
              className="p-1 text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors"
              title="Create project"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M8 3v10M3 8h10"/>
              </svg>
            </button>
          </div>
        </div>
        <div className="space-y-0.5 mt-0.5">
          {visibleProjects.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-muted">
              No projects yet. Click <span className="text-accent cursor-pointer hover:underline" onClick={() => setCreateProjectOpen(true)}>+</span> to create one.
            </div>
          ) : (
            visibleProjects.map(p => {
              const isSelected = cwd === p.path;
              const projectSessions = sessionMeta.filter(s => sessionMatches(s as any, "code", p.path) && !s.pinned);
              const isExpanded = expandedProjects.has(p.path);
              
              return (
                <div key={p.id || p.path} className="flex flex-col">
                  <div
                    className={`group relative flex items-center justify-between rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${
                      isSelected ? "bg-surface2 text-text font-medium" : "text-muted hover:bg-surface2 hover:text-text"
                    }`}
                    onClick={() => {
                      setCwd(p.path);
                      setActiveTab("dev");
                      setExpandedProjects(prev => new Set(prev).add(p.path));
                    }}
                  >
                    <div className="flex items-center gap-2.5 overflow-hidden">
                      <span className={isSelected ? "text-accent" : "text-faint"}>
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <path d="M2 3a1 1 0 011-1h3.5l1.5 1.5H13a1 1 0 011 1v8a1 1 0 01-1 1H3a1 1 0 01-1-1V3z"/>
                        </svg>
                      </span>
                      <span className="truncate">{p.name}</span>
                    </div>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch-reveal">
                      <button
                        className="p-1 text-faint hover:text-text hover:bg-surface3 rounded-md transition-colors"
                        title="New chat"
                        aria-label={`New chat in ${p.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          createSession("code", p.path);
                          setCwd(p.path);
                          setActiveTab("dev");
                          setExpandedProjects(prev => new Set(prev).add(p.path));
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <path d="M8 3v10M3 8h10"/>
                        </svg>
                      </button>
                      <div className="relative" data-sidebar-menu>
                        <button
                          className="p-1 text-faint hover:text-text hover:bg-surface3 rounded-md transition-colors"
                          aria-label={`Actions for ${p.name}`}
                          title="Project actions"
                          aria-haspopup="menu"
                          aria-expanded={projectMenuOpen === (p.id || p.path)}
                          onClick={(e) => {
                            e.stopPropagation();
                            setProjectMenuOpen(projectMenuOpen === (p.id || p.path) ? null : (p.id || p.path));
                          }}
                        >
                          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                            <path d="M3 8a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm6 0a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm6 0a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z"/>
                          </svg>
                        </button>
                        {projectMenuOpen === (p.id || p.path) && (
                          <Menu
                            label={`${p.name} actions`}
                            onClose={() => setProjectMenuOpen(null)}
                            className="absolute right-0 top-full mt-1 w-48 rounded-lg border border-border/60 bg-surface/95 shadow-xl z-50 py-1 text-xs text-text backdrop-blur-md"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <MenuItem
                              onClick={() => {
                                createSession("code", p.path);
                                setCwd(p.path);
                                setActiveTab("dev");
                                setProjectMenuOpen(null);
                                setExpandedProjects(prev => new Set(prev).add(p.path));
                              }}
                              className="w-full text-left px-3 py-1.5 hover:bg-surface2"
                            >
                              New chat
                            </MenuItem>
                            <MenuItem
                              onClick={() => {
                                desktop()?.shell?.openExternal('file:///' + p.path.replace(/\\/g, '/'));
                                setProjectMenuOpen(null);
                              }}
                              className="w-full text-left px-3 py-1.5 hover:bg-surface2"
                            >
                              Open in File Explorer
                            </MenuItem>
                            <MenuItem
                              onClick={() => {
                                archiveProject(p.id);
                                archiveProject(p.path);
                                setProjectMenuOpen(null);
                                if (cwd === p.path) {
                                  setCwd(null);
                                  setActiveTab("chat");
                                }
                              }}
                              className="w-full text-left px-3 py-1.5 hover:bg-red-500/10 text-red-400"
                            >
                              Archive
                            </MenuItem>
                            <MenuItem
                              onClick={() => {
                                removeProject(p);
                                setProjectMenuOpen(null);
                              }}
                              className="w-full text-left px-3 py-1.5 hover:bg-red-500/10 text-red-400"
                            >
                              Remove from Projects
                            </MenuItem>
                          </Menu>
                        )}
                      </div>
                      {projectSessions.length > 0 && (
                        <button
                          className="p-1 text-faint hover:text-text hover:bg-surface3 rounded-md transition-colors"
                          onClick={(e) => toggleProject(p.path, e)}
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            className={`transition-transform ${isExpanded ? "rotate-90" : ""}`}
                          >
                            <path d="M6 4l4 4-4 4"/>
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                
                {/* Nested sessions */}
                {isExpanded && projectSessions.length > 0 && (
                  <div className="ml-6 mt-0.5 space-y-0.5 border-l border-border/60 pl-2">
                    {projectSessions.map(s => {
                      const isSessionActive = activeSession("code", p.path)?.id === s.id && cwd === p.path && activeTab === "dev";
                      return (
                        <div key={s.id} className="group relative flex items-center justify-between">
                          <button
                            onClick={() => {
                              setCwd(p.path);
                              setActiveSession(s.id);
                              setActiveTab("dev");
                            }}
                            className={`w-full text-left px-2 py-1.5 text-xs rounded-md truncate transition-colors ${
                              isSessionActive ? "text-accent bg-accent/5 font-medium" : "text-muted hover:text-text hover:bg-surface2"
                            }`}
                          >
                            {s.title}
                          </button>
                          <div data-sidebar-menu className={`absolute right-1 items-center gap-0.5 bg-surface2 px-1 rounded-md shadow-sm group-hover:flex group-focus-within:flex focus-within:flex touch-reveal-flex ${sessionMenuOpen === s.id ? "flex" : "hidden"}`}>
                            <div className="relative">
                              <button
                                className="p-1 text-faint hover:text-text rounded-sm"
                                title="Conversation actions"
                                aria-label={`Actions for ${s.title}`}
                                aria-haspopup="menu"
                                aria-expanded={sessionMenuOpen === s.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSessionMenuOpen(sessionMenuOpen === s.id ? null : s.id);
                                }}
                              >
                                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                                  <path d="M3 8a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm6 0a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zm6 0a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z"/>
                                </svg>
                              </button>
                              {sessionMenuOpen === s.id && (
                                <Menu
                                  label={`${s.title} actions`}
                                  onClose={() => setSessionMenuOpen(null)}
                                  className="absolute right-0 top-full mt-1 w-36 rounded-lg border border-border/60 bg-surface shadow-xl z-50 py-1 text-xs text-text"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <MenuItem onClick={() => { togglePin(s.id); setSessionMenuOpen(null); }} className="w-full text-left px-3 py-1.5 hover:bg-surface2">{s.pinned ? "Unpin" : "Pin"}</MenuItem>
                                  <MenuItem onClick={() => { setSessionMenuOpen(null); archiveSession(s.id); }} className="w-full text-left px-3 py-1.5 hover:bg-red-500/10 text-red-400">Archive</MenuItem>
                                </Menu>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          }))}
        </div>
      </div>}

      {/* Context-aware sessions for the active experience. Code keeps its threads under
          each project, so its Recents would only repeat Chat's. */}
      {!inCode && !onStudio && (() => {
        type SessionExp = { experience: import("../../types/memex").ExperienceId; label: string; newLabel: string };
        const EXPERIENCE_MAP: Partial<Record<string, SessionExp>> = {
          chat:     { experience: "chat",           label: "Recents",       newLabel: "New chat" },
          goals:    { experience: "goals",          label: "Routines",      newLabel: "New routine" },
        };
        const studio = studioKind(studioKindId);
        const exp: SessionExp | undefined = activeTab === "studio"
          ? { experience: studio.experience, label: `${studio.label} threads`, newLabel: `New ${studio.label.toLowerCase()}` }
          : EXPERIENCE_MAP[activeTab];
        const sectionLabel = exp?.label ?? "Recents";
        return (
          <div className="mt-auto px-2 pb-3">
            <button onClick={toggleRecents} className="w-full flex items-center justify-between px-3 py-1.5 text-xs font-semibold text-faint hover:text-text rounded-md hover:bg-surface2 transition-colors">
              <span>{sectionLabel}</span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={`transition-transform ${recentsOpen ? "rotate-90" : ""}`}>
                <path d="M6 4l4 4-4 4"/>
              </svg>
            </button>
            {recentsOpen && (
              <div className="mt-1">
                <SessionList
                  experience={exp?.experience ?? "chat"}
                  newLabel={exp?.newLabel ?? "New chat"}
                />
              </div>
            )}
          </div>
        );
      })()}

      <button
        type="button"
        aria-label="Resize sidebar"
        title="Drag to resize sidebar"
        onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setResizing(true); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") { event.preventDefault(); setSidebarWidth((value) => Math.max(180, value - 16)); }
          if (event.key === "ArrowRight") { event.preventDefault(); setSidebarWidth((value) => Math.min(420, value + 16)); }
          if (event.key === "Home") { event.preventDefault(); setSidebarWidth(180); }
          if (event.key === "End") { event.preventDefault(); setSidebarWidth(420); }
        }}
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={180}
        aria-valuemax={420}
        aria-valuenow={sidebarWidth}
        className="absolute -right-1 top-0 z-10 h-full w-2 touch-none cursor-col-resize hover:bg-accent/20 focus:outline-none focus:bg-accent/20"
      />
      <CreateProjectModal
        isOpen={createProjectOpen}
        onClose={() => setCreateProjectOpen(false)}
        onCreate={handleCreateProject}
      />
    </aside>
    </>
  );
}
