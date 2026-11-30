import { createSignal } from "solid-js";
import type { DropEdge } from "../lib/split-tree";

// Shared state for pointer-driven pane drag-and-drop. The dragged pane sets
// `draggingPaneId`; every other pane reads `dropTarget` to highlight the zone
// the cursor is currently over.

export const [draggingPaneId, setDraggingPaneId] = createSignal<string | null>(
  null
);
export const [dropTarget, setDropTarget] = createSignal<{
  paneId: string;
  edge: DropEdge;
  // True when `edge` is flush against the workspace boundary, so the drop
  // should span the whole layout side (a full column/row) instead of
  // splitting only the pane under the cursor.
  root?: boolean;
} | null>(null);

// The id of the tab-chip the cursor is hovering during a pane drag. When set,
// releasing detaches the dragged pane into that tab (a cross-tab move) instead
// of splitting a pane in the current tab. Cleared when the cursor leaves the
// tab bar or the drag ends.
export const [dropTabId, setDropTabId] = createSignal<string | null>(null);

// True while the cursor is over the tab bar but not over any chip in it — the
// empty stretch, the drag region, the "+" button. Releasing there gives the
// dragged pane a tab of its own. Without this the only way to get a pane into a
// new tab was to open an empty one first and then drag onto its chip, which is
// two gestures for one intent.
export const [dropNewTab, setDropNewTab] = createSignal(false);

// --- Holding a dragged pane over a chip opens that tab -------------------------
// A quick release on a chip drops the pane beside that tab's active pane, which
// is rarely the exact spot. Held still on the chip for HOVER_SWITCH_MS, the tab
// comes to the front instead, mid-drag, and its panes' drop zones take over: the
// release then picks the edge, through the same drop path as any in-tab move
// (tabs.movePane, which accepts a source from another tab).
//
// The pane being dragged lives in a tab that is now hidden, so its component
// unmounts mid-gesture. That is why the drag listens on the window rather than
// on its title bar (Pane.tsx), and why this state is kept here, not in it.
//
// Switching tabs is the host's business, so the host hands over the three
// things this needs (App.tsx).

export const HOVER_SWITCH_MS = 500;

interface PaneDragHost {
  activeTabId: () => string;
  selectTab: (tabId: string) => void;
  tabOfPane: (paneId: string) => string | undefined;
}

let host: PaneDragHost | null = null;
export function setPaneDragHost(h: PaneDragHost) {
  host = h;
}

let hoverTabId: string | null = null;
let hoverTimer: number | undefined;
// The tab that was in front when the drag started, once a hold has switched
// away from it. A drag that ends in nothing puts it back: the user didn't ask
// to change tabs, only to look.
let originTabId: string | null = null;

/** The chip under a dragged pane, or null off the chips. Call on every move. */
export function hoverChipDuringPaneDrag(tabId: string | null) {
  if (tabId === hoverTabId) return;
  window.clearTimeout(hoverTimer);
  hoverTabId = tabId;
  if (!tabId || !host || tabId === host.activeTabId()) return;
  hoverTimer = window.setTimeout(() => {
    if (!host || hoverTabId !== tabId) return;
    originTabId ??= host.activeTabId();
    host.selectTab(tabId);
  }, HOVER_SWITCH_MS);
}

/** Whether a release on this chip would be a no-op: it is the pane's own tab. */
export function isOwnTabOfDraggedPane(paneId: string, tabId: string) {
  return host?.tabOfPane(paneId) === tabId;
}

/**
 * The pane drag is over. `cancelled` — Escape, or a release on nothing — goes
 * back to the tab the drag started in, if a hold switched away from it.
 */
export function endPaneDragTabs(cancelled: boolean) {
  window.clearTimeout(hoverTimer);
  hoverTabId = null;
  const origin = originTabId;
  originTabId = null;
  if (cancelled && origin && host && host.activeTabId() !== origin) {
    host.selectTab(origin);
  }
}

// Edge thresholds: the central 40% box is "center" (swap); otherwise the
// nearest border decides the split side.
export function computeDropEdge(
  x: number,
  y: number,
  rect: DOMRect
): DropEdge {
  const fx = (x - rect.left) / rect.width;
  const fy = (y - rect.top) / rect.height;
  if (fx > 0.3 && fx < 0.7 && fy > 0.3 && fy < 0.7) return "center";
  const dist: Record<Exclude<DropEdge, "center">, number> = {
    left: fx,
    right: 1 - fx,
    top: fy,
    bottom: 1 - fy,
  };
  return (Object.keys(dist) as Array<Exclude<DropEdge, "center">>).reduce(
    (best, edge) => (dist[edge] < dist[best] ? edge : best),
    "left" as Exclude<DropEdge, "center">
  );
}

// True when a drop should span the whole workspace side (a full column/row)
// instead of splitting just the pane under the cursor. The trigger is a thin
// band along the workspace's *outer* boundary: dropping in that strip, on an
// edge that is flush with the root, makes a full-height column (left/right) or
// full-width row (top/bottom). Dropping further inward returns false and falls
// through to a local pane split. This keeps both gestures reachable from any
// layout — e.g. in a side-by-side row you can still stack one pane above a
// single neighbour (inner drop) yet also drop a full-width row across the top
// (outer strip) — which a pure flush-with-edge test could not distinguish.
export function isRootEdgeDrop(
  paneEl: HTMLElement,
  edge: Exclude<DropEdge, "center">,
  x: number,
  y: number
): boolean {
  const rootEl = paneEl.closest<HTMLElement>("[data-split-root]");
  if (!rootEl) return false;
  const r = paneEl.getBoundingClientRect();
  const root = rootEl.getBoundingClientRect();
  const TOL = 2; // px slack so sub-pixel layout still counts as flush
  // Outer-strip thickness, scaled to the workspace so it stays a comfortable
  // target at any window size, clamped to a sane px floor/ceiling.
  const band = (extent: number) => Math.min(Math.max(extent * 0.12, 32), 140);
  switch (edge) {
    case "left":
      return Math.abs(r.left - root.left) <= TOL && x - root.left <= band(root.width);
    case "right":
      return Math.abs(r.right - root.right) <= TOL && root.right - x <= band(root.width);
    case "top":
      return Math.abs(r.top - root.top) <= TOL && y - root.top <= band(root.height);
    case "bottom":
      return Math.abs(r.bottom - root.bottom) <= TOL && root.bottom - y <= band(root.height);
  }
}
