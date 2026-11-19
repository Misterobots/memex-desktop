import { useStore } from "./store";

/** Below this width the sidebar is a dismissible overlay rather than a rail. */
export const NARROW_PX = 768;
export const SIDEBAR_OVERLAY_EVENT = "memex:toggle-sidebar-overlay";
/** Fired by the sidebar whenever its overlay opens or closes; `detail` is the new open state. */
export const SIDEBAR_OVERLAY_STATE_EVENT = "memex:sidebar-overlay-state";

export const isNarrowViewport = () => typeof window !== "undefined" && window.innerWidth < NARROW_PX;

/**
 * Toggle the sidebar for the current layout. The saved `sidebarOpen` preference
 * belongs to the wide layout only: on a narrow window the overlay's open state is
 * transient, so peeking at it and dismissing it never hides the rail after the
 * window is widened again.
 */
export function toggleSidebarForLayout(): void {
  if (isNarrowViewport()) window.dispatchEvent(new Event(SIDEBAR_OVERLAY_EVENT));
  else useStore.getState().toggleSidebar();
}
