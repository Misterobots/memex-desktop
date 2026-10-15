import { useEffect, useState, type CSSProperties } from "react";
import { useStore } from "../../lib/store";
import { StatusBar } from "./StatusBar";
import { UnifiedSidebar } from "./UnifiedSidebar";
import { ChatView } from "../views/ChatView";
import { GoalsView } from "../views/GoalsView";
import { ResearchView } from "../views/ResearchView";
import { ArtView } from "../views/ArtView";
import { DesignView } from "../views/DesignView";
import { MemoryView } from "../views/MemoryView";
import { DevView } from "../views/DevView";
import { SettingsView }   from "../views/SettingsView";
import { EvalBenchView }  from "../views/EvalBenchView";
import { UserPermissionsView } from "../views/UserPermissionsView";
import { PullRequestsView } from "../views/PullRequestsView";
import { SchedulesView } from "../views/SchedulesView";
import { SkillsView } from "../views/SkillsView";
import { AgentsView } from "../views/AgentsView";
import { SitesView } from "../views/SitesView";
import { DiffReviewModal } from "../shared/DiffReviewModal";
import { ExportPanel }     from "../shared/ExportPanel";
import { DiffReviewContext, useDiffReviewStore } from "../../hooks/useDiffReview";
import { IDENTITY_CHANGED_EVENT, refreshFeatureFlags } from "../../lib/user-permissions";

function AppShellInner() {
  const { activeTab, uiScale, uiDensity } = useStore();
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

  // Keep Tailwind's rem-based typography and spacing in sync with the user's
  // persisted UI scale. This intentionally affects app chrome only; generated
  // files and previews retain their own dimensions.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--memex-ui-scale", String(uiScale));
    root.style.fontSize = `${14 * uiScale}px`;
    return () => {
      root.style.removeProperty("--memex-ui-scale");
      root.style.fontSize = "14px";
    };
  }, [uiScale]);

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
            {activeTab === "research"  && <ResearchView />}
            {activeTab === "goals"     && <GoalsView />}
            {activeTab === "design"    && <DesignView />}
            {activeTab === "art"       && <ArtView />}
            {activeTab === "memory"    && <MemoryView />}
            {activeTab === "dev"       && <DevView />}
            {activeTab === "eval"      && <EvalBenchView />}
            {activeTab === "pulls"     && <PullRequestsView />}
            {activeTab === "schedules" && <SchedulesView />}
            {activeTab === "skills"    && <SkillsView />}
            {activeTab === "loadout"   && <AgentsView />}
            {activeTab === "sites"     && <SitesView />}
            {activeTab === "admin"     && <UserPermissionsView />}
            {activeTab === "settings"  && <SettingsView />}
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
    </DiffReviewContext.Provider>
  );
}

export function AppShell() {
  return <AppShellInner />;
}
