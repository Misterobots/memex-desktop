/**
 * Tool approvals waiting on the user. The stream pushes a request here and keeps
 * reading; the composer shows it as a docked panel (ApprovalPanel) and answers via
 * decideApproval. Nothing here touches the transcript except the existing
 * "approval_expired" status event the stream hands in.
 */
import { create } from "zustand";
import { desktop } from "./desktop";
import { getAgentRuntime } from "./runtime-urls";
import { sendSteer } from "./dev-steer-api";

export type ApprovalScope = "once" | "session" | "workspace";

export interface PendingApproval {
  callId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  sessionId: string;
  workspaceKey: string;
  receivedAt: number;
  /** "expired": the runtime stopped waiting; shown briefly, then dropped. */
  status: "pending" | "expired" | "sending";
  error?: string;
  /** Lets the stream report the expiry in the transcript as before. */
  onExpired?: (info: { toolName: string; callId: string }) => void;
}

interface ApprovalState {
  items: PendingApproval[];
}

export const useApprovals = create<ApprovalState>(() => ({ items: [] }));

/** How long an expired request stays visible before it drops. */
export const EXPIRED_SHOW_MS = 2500;

const patch = (callId: string, change: Partial<PendingApproval>) =>
  useApprovals.setState((s) => ({ items: s.items.map((i) => (i.callId === callId ? { ...i, ...change } : i)) }));

export function dropApprovals(callIds: Iterable<string>): void {
  const ids = new Set(callIds);
  if (!ids.size) return;
  useApprovals.setState((s) => ({ items: s.items.filter((i) => !ids.has(i.callId)) }));
}

/** Pending approvals for one session, oldest first. */
export function approvalsForSession(items: PendingApproval[], sessionId: string | undefined): PendingApproval[] {
  return items.filter((i) => i.sessionId === (sessionId ?? ""));
}

export function clearApprovals(): void {
  useApprovals.setState({ items: [] });
}

/**
 * Queue a request. A grant the user already made for this tool (session or
 * workspace) answers it at once; installs are always reviewed.
 */
export function pushApproval(request: Omit<PendingApproval, "status" | "receivedAt"> & { receivedAt?: number }): void {
  const item: PendingApproval = { status: "pending", receivedAt: Date.now(), ...request };
  const enqueue = () => useApprovals.setState((s) => (
    s.items.some((i) => i.callId === item.callId) ? s : { items: [...s.items, item] }
  ));
  const bridge = desktop();
  if (item.toolName === "install_tool" || !bridge?.permissions?.check) { enqueue(); return; }
  void bridge.permissions.check({ toolName: item.toolName }).then((stored) => {
    if (stored) {
      // Answered by a remembered grant: no panel, same POST as a click would send.
      useApprovals.setState((s) => ({ items: [...s.items, item] }));
      void decideApproval(item.callId, true, stored);
    } else enqueue();
  }).catch(enqueue);
}

/** Answer a pending approval. Resolves true once the runtime has the answer. */
export async function decideApproval(callId: string, approved: boolean, scope: ApprovalScope = "once", denyNote?: string): Promise<boolean> {
  const item = useApprovals.getState().items.find((i) => i.callId === callId);
  const bridge = desktop();
  if (!item || item.status === "sending" || !bridge?.api) return false;
  patch(callId, { status: "sending", error: undefined });

  let effective: ApprovalScope = scope;
  if (approved && scope !== "once" && item.toolName !== "install_tool") {
    // Remember the grant main-side (the firewall store), as the popup did. If it can't be
    // saved the call is still approved, just not remembered.
    const saved = await bridge.permissions?.grant?.({ toolName: item.toolName, scope }).catch(() => false);
    if (saved === false) effective = "once";
  } else if (item.toolName === "install_tool") effective = "once";

  const action = approved ? "approve" : "deny";
  const auto = approved && effective !== "once" ? effective : "none";
  let status = 0;
  try {
    const response = await bridge.api.request({
      url: `${getAgentRuntime()}/api/v1/dev/${action}/${encodeURIComponent(callId)}`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto, tool_name: item.toolName, workspace_key: item.workspaceKey }),
    });
    status = response.status;
  } catch (error) {
    patch(callId, { status: "pending", error: error instanceof Error ? error.message : "Could not reach the runtime." });
    return false;
  }

  if (status === 404) {
    // The runtime stopped waiting (it skipped the tool and moved on).
    patch(callId, { status: "expired" });
    item.onExpired?.({ toolName: item.toolName, callId });
    setTimeout(() => dropApprovals([callId]), EXPIRED_SHOW_MS);
    return true;
  }
  if (status < 200 || status >= 300) {
    patch(callId, { status: "pending", error: `Approval ${action} failed (${status}).` });
    return false;
  }
  dropApprovals([callId]);
  const note = denyNote?.trim();
  if (!approved && note && item.sessionId) void sendSteer(item.sessionId, note);
  return true;
}
