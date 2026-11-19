import { useEffect, useState } from "react";
import { SandboxGate } from "./components/shared/SandboxSetup";
import { AppShell } from "./components/layout/AppShell";
import { CommandPalette } from "./components/shared/CommandPalette";
import { SplashScreen } from "./components/shared/SplashScreen";
import { SetupWizard } from "./components/onboarding/SetupWizard";
import { hydrateSavedSessions, useStore } from "./lib/store";
import { checkHealth } from "./lib/memex-client";
import { desktop, isDesktop } from "./lib/desktop";
import { initRuntimeUrls } from "./lib/runtime-urls";
import { fetchRemoteSessions } from "./lib/conv-sync";
import { recoverTerminalRuns } from "./lib/run-recovery";

export default function App() {
  const setConnections = useStore((s) => s.setConnections);
  const setCommandPalette = useStore((s) => s.setCommandPalette);
  const commandPaletteOpen = useStore((s) => s.commandPaletteOpen);
  const [wizardDone, setWizardDone] = useState<boolean | null>(null); // null = loading
  const [runtimeReady, setRuntimeReady] = useState(false);

  // Check wizard completion state on startup
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) { setWizardDone(true); return; } // web mode — skip wizard
    bridge.config.getWizardDone().then((done) => setWizardDone(done)).catch(() => setWizardDone(true));
  }, []);

  useEffect(() => {
    // Setup is a hard gate: don't restore sessions, initialize runtime URLs,
    // or mount the working app until this installation is configured.
    if (wizardDone !== true) return;
    // Load active profile URLs before any requests fire, then unblock UI
    // immediately while remote sessions and terminal run recovery finish in background.
    initRuntimeUrls().then(async () => {
      setRuntimeReady(true);
      await hydrateSavedSessions();
      if (!isDesktop()) return;
      try {
        const remote = await fetchRemoteSessions();
        if (remote.length) useStore.getState().mergeRemoteSessions(remote);
      } catch {}
      const bridge = desktop();
      if (bridge?.runs) {
        try {
          const runs = await bridge.runs.getRecent(150);
          const sessions = await recoverTerminalRuns(useStore.getState().sessions, runs, (id) => bridge.runs.getEvents(id));
          useStore.setState({ sessions });
        } catch {}
      }
    }).catch(() => {}).finally(() => setRuntimeReady(true));

    // Health status — prefer native push events in Electron, fall back to JS polling
    let id: ReturnType<typeof setInterval> | undefined;
    let offHealth: (() => void) | undefined;

    if (isDesktop()) {
      const bridge = desktop()!;
      // Subscribe to native health:status events from main process
      offHealth = bridge.health.onStatus((s) => {
        setConnections({
          agentRuntime: s.agentRuntime,
          mempalace:    s.mempalace,
          ollama:       s.ollama,
          ollamaDetail: { ollamaEngines: s.ollamaEngines, ollamaVia: s.ollamaVia, ollamaFix: s.ollamaFix, ollamaSuggestStart: s.ollamaSuggestStart },
        });
      });
      // Seed with last known status if available
      bridge.health.getLast().then((s) => {
        if (s) setConnections({
          agentRuntime: s.agentRuntime,
          mempalace:    s.mempalace,
          ollama:       s.ollama,
          ollamaDetail: { ollamaEngines: s.ollamaEngines, ollamaVia: s.ollamaVia, ollamaFix: s.ollamaFix, ollamaSuggestStart: s.ollamaSuggestStart },
        });
      });
    } else {
      // Browser dev — JS fetch-based polling
      const poll = async () => {
        const h = await checkHealth();
        setConnections({
          agentRuntime: h.agentRuntime ? "connected" : "disconnected",
          mempalace:    h.mempalace    ? "connected" : "disconnected",
          ollama:       h.ollama       ? "connected" : "disconnected",
        });
      };
      poll();
      id = setInterval(poll, 30_000);
    }

    // Native bridge handlers
    const bridge = desktop();
    if (bridge) {
      // Quick entry → prefill chat input
      bridge.onQuickSubmit((text) => {
        window.dispatchEvent(new CustomEvent("chat:prefill", { detail: text }));
      });

      // File/folder drop → switch to dev tab
      bridge.onOpenPath((_path) => {
        useStore.getState().setActiveTab("dev");
      });

      // Global shortcut: new conversation
      (window as any).__memexNewConversation = () => {
        const { createSession: cs, setActiveTab } = useStore.getState();
        cs("chat");
        setActiveTab("chat");
      };

      // File type handler: .memex / .claude
      (window as any).__memexImportFile = (path: string) => {
        window.dispatchEvent(new CustomEvent("memex:importFile", { detail: path }));
      };

      // Keep the persisted project context. DevView validates/recovers the
      // folder when the user returns to Code; clearing it here discarded the
      // last project on every desktop restart and broke task/draft restoration.
    }

    return () => {
      if (id)        clearInterval(id);
      if (offHealth) offHealth();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizardDone]);

  // Ctrl+K command palette
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPalette(!commandPaletteOpen);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [commandPaletteOpen, setCommandPalette]);

  const handleWizardComplete = () => {
    desktop()?.config.setWizardDone();
    setWizardDone(true);
  };

  // Skipping setup still records completion so it is not forced again; the guided
  // setup stays available from Settings → Local LLMs.
  const handleWizardSkip = () => {
    desktop()?.config.setWizardDone();
    setWizardDone(true);
  };

  // Show a lightweight splash (never a blank window) while startup state loads.
  if (wizardDone === null || (wizardDone && !runtimeReady)) {
    return <SplashScreen onContinue={() => { setWizardDone((d) => d ?? true); setRuntimeReady(true); }} />;
  }

  return (
    <>
      {wizardDone ? <>
        <AppShell />
        {commandPaletteOpen && <CommandPalette />}
        <SandboxGate />
      </> : <SetupWizard onComplete={handleWizardComplete} onSkip={handleWizardSkip} />}
    </>
  );
}
