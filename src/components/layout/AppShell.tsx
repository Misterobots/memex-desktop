import { useEffect, useState, type CSSProperties } from "react";
import { useStore } from "../../lib/store";
import { applyAppearanceToDocument, DEFAULT_APPEARANCE } from "../../lib/workspace-themes";
import { StatusBar } from "./StatusBar";
import { UnifiedSidebar } from "./UnifiedSidebar";
import { ChatView } from "../views/ChatView";
import { GoalsView } from "../views/GoalsView";
import { StudioView } from "../views/StudioView";
import { ReviewView } from "../views/ReviewView";
import { MemoryView } from "../views/MemoryView";
import { DevView } from "../views/DevView";
import { SettingsView }   from "../views/SettingsView";
import { SchedulesView } from "../views/SchedulesView";
import { SkillsView } from "../views/SkillsView";
import { AgentsView } from "../views/AgentsView";
import { HelpView } from "../views/HelpView";
import { DiffReviewModal } from "../shared/DiffReviewModal";
import { ExportPanel }     from "../shared/ExportPanel";
import { UndoToastHost } from "../shared/UndoToastHost";
import { DiffReviewContext, useDiffReviewStore } from "../../hooks/useDiffReview";
import { IDENTITY_CHANGED_EVENT, refreshFeatureFlags } from "../../lib/user-permissions";

function AppShellInner() {
  const activeTab = useStore((s) => s.activeTab);
  const uiScale = useStore((s) => s.uiScale);
  const uiDensity = useStore((s) => s.uiDensity);
  const appearance = useStore((s) => s.appearance);
  const diffReview = useDiffReviewStore();
  const [exportOpen, setExportOpen] = useState(false);

  // What this user may use comes from the backend; re-read it whenever the identity changes.
  useEffect(() => {
    void refreshFeatureFlags();
    const reload = () => void refreshFeatureFlags();
    window.addEventListener(IDENTITY_CHANGED_EVENT, reload);
    return () => window.removeEventListener(IDENTITY_CHANGED_EVENT, reload);
  }, []);

  // Ctrl+Shift+E → open export dialog
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setExportOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Keep Tailwind's rem-based typography, spacing, and theme CSS variables in
  // sync with the user's persisted UI scale and Appearance preferences.
  useEffect(() => {
    const prefs = appearance ?? DEFAULT_APPEARANCE;
    applyAppearanceToDocument(prefs, uiScale, document.documentElement);
    if (prefs.mode !== "system" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onSchemeChange = () => applyAppearanceToDocument(prefs, uiScale, document.documentElement);
    media.addEventListener?.("change", onSchemeChange);
    return () => media.removeEventListener?.("change", onSchemeChange);
  }, [uiScale, appearance]);

  return (
    <DiffReviewContext.Provider value={diffReview}>
      <div
        className="flex flex-col h-full bg-canvas"
        data-density={uiDensity}
        style={{ "--memex-density-gap": uiDensity === "compact" ? "0.75" : "1" } as CSSProperties}
      >
        <StatusBar />
        <div className="flex flex-1 min-h-0">
          <UnifiedSidebar />
          {/* Every routed view must fill the region: a view whose own root omits
              flex-1 (Memory, Settings) otherwise shrinks to its content width. */}
          <div className="flex min-h-0 min-w-0 flex-1 [&>*]:min-h-0 [&>*]:min-w-0 [&>*]:flex-1">
            {activeTab === "chat"      && <ChatView />}
            {activeTab === "goals"     && <GoalsView />}
            {activeTab === "studio"    && <StudioView />}
            {activeTab === "memory"    && <MemoryView />}
            {activeTab === "dev"       && <DevView />}
            {activeTab === "eval"      && <AgentsView initial="arena" />}
            {activeTab === "review"    && <ReviewView />}
            {activeTab === "schedules" && <SchedulesView />}
            {activeTab === "skills"    && <SkillsView />}
            {activeTab === "loadout"   && <AgentsView />}
            {activeTab === "settings"  && <SettingsView />}
            {activeTab === "help"      && <HelpView />}
          </div>
        </div>
      </div>
      {diffReview.pending && (
        <DiffReviewModal
          filePath={diffReview.pending.filePath}
          oldContent={diffReview.pending.oldContent}
          newContent={diffReview.pending.newContent}
          onApprove={diffReview.approve}
          onReject={diffReview.reject}
        />
      )}
      {exportOpen && <ExportPanel onClose={() => setExportOpen(false)} />}
      <UndoToastHost />
    </DiffReviewContext.Provider>
  );
}

export function AppShell() {
  return <AppShellInner />;
}
