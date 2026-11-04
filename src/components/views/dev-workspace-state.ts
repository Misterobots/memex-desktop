export type PrimaryPane = "chat" | "editor" | "tasks" | "print";
export interface WorkspaceView { primary: PrimaryPane; openFile: string | null }
const key = (cwd: string) => `memex.code-view.v1:${cwd}`;
export function readWorkspaceView(cwd: string): WorkspaceView {
  const fallback: WorkspaceView = { primary: "chat", openFile: null };
  try {
    const saved = JSON.parse(localStorage.getItem(key(cwd)) ?? "null");
    if (!saved || !["chat", "editor", "tasks", "print"].includes(saved.primary)) return fallback;
    const root = cwd.replace(/\\/g, "/").replace(/\/$/, "");
    const path = typeof saved.openFile === "string" ? saved.openFile.replace(/\\/g, "/") : null;
    if (path && (!root || !path.startsWith(root + "/") || path.split("/").includes(".."))) return fallback;
    return { primary: saved.primary, openFile: path };
  } catch { return fallback; }
}
export function saveWorkspaceView(cwd: string, view: WorkspaceView): void {
  try { localStorage.setItem(key(cwd), JSON.stringify(view)); } catch { /* buffers report their own recovery failures */ }
}
