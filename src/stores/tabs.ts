import { createSignal } from "solid-js";
import { clearZoom, forgetPane, isCollapsed, toggleCollapsed } from "./pane-view";
import { nanoid } from "nanoid";
import type {
  AppState,
  Tab,
  TabId,
  PaneType,
  PaneId,
  SplitNode,
  SnapshotPane,
  SidebarView,
} from "../types";
import {
  createLeaf,
  collectLeaves,
  firstLeafId,
  findLeafNode,
  insertBeside,
  closePane,
  moveLeaf,
  moveLeafToRootEdge,
  findParentSplit,
  findPaneInDirection,
  stepPane,
  setSplitDirection,
  toggleSplitDirection,
  equalizeSplits,
  type DropEdge,
  type FocusDirection,
} from "../lib/split-tree";
import {
  destroyTerminal,
  releaseTerminal,
  getTerminalInstance,
  getTerminalCwd,
  registerRevival,
  onSnapshotInputChange,
} from "../lib/terminal-registry";
import { detachPtys, releasePty } from "../lib/pty";
import type { TransferTab } from "../backends/types";
import {
  rebuildTab,
  serializeLeaf,
  serializeTab,
} from "../lib/transfer";
import {
  hydrateNode,
  hydrateTab,
  snapshotNode,
  snapshotTab,
} from "../lib/session-snapshot";
import { registerPendingRestore } from "../lib/session-restore";
import {
  captureScreens,
  saveScreens,
  screenKeyOf,
  screenThunk,
} from "../lib/session-screens";
import {
  flushSession,
  forgetWindowLayout,
  takeLegacySession,
  validateWindowSnapshot,
  popClosed,
  recordClosedPane,
  recordClosedTab,
  saveSession,
} from "./history";
import { restoreLastSession } from "./settings";
import { closeWindow } from "./window-chrome";
import { paneKind } from "../lib/pane-kinds";
import { loadSidebarView, saveSidebarView } from "../lib/sidebar-state";
import { offerUndo } from "./undo-toast";

function createTerminalTab(cwd = ""): Tab {
  const leaf = createLeaf({ kind: "terminal", ptyId: null, cwd });
  return {
    id: nanoid(8),
    title: "Terminal",
    manualTitle: false,
    root: leaf,
    activePaneId: leaf.id,
    paneHistory: [],
  };
}

// A label for a closed pane in the history: what the shell last called itself,
// or the file a viewer pane was showing. Only ever shown in the UI — nothing
// keys off it — so any of the fallbacks is fine.
function paneEntryTitle(leaf: Extract<SplitNode, { type: "leaf" }>): string {
  if (leaf.pane.kind === "terminal") {
    const instance = getTerminalInstance(leaf.id);
    return (
      instance?.title ||
      getTerminalCwd(leaf.id).split(/[\\/]/).filter(Boolean).pop() ||
      "Terminal"
    );
  }
  if (!("filePath" in leaf.pane)) return paneKind(leaf.pane.kind)?.title(leaf.id, leaf.pane) ?? "File";
  return leaf.pane.filePath.split(/[\\/]/).pop() || "File";
}

// --- Focus history (MRU) ---------------------------------------------------
// Both tabs and panes remember where focus came from, so closing the active one
// returns you there instead of to a position-derived neighbour. Without this,
// splitting a pane and closing the new one dumps you on the tree's *first* leaf
// — which, with three or more panes, is nowhere near where you were working.
//
// The lists are plain MRU stacks: most recent first, no duplicates, and they
// never contain the currently active id (it's re-pushed only when focus moves
// away from it). They're bounded because a long session cycling panes would
// otherwise grow them without limit; 32 is far past any reachable pane count
// and keeps the whole thing to one small array per tab.

const FOCUS_HISTORY_LIMIT = 32;

function pushMru<T>(history: T[], id: T | null | undefined): T[] {
  if (id === null || id === undefined) return history;
  return [id, ...history.filter((x) => x !== id)].slice(0, FOCUS_HISTORY_LIMIT);
}

// Focus `paneId` within `tab`, recording where focus is leaving from.
function focusPaneInTab(tab: Tab, paneId: PaneId): Tab {
  if (tab.activePaneId === paneId) return tab;
  return {
    ...tab,
    activePaneId: paneId,
    // Push the outgoing pane and drop the incoming one: the active id is never
    // also in the history, so reseatFocus can take the head without checking.
    paneHistory: pushMru(tab.paneHistory, tab.activePaneId).filter(
      (id) => id !== paneId
    ),
  };
}

// Rebuild a tab around a pruned tree: drop dead ids from the history and, when
// the pane that just went away held focus, hand it to the most recent survivor.
// Falling back to the first leaf keeps the old behavior for the one case it was
// ever right — a pane closed before anything else in the tab was focused.
function reseatFocus(tab: Tab, newRoot: SplitNode, closedId: PaneId): Tab {
  const alive = new Set(collectLeaves(newRoot).map((l) => l.id));
  const history = tab.paneHistory.filter((id) => alive.has(id));
  if (tab.activePaneId !== closedId) {
    return { ...tab, root: newRoot, paneHistory: history };
  }
  const [recent, ...rest] = history;
  return {
    ...tab,
    root: newRoot,
    activePaneId: recent ?? firstLeafId(newRoot),
    paneHistory: recent ? rest : history,
  };
}

// --- Boot state ------------------------------------------------------------
// What goes into a window is decided by initWindow(), below, and by nothing
// else. The rule it exists to keep is that no tab may render before that
// decision: a rendered tab has already mounted its pane and spawned a pty, and
// replacing the state afterwards would leave that shell running with nothing
// pointing at it. The store therefore starts with no tabs at all.

// A reload is not a restart, and restoring across one would be actively wrong:
// the ptys live in the main process, which a renderer reload doesn't touch. The
// old shells are still running — restoring the layout would spawn a second set
// beside them and leak the first. A real cold start has no ptys to collide with,
// which is the case this feature is for.
function isRendererReload(): boolean {
  try {
    const [nav] = performance.getEntriesByType(
      "navigation"
    ) as PerformanceNavigationTiming[];
    return nav?.type === "reload";
  } catch (_) {
    // No Navigation Timing (or a shape we don't recognize) — treat it as a cold
    // start, which is the common case and the one the user asked for.
    return false;
  }
}

// Hand each hydrated pane the three things it inherits from its snapshot but
// can't carry in the tree: the resumable session that was running in it, the
// screen it had on it, and the name the shell had given it. Hydration has just
// minted the pane id all three are keyed by, and the pane has not mounted yet, so
// this is the one window in which they can be registered.
//
// `screens` is a *promise* on the boot path. The screens are read from a file the
// host owns, and firing that read without waiting on it is the whole point: each
// pane's replay is gated behind its own live output (see attachTerminal), so the
// answer can arrive a few milliseconds after the shell has already spawned. That
// keeps a multi-megabyte read off the path to the first prompt — which the old
// localStorage version could not do, being synchronous by construction.
//
// Reopen-closed-tab passes no screens at all: the closed stack is 25 entries deep
// and keeping a screen for each would cost more than the whole rest of the app's
// storage. A reopened tab comes back named and in the right directory, with a
// clean shell.
function adoptSnapshotPanes(withScreens: boolean) {
  return (paneId: PaneId, pane: SnapshotPane) => {
    if (pane.kind !== "terminal") return;
    if (pane.session) registerPendingRestore(paneId, pane.session);
    // A thunk, so nothing is read until the pane mounts and asks. A key with
    // nothing behind it resolves to "" and the pane opens empty, which is what
    // should happen for a snapshot written before screens existed, or one whose
    // screen was dropped. Panes with neither a key nor a name get no entry at all.
    const screen = withScreens ? screenThunk(screenKeyOf(pane)) : undefined;
    if (screen || pane.title) {
      registerRevival(paneId, { screen, title: pane.title });
    }
  };
}

// One window's saved tabs, hydrated — or null when there is nothing usable in
// them, restore is switched off, or this is a renderer reload (the previous shells
// are still alive in that case, and restoring would spawn a second set beside them).
//
// `raw` comes from the host, which holds one of these per window and hands each
// window its own. It is validated here rather than trusted: it round-tripped
// through a file that may have been written by an older version or edited by hand.
function restoredTabs(
  raw: { tabs?: unknown[]; activeTabIndex?: number } | null
): { tabs: Tab[]; activeTabId: TabId } | null {
  if (!restoreLastSession() || isRendererReload()) return null;
  const saved = validateWindowSnapshot(raw);
  if (!saved) return null;
  const adopt = adoptSnapshotPanes(true);
  const tabs = saved.tabs.map((t) => hydrateTab(t, adopt));
  if (!tabs.length) return null;
  return { tabs, activeTabId: (tabs[saved.activeTabIndex] ?? tabs[0]).id };
}

// A window starts empty and is filled by initWindow() on mount.
//
// It used to be built here, at module load, so that nothing could render — and
// therefore spawn a pty — before the restore had been decided. With more than
// one window that decision is no longer the same for all of them: one is handed
// a tab by a tear-off, one owns the saved session, the rest are plain new
// windows. Starting empty keeps the same guarantee for a different reason —
// there is nothing to render until the window knows what it is — and initWindow
// is the single place that knows.
const [state, setStateRaw] = createSignal<AppState>({
  tabs: [],
  activeTabId: "",
  tabHistory: [],
  sidebarView: loadSidebarView(),
  renamingTabId: null,
});

// Set once the snapshot written on the way out is final. Nothing may write after
// that, and the reason is a race that quietly ruined the restore it was supposed
// to protect:
//
// Tearing a window down kills its shells, and the renderer is still alive to see
// each one exit. A pane whose process exits closes itself, and closing the last
// pane of the last tab replaces it with a fresh empty terminal so the window is
// never left blank. That new tab mounts, spawns, reports its directory — and the
// *second* exit-time write (both `beforeunload` and `visibilitychange` fire on the
// way out) saved that instead. The next launch then restored one blank tab, having
// had the real session in storage moments earlier. Whether it happened at all came
// down to how fast the shells died, which is why it looked like restore
// "sometimes" worked.
let sessionFrozen = false;

function update(fn: (s: AppState) => AppState) {
  setStateRaw(fn(state()));
  // Every mutation funnels through here, so this is the one place the "what was
  // open" snapshot has to be kept current. It's handed over as a thunk and
  // debounced (stores/history.ts): a divider drag writes the store on every
  // mousemove, and snapshotting all tabs on each of those would be the only
  // version of this the user could feel.
  scheduleSessionSave();
}

// A cd or a detected session changes what should be saved without a store write.
onSnapshotInputChange(scheduleSessionSave);

function scheduleSessionSave() {
  // Nothing reads the snapshot when restore is off, so don't build one. This is the
  // whole feature's cost for anyone who doesn't want it: a boolean check per store
  // write, and no timer, no serialization, no IPC ever. Every window now reports its
  // own layout — there is no longer one nominated writer — so the only other reason
  // to stay quiet is having already written the last one (see sessionFrozen).
  if (sessionFrozen || !restoreLastSession()) return;

  // A window with no tabs is a transient state, not a session: it means a
  // tear-off just handed the last tab away and the window is on its way out.
  // Writing that would replace a perfectly good saved session with nothing.
  if (state().tabs.length === 0) return;

  saveSession(() => {
    const s = state();
    const index = s.tabs.findIndex((t) => t.id === s.activeTabId);
    return {
      tabs: s.tabs.map(snapshotTab),
      activeTabIndex: index === -1 ? 0 : index,
    };
  });
}

// Serializing every pane's screen is the one genuinely expensive part of a
// snapshot, so it happens on the window's way out and nowhere else — which is
// also the only moment it's worth anything, since a screen is only read back
// after a restart. The throttle is for `visibilitychange`, which fires on a
// minimize as well as on a quit: hiding the window twice in a second shouldn't
// re-serialize everything twice.
const SCREEN_CAPTURE_THROTTLE_MS = 2000;
let lastScreenCapture = 0;

function captureScreensNow() {
  if (sessionFrozen || !restoreLastSession()) return;
  const now = Date.now();
  if (now - lastScreenCapture < SCREEN_CAPTURE_THROTTLE_MS) return;
  lastScreenCapture = now;

  const s = state();
  // Active tab first. The screen store has a byte budget, and when it runs out
  // it drops from the end of this list — so what survives is what the user was
  // actually looking at, not whichever tab happens to sit leftmost.
  const tabs = [...s.tabs].sort(
    (a, b) => Number(b.id === s.activeTabId) - Number(a.id === s.activeTabId)
  );
  const paneIds = tabs.flatMap((tab) =>
    collectLeaves(tab.root)
      .filter((leaf) => leaf.pane.kind === "terminal")
      .map((leaf) => leaf.id)
  );
  saveScreens(captureScreens(paneIds));
}

// The working directory, any running session and the screen itself are read from
// the terminal registry at snapshot time, and none of them go through the store —
// a `cd`, a provider spotting a Claude session, or a build printing another line
// all change what should be saved without any state write to trigger a save. App
// calls this as the window goes away so the last snapshot reflects where the
// shells actually ended up and what was on them.
//
// The layout goes out *first*, and synchronously, before the screens are touched.
// Order matters because this runs while the process is being torn down and may not
// get to finish: a layout with no screens restores every tab, split and directory
// and just replays nothing, while screens with no layout restore nothing at all —
// they're addressed by a layout that isn't there. So the cheap, indispensable half
// is written before the expensive, optional one, and a kill in between costs the
// scrollback rather than the session.
export function captureSessionNow() {
  scheduleSessionSave();
  flushSession();
  captureScreensNow();
}

/**
 * The last snapshot this window will ever write, then the door shuts.
 *
 * Separate from captureSessionNow because freezing is the whole point and must not
 * happen on a checkpoint. `visibilitychange` fires on a *minimize* as well as on a
 * quit, and freezing there would silently stop saving the session for a window
 * that was only put out of the way. So the checkpoint path calls
 * captureSessionNow and this one is reserved for genuine teardown: the window
 * unloading, or detaching into the background.
 */
export function captureSessionOnExit() {
  if (sessionFrozen) return;
  scheduleSessionSave();
  flushSession();
  captureScreensNow();
  sessionFrozen = true;
}

function getTabIndex(tabId: string): number {
  return state().tabs.findIndex((t) => t.id === tabId);
}

function activeTabIndex(): number {
  return getTabIndex(state().activeTabId);
}

// Pane contents are flat records of primitives, so a shallow compare is exact.
function samePane(a: PaneType, b: PaneType): boolean {
  const ka = Object.keys(a) as (keyof PaneType)[];
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

// End whatever a pane is showing: its shell, or its kind's own content (a
// browser pane's page). The file viewers hold nothing past their component.
function destroyPaneContent(paneId: PaneId, pane: PaneType) {
  if (pane.kind === "terminal") destroyTerminal(paneId);
  else paneKind(pane.kind)?.destroy(paneId);
}

function killPanesInTree(root: SplitNode) {
  for (const leaf of collectLeaves(root)) {
    // Not in destroyPaneContent: new content in the same pane (setPaneContent)
    // keeps the pane, and a hidden one must stay hidden.
    forgetPane(leaf.id);
    destroyPaneContent(leaf.id, leaf.pane);
  }
}

// The tear-off counterpart of killPanesInTree: drop this window's terminals
// without killing the shells behind them — another window is about to adopt them.
function releasePanesInTree(root: SplitNode) {
  for (const leaf of collectLeaves(root)) {
    forgetPane(leaf.id);
    if (leaf.pane.kind === "terminal") {
      releaseTerminal(leaf.id);
    } else {
      paneKind(leaf.pane.kind)?.release(leaf.id);
    }
  }
}

// The PTYs actually running under a subtree, in the order the panes appear.
function livePtyIds(root: SplitNode): number[] {
  const ids: number[] = [];
  for (const leaf of collectLeaves(root)) {
    if (leaf.pane.kind !== "terminal") continue;
    const instance = getTerminalInstance(leaf.id);
    if (instance && !instance.disposed && instance.ptyId !== null) {
      ids.push(instance.ptyId);
    }
  }
  return ids;
}

// What a torn-off pane's tab should be called in the window that receives it.
function paneTitle(leaf: SplitNode): string {
  if (leaf.type !== "leaf") return "Terminal";
  if (leaf.pane.kind === "terminal") {
    return getTerminalInstance(leaf.id)?.title || "Terminal";
  }
  if (!("filePath" in leaf.pane)) return paneKind(leaf.pane.kind)?.title(leaf.id, leaf.pane) ?? "Pane";
  const fallback =
    leaf.pane.kind === "markdown" ? "Markdown" : leaf.pane.kind === "image" ? "Image" : "Text";
  return leaf.pane.filePath.split(/[\\/]/).pop() || fallback;
}

// Recursive tree operations (return new objects for immutability)
function splitPaneInTree(
  root: SplitNode,
  paneId: PaneId,
  direction: "h" | "v",
  newLeaf: SplitNode
): SplitNode {
  if (root.type === "leaf") {
    if (root.id === paneId) {
      return {
        type: "split",
        id: nanoid(8),
        direction,
        first: root,
        second: newLeaf,
        ratio: 0.5,
      };
    }
    return root;
  }
  return {
    ...root,
    first: splitPaneInTree(root.first, paneId, direction, newLeaf),
    second: splitPaneInTree(root.second, paneId, direction, newLeaf),
  };
}

function closePaneInTree(root: SplitNode, paneId: PaneId): SplitNode | null {
  if (root.type === "leaf") {
    return root.id === paneId ? null : root;
  }
  if (root.first.type === "leaf" && root.first.id === paneId) return root.second;
  if (root.second.type === "leaf" && root.second.id === paneId) return root.first;

  const newFirst = closePaneInTree(root.first, paneId);
  if (newFirst !== root.first) {
    return newFirst === null ? root.second : { ...root, first: newFirst };
  }
  const newSecond = closePaneInTree(root.second, paneId);
  if (newSecond !== root.second) {
    return newSecond === null ? root.first : { ...root, second: newSecond };
  }
  return root;
}

function resizeSplitInTree(
  root: SplitNode,
  splitId: string,
  ratio: number
): SplitNode {
  if (root.type === "leaf") return root;
  if (root.id === splitId) {
    return { ...root, ratio: Math.max(0.1, Math.min(0.9, ratio)) };
  }
  return {
    ...root,
    first: resizeSplitInTree(root.first, splitId, ratio),
    second: resizeSplitInTree(root.second, splitId, ratio),
  };
}

// Batch variant: apply a new ratio to every split named in `ratios` in a single
// pass, so a snapped-divider drag moves all aligned splits atomically.
function resizeSplitsInTree(
  root: SplitNode,
  ratios: Map<string, number>
): SplitNode {
  if (root.type === "leaf") return root;
  const target = ratios.get(root.id);
  const ratio =
    target === undefined ? root.ratio : Math.max(0.1, Math.min(0.9, target));
  return {
    ...root,
    ratio,
    first: resizeSplitsInTree(root.first, ratios),
    second: resizeSplitsInTree(root.second, ratios),
  };
}

// --- Undo for moves between tabs ----------------------------------------------
// Moving a pane to another tab, merging tabs or splitting one apart reshapes the
// strip, and the drag versions are easy to do by accident (a release a few pixels
// off lands on a chip, and a source tab left empty is gone). Each of those offers
// an Undo for a few seconds (stores/undo-toast.ts).
//
// What it keeps is the tabs the move touched, as they were, and the ids of the
// tabs the move left their panes in. Undoing swaps the second set back for the
// first. Leaf ids never change in any of these moves, so the trees put back hold
// the very same panes and every terminal rides through as it did on the way in.
// The other tabs are left as they are now: undo is about this move, not a
// snapshot of the whole window.
//
// It refuses once the panes it would rearrange are no longer exactly the ones
// in those tabs: one was closed (putting the tree back would resurrect a dead
// leaf), or one was added or moved in since (putting it back would drop it).
function offerLayoutUndo(
  message: string,
  before: AppState,
  touched: TabId[],
  resultIds: TabId[]
) {
  const saved = touched
    .map((id) => {
      const index = before.tabs.findIndex((t) => t.id === id);
      return { tab: before.tabs[index], index };
    })
    .filter((e) => e.tab)
    .sort((a, b) => a.index - b.index);
  const leafIds = new Set(saved.flatMap(({ tab }) => collectLeaves(tab.root).map((l) => l.id)));

  const canUndo = () => {
    const s = state();
    const leaves: PaneId[] = [];
    for (const id of resultIds) {
      const tab = s.tabs.find((t) => t.id === id);
      if (!tab) return false;
      for (const leaf of collectLeaves(tab.root)) leaves.push(leaf.id);
    }
    return leaves.length === leafIds.size && leaves.every((id) => leafIds.has(id));
  };

  const undo = () => {
    if (!canUndo()) return;
    const s = state();
    // The leaves as they are now, not as they were: a pane's content may have
    // moved on (a viewer opened another file), and that is not part of the move.
    const current = new Map<PaneId, PaneType>();
    for (const id of resultIds) {
      const tab = s.tabs.find((t) => t.id === id)!;
      for (const leaf of collectLeaves(tab.root)) current.set(leaf.id, leaf.pane);
    }
    const refresh = (node: SplitNode): SplitNode =>
      node.type === "leaf"
        ? { ...node, pane: current.get(node.id) ?? node.pane }
        : { ...node, first: refresh(node.first), second: refresh(node.second) };

    const drop = new Set(resultIds);
    const tabs = s.tabs.filter((t) => !drop.has(t.id));
    // Back into the slots they had, lowest first, so each index still means
    // what it meant when it was taken.
    for (const { tab, index } of saved) {
      tabs.splice(Math.min(index, tabs.length), 0, { ...tab, root: refresh(tab.root) });
    }
    const alive = new Set(tabs.map((t) => t.id));
    const activeTabId = alive.has(before.activeTabId) ? before.activeTabId : s.activeTabId;
    update(() => ({
      ...s,
      tabs,
      activeTabId,
      tabHistory: pushMru(s.tabHistory, s.activeTabId).filter(
        (id) => id !== activeTabId && alive.has(id)
      ),
    }));
  };

  offerUndo({ message, canUndo, undo });
}

// One pending title per pane: a program that retitles itself on every spinner
// frame must not cancel the title another tab is about to take.
const titleDebounce = new Map<PaneId, number>();

export function useTabStore() {
  return {
    get state() {
      return state();
    },

    get activeTab(): Tab | undefined {
      return state().tabs.find((t) => t.id === state().activeTabId);
    },

    // What a tab's focused pane is called, for the hint that says where a pane
    // dropped on the tab's chip would land.
    activePaneTitle(tabId: TabId): string {
      const tab = state().tabs.find((t) => t.id === tabId);
      const leaf = tab && findLeafNode(tab.root, tab.activePaneId);
      return leaf ? paneTitle(leaf) : "";
    },

    // A tab holding `pane`, or a terminal when none is given.
    createTab(pane?: PaneType) {
      let tab: Tab;
      if (pane) {
        const leaf = createLeaf(pane);
        tab = {
          id: nanoid(8),
          title: paneTitle(leaf),
          manualTitle: false,
          root: leaf,
          activePaneId: leaf.id,
          paneHistory: [],
        };
      } else {
        // Same inheritance as a split: a new tab opens where the pane you were
        // in is. The active pane may be a markdown/text view with no shell, in
        // which case there's nothing to inherit and the startup path applies.
        const current = state().tabs.find((t) => t.id === state().activeTabId);
        tab = createTerminalTab(current ? getTerminalCwd(current.activePaneId) : "");
      }
      update((s) => ({
        ...s,
        tabs: [...s.tabs, tab],
        activeTabId: tab.id,
        tabHistory: pushMru(s.tabHistory, s.activeTabId),
      }));
      return tab;
    },

    // Fill a freshly opened window, in the one place that knows what kind of
    // window it is. Three cases, in the order they win:
    //
    //   - a tear-off handed it a tab, so it rebuilds that and nothing else;
    //   - it owns the saved session (the first window of the launch), so it
    //     restores it — and, from here on, is the only one that writes it back;
    //   - anything else — a ⌘N window, a launch with nothing saved — opens one
    //     plain terminal. A second window restoring the same session would
    //     duplicate every tab and every shell in it.
    //
    // Idempotent: a renderer reload that finds tabs already there leaves them.
    /**
     * Fill this window, once, with whatever it is for.
     *
     * Three kinds of window, in precedence order:
     *
     *   - `handover` — tabs whose PTYs are still running: one torn off another
     *     window, or all of them for a background session being reattached. It wins
     *     over anything saved, because restoring on top of live processes would
     *     spawn a second set beside them.
     *   - `restore` — one window's saved layout, handed over by the host. No
     *     processes behind it; hydrated into fresh shells.
     *   - neither — a plain new terminal.
     */
    initWindow(
      handover: TransferTab[] | TransferTab | null,
      restore: { tabs?: unknown[]; activeTabIndex?: number } | null = null
    ) {
      if (state().tabs.length > 0) return;

      const transfers = Array.isArray(handover)
        ? handover
        : handover
          ? [handover]
          : [];
      if (transfers.length) {
        const tabs = transfers.map(rebuildTab);
        // A reattached window comes back on the tab it was left on. That isn't
        // recorded separately: parkSession serializes the active tab first for
        // exactly this reason, so it is always the one to land on.
        update((s) => ({ ...s, tabs, activeTabId: tabs[0].id }));
        return tabs[0];
      }

      const restored = restoredTabs(restore);
      if (restored) {
        update((s) => ({ ...s, ...restored }));
        return restored.tabs[0];
      }

      const tab = createTerminalTab();
      update((s) => ({ ...s, tabs: [tab], activeTabId: tab.id }));
      return tab;
    },

    /**
     * Fill this window from a session left in localStorage by the version that kept
     * it there. Only the one window the host nominates may call this (see
     * `migrateLegacy` in WindowBoot); the blob is consumed as it's read.
     */
    initWindowFromLegacy() {
      if (state().tabs.length > 0) return;
      const restored = restoredTabs(takeLegacySession());
      if (restored) {
        update((s) => ({ ...s, ...restored }));
        return restored.tabs[0];
      }
      const tab = createTerminalTab();
      update((s) => ({ ...s, tabs: [tab], activeTabId: tab.id }));
      return tab;
    },

    // Hand this whole window over to the host to hold while it's closed — the
    // detach half of closing a window (see electron/main.cjs). The host is
    // holding the close open until this resolves.
    //
    // Same release-then-serialize ordering as takeTab, and for the same reason:
    // from the detach on, the host buffers each shell's output instead of sending
    // it here, so everything printed up to that instant is in the serialized
    // screen and everything after is in the buffer. Nothing is lost, nothing
    // arrives twice — a build that keeps running while the window is closed picks
    // up mid-line when it's reattached.
    //
    // The active tab goes first so the window comes back on the tab it was left
    // on (see initWindow).
    async detachWindow(): Promise<TransferTab[]> {
      const s = state();
      if (!s.tabs.length) return [];

      const ordered = [...s.tabs].sort(
        (a, b) => Number(b.id === s.activeTabId) - Number(a.id === s.activeTabId)
      );

      await detachPtys(ordered.flatMap((tab) => livePtyIds(tab.root)));

      const transfers: TransferTab[] = [];
      for (const tab of ordered) {
        // Sequential: each flush waits on its own terminal's write queue, and the
        // host is timing us.
        //
        // One tab that won't serialize doesn't get to take the others with it: a
        // throw here used to fall through to an empty park, so every tab in the
        // window lost its session. The failed tab's shells are simply left out of
        // the payload, and the host reaps what the payload doesn't carry.
        try {
          const transfer = await serializeTab(tab);
          if (transfer) transfers.push(transfer);
        } catch (err) {
          console.warn("[window] a tab could not be detached:", err);
        }
      }

      // Drop this window's terminals without killing the shells. Done after every
      // screen is captured, so a serialize can't run against a disposed terminal.
      for (const tab of ordered) releasePanesInTree(tab.root);

      return transfers;
    },

    // A tab another window tore off and dropped onto this one. It arrives active,
    // and the tab that *was* active goes on the focus history — so the
    // previous-tab shortcut takes you back where you were, exactly as it would
    // after opening a tab here.
    adoptTab(transfer: TransferTab) {
      const tab = rebuildTab(transfer);
      update((s) => ({
        ...s,
        tabs: [...s.tabs, tab],
        activeTabId: tab.id,
        // `|| null`: a window emptied by a tear-off has no active tab, and "" is
        // not an id anyone can come back to.
        tabHistory: pushMru(s.tabHistory, s.activeTabId || null),
      }));
      return tab;
    },

    // Hand a whole tab to another window.
    //
    // The PTYs are released *before* the snapshot is taken, and that order is
    // the point: from the release on, the host buffers their output instead of
    // sending it here, so everything printed up to that instant is in the
    // snapshot and everything after is in the buffer — nothing is lost, nothing
    // arrives twice. Then the terminals are dropped without killing the shells.
    //
    // Refuses on the window's only tab — that move would just rebuild this
    // window somewhere else and leave an empty one behind — unless `allowLast`
    // says the tab is going into a window that already exists. Merging a window
    // back into another one is the whole point of being able to do it: without
    // that exception a torn-off window, which holds exactly one tab, could never
    // be dragged home again.
    //
    // When the last tab does leave, this window is left with no tabs at all
    // rather than a replacement terminal: the caller closes the window, and
    // spawning a shell (running the user's rc files) to kill it a tick later is
    // exactly what that would be.
    async takeTab(
      tabId: TabId,
      opts: { allowLast?: boolean } = {}
    ): Promise<TransferTab | null> {
      const s = state();
      if (s.tabs.length <= 1 && !opts.allowLast) return null;
      const tab = s.tabs.find((t) => t.id === tabId);
      if (!tab) return null;

      await releasePty(livePtyIds(tab.root));
      const transfer = await serializeTab(tab);
      if (!transfer) return null;

      releasePanesInTree(tab.root);

      const current = state();
      const idx = current.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return transfer; // closed under us mid-handover
      const remaining = current.tabs.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        update(() => ({
          ...current,
          tabs: [],
          activeTabId: "",
          tabHistory: [],
        }));
        return transfer;
      }
      // The tab is gone from this window, so it comes out of the focus history
      // too — leaving it there would hand focus to a tab that now lives
      // somewhere else. Same fallback order as closeTab: most recent survivor
      // first, position only when nothing survives.
      //
      // It deliberately does NOT go on the reopen-closed stack: it wasn't
      // closed, it moved, and it is still open in another window. Offering to
      // "reopen" it would build a second copy with new shells.
      const alive = new Set(remaining.map((t) => t.id));
      const history = current.tabHistory.filter((id) => alive.has(id));
      const [recent, ...rest] = history;
      const wasActive = current.activeTabId === tabId;
      update(() => ({
        ...current,
        tabs: remaining,
        activeTabId: wasActive
          ? recent ?? remaining[Math.min(idx, remaining.length - 1)].id
          : current.activeTabId,
        tabHistory: wasActive && recent ? rest : history,
      }));
      return transfer;
    },

    // Hand a single pane to another window, where it lands as a one-pane tab.
    // Same release-then-serialize ordering as takeTab, and the same `allowLast`
    // exception: the window's last pane may leave when it is going into another
    // window, which then leaves this one empty for the caller to close.
    async takePane(
      paneId: PaneId,
      opts: { allowLast?: boolean } = {}
    ): Promise<TransferTab | null> {
      const s = state();
      const tab = s.tabs.find((t) => findLeafNode(t.root, paneId));
      if (!tab) return null;
      const leaf = findLeafNode(tab.root, paneId);
      if (!leaf) return null;
      if (s.tabs.length <= 1 && tab.root.type === "leaf" && !opts.allowLast) {
        return null;
      }

      await releasePty(livePtyIds(leaf));
      const transfer = await serializeLeaf(leaf, paneTitle(leaf));
      if (!transfer) return null;

      releasePanesInTree(leaf);

      const current = state();
      const idx = current.tabs.findIndex((t) => t.id === tab.id);
      if (idx === -1) return transfer; // closed under us mid-handover

      const pruned = closePane(current.tabs[idx].root, paneId);
      if (pruned === null) {
        // That was the tab's only pane — the tab goes with it, and out of the
        // focus history along with it. If it was also the window's only tab
        // (allowLast), the window is left empty for its caller to close.
        const remaining = current.tabs.filter((_, i) => i !== idx);
        const fallback = remaining.length
          ? remaining[Math.min(idx, remaining.length - 1)]
          : null;
        const alive = new Set(remaining.map((t) => t.id));
        update(() => ({
          ...current,
          tabs: remaining,
          activeTabId:
            current.activeTabId === tab.id
              ? (fallback?.id ?? "")
              : current.activeTabId,
          tabHistory: current.tabHistory.filter((id) => alive.has(id)),
        }));
        return transfer;
      }

      // reseatFocus prunes the pane out of this tab's focus history and, if it
      // held focus, hands it to the most recent pane still here — the same path
      // closing a pane takes, because from this window's side that is what
      // happened.
      update(() => ({
        ...current,
        tabs: current.tabs.map((t, i) =>
          i === idx ? reseatFocus(t, pruned, paneId) : t
        ),
      }));
      return transfer;
    },

    // Put new content in an open pane, keeping its place in the split and its
    // id. Content of the same kind (a browser pane's next address) updates in
    // place; a different kind ends what the pane held first, as closing it would.
    setPaneContent(paneId: PaneId, pane: PaneType) {
      const s = state();
      const tab = s.tabs.find((t) => findLeafNode(t.root, paneId));
      const leaf = tab && findLeafNode(tab.root, paneId);
      if (!tab || !leaf) return;
      if (samePane(leaf.pane, pane)) return;
      if (leaf.pane.kind !== pane.kind) {
        recordClosedPane(snapshotNode(leaf), tab.id, paneEntryTitle(leaf));
        destroyPaneContent(paneId, leaf.pane);
      }
      const swap = (node: SplitNode): SplitNode =>
        node.type === "leaf"
          ? node.id === paneId
            ? { ...node, pane }
            : node
          : { ...node, first: swap(node.first), second: swap(node.second) };
      update(() => ({
        ...s,
        tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, root: swap(t.root) } : t)),
      }));
    },

    // `closeWindowIfLast` is for the user's own close gestures: the X on a tab or
    // a pane, the middle click, the close shortcuts. When the tab is the window's
    // only one and holds a single pane, the window closes with it rather than
    // getting a fresh terminal in its place. A pane whose process exited doesn't
    // pass it: every shell dies on the way out of a Quit, and those exits must not
    // close windows the session is about to save.
    closeTab(tabId: string, opts: { closeWindowIfLast?: boolean } = {}) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return;

      // Snapshot before the terminals die: the live working directory, the OSC
      // title and any recognized session all live on the registry instances that
      // killPanesInTree is about to dispose.
      recordClosedTab(snapshotTab(s.tabs[idx]), idx);

      killPanesInTree(s.tabs[idx].root);

      const newTabs = s.tabs.filter((t) => t.id !== tabId);
      if (
        newTabs.length === 0 &&
        opts.closeWindowIfLast &&
        s.tabs[idx].root.type === "leaf"
      ) {
        // Left empty, as takeTab leaves a window whose last tab moved away. The
        // shells are already dead, so a window that parks on close has nothing to
        // park, and nothing brings it back on the next launch.
        update(() => ({
          ...s,
          tabs: [],
          activeTabId: "",
          tabHistory: [],
        }));
        forgetWindowLayout();
        void closeWindow();
      } else if (newTabs.length === 0) {
        const tab = createTerminalTab();
        update(() => ({
          ...s,
          tabs: [tab],
          activeTabId: tab.id,
          tabHistory: [],
        }));
      } else {
        // Drop the closed tab from the history, then — if it was the active one
        // — fall back onto the most recent tab still open. Only when nothing
        // survives there does position decide, as it always used to.
        const alive = new Set(newTabs.map((t) => t.id));
        const history = s.tabHistory.filter((id) => alive.has(id));
        const [recent, ...rest] = history;
        const closingActive = s.activeTabId === tabId;
        update(() => ({
          ...s,
          tabs: newTabs,
          activeTabId: closingActive
            ? recent ?? newTabs[Math.min(idx, newTabs.length - 1)].id
            : s.activeTabId,
          tabHistory: closingActive && recent ? rest : history,
        }));
      }
    },

    // Reopen whatever was closed last — a tab or a single pane, whichever came
    // off more recently. Repeated calls walk back through the close order (the
    // browser's reopen-closed-tab, over one stack instead of two).
    //
    // Nothing here revives a process: the panes come back with the directory,
    // layout and titles they had, and their shells are new. A pane that was
    // running a recognized session comes back with the resume command queued —
    // typed, or run, per the Settings choice. The screen doesn't come back (see
    // adoptSnapshotPanes) — only a boot restore keeps screens.
    reopenLastClosed() {
      const entry = popClosed();
      if (!entry) return;
      const adopt = adoptSnapshotPanes(false);

      if (entry.kind === "tab") {
        const tab = hydrateTab(entry.snapshot, adopt);
        update((s) => {
          const tabs = [...s.tabs];
          // Back where it was, unless the strip has since shrunk past that slot.
          tabs.splice(Math.min(entry.index, tabs.length), 0, tab);
          return {
            ...s,
            tabs,
            activeTabId: tab.id,
            tabHistory: pushMru(s.tabHistory, s.activeTabId),
          };
        });
        return tab.id;
      }

      const leaf = hydrateNode(entry.snapshot, adopt);
      const s = state();
      const targetIdx = s.tabs.findIndex((t) => t.id === entry.tabId);

      // The tab it came from is gone (closed after the pane was). Rather than
      // drop the entry, the pane comes back as a tab of its own — the pane's
      // content is what the user asked for, and its old container isn't there
      // to hold it.
      if (targetIdx === -1) {
        const leaves = collectLeaves(leaf);
        const tab: Tab = {
          id: nanoid(8),
          title: entry.title,
          manualTitle: false,
          root: leaf,
          activePaneId: leaves[0]?.id ?? leaf.id,
          paneHistory: [],
        };
        update((prev) => ({
          ...prev,
          tabs: [...prev.tabs, tab],
          activeTabId: tab.id,
          tabHistory: pushMru(prev.tabHistory, prev.activeTabId),
        }));
        return tab.id;
      }

      const target = s.tabs[targetIdx];
      const newRoot = insertBeside(target.root, target.activePaneId, leaf, "right");
      const focusId = collectLeaves(leaf)[0]?.id ?? target.activePaneId;
      update((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t, i) =>
          i === targetIdx ? focusPaneInTab({ ...t, root: newRoot }, focusId) : t
        ),
        activeTabId: target.id,
        tabHistory:
          prev.activeTabId === target.id
            ? prev.tabHistory
            : pushMru(prev.tabHistory, prev.activeTabId).filter(
                (id) => id !== target.id
              ),
      }));
      return target.id;
    },

    setActiveTab(tabId: string) {
      update((s) =>
        s.activeTabId === tabId
          ? s
          : {
              ...s,
              activeTabId: tabId,
              tabHistory: pushMru(s.tabHistory, s.activeTabId).filter(
                (id) => id !== tabId
              ),
            }
      );
    },

    splitActivePane(direction: "h" | "v", newPane: PaneType) {
      const s = state();
      const tab = s.tabs.find((t) => t.id === s.activeTabId);
      if (!tab) return;
      return this.splitPane(tab.activePaneId, direction, newPane);
    },

    // Split a given pane, in whichever tab holds it — Ask Claude opens beside
    // the pane it was asked about, which a plugin may name while another tab
    // is showing. That tab is brought forward, since the new pane is where
    // typing should land.
    splitPane(paneId: PaneId, direction: "h" | "v", newPane: PaneType) {
      const s = state();
      const idx = s.tabs.findIndex((t) => findLeafNode(t.root, paneId));
      if (idx === -1) return;

      const tab = s.tabs[idx];
      // Pre-build the new leaf so we know its id and can make it the active
      // pane — the freshly split terminal is where typing should land.
      // A new terminal inherits the directory of the pane being split, so a
      // split lands where you're working instead of back at the startup path.
      // Only when the source has no cwd to give (it's a markdown or text pane)
      // does the new terminal fall back to the configured startup path.
      const newLeaf = createLeaf(
        newPane.kind === "terminal" && !newPane.cwd
          ? { ...newPane, cwd: getTerminalCwd(paneId) }
          : newPane
      );
      const newRoot = splitPaneInTree(tab.root, paneId, direction, newLeaf);

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? focusPaneInTab({ ...t, root: newRoot }, newLeaf.id) : t
        ),
        ...(tab.id === s.activeTabId
          ? {}
          : {
              activeTabId: tab.id,
              tabHistory: pushMru(s.tabHistory, s.activeTabId).filter(
                (id) => id !== tab.id
              ),
            }),
      }));
      return newLeaf.id;
    },

    closePane(paneId: PaneId, opts: { closeWindowIfLast?: boolean } = {}) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const tab = s.tabs[idx];
      const leaf = findLeafNode(tab.root, paneId);
      const newRoot = closePaneInTree(tab.root, paneId);

      // Closing the last pane in a tab *is* closing the tab, and closeTab
      // records the whole thing. Recording the pane here too would put two
      // entries on the stack for one keystroke, so the tree is pruned before
      // anything is captured or destroyed.
      if (newRoot === null) {
        this.closeTab(tab.id, opts);
        return;
      }

      // Capture before destroying, for the same reason as closeTab.
      if (leaf) {
        recordClosedPane(snapshotNode(leaf), tab.id, paneEntryTitle(leaf));
        forgetPane(paneId);
        destroyPaneContent(paneId, leaf.pane);
      }

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? reseatFocus(t, newRoot, paneId) : t
        ),
      }));
    },

    setActivePaneId(paneId: PaneId) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) => (i === idx ? focusPaneInTab(t, paneId) : t)),
      }));
    },

    /**
     * Focus a pane wherever it is in this window, switching tabs to reach it.
     *
     * `setActivePaneId` above only looks in the active tab, which is right for
     * everything that acts on what's on screen. This one is for arriving at a
     * pane you can't see — a pane that started waiting in a tab you're not
     * looking at (see the attention store). Returns whether it found it, so a
     * caller walking a list can skip panes that have since gone.
     *
     * Only this window's tabs: a pane in another window would need that window
     * to be told, which is a different problem than a keystroke in this one.
     */
    focusPaneAnywhere(paneId: PaneId): boolean {
      const s = state();
      const idx = s.tabs.findIndex((t) =>
        collectLeaves(t.root).some((leaf) => leaf.id === paneId)
      );
      if (idx === -1) return false;

      const tab = s.tabs[idx];
      update(() => ({
        ...s,
        activeTabId: tab.id,
        tabHistory:
          s.activeTabId === tab.id
            ? s.tabHistory
            : pushMru(s.tabHistory, s.activeTabId).filter(
                (id) => id !== tab.id
              ),
        tabs: s.tabs.map((t, i) => (i === idx ? focusPaneInTab(t, paneId) : t)),
      }));
      return true;
    },

    // Cycle the active pane within the current tab, in left-to-right /
    // Move focus to the pane visually adjacent to the active one in `dir`
    // (left/right/up/down). No-op when there's no neighbour that way, so
    // pressing into an outer edge simply keeps the current pane focused.
    focusDirectionalPane(dir: FocusDirection) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const tab = s.tabs[idx];
      const nextId = findPaneInDirection(tab.root, tab.activePaneId, dir);
      if (!nextId || nextId === tab.activePaneId) return;

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) => (i === idx ? focusPaneInTab(t, nextId) : t)),
      }));
    },

    // Move focus to the next (step 1) or previous (step -1) pane of the active
    // tab in reading order, wrapping around — the wheel's counterpart to
    // focusDirectionalPane, where every notch has somewhere to go.
    focusSteppedPane(step: 1 | -1) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const tab = s.tabs[idx];
      const nextId = stepPane(tab.root, tab.activePaneId, step);
      if (!nextId || nextId === tab.activePaneId) return;

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) => (i === idx ? focusPaneInTab(t, nextId) : t)),
      }));
    },

    resizeSplit(splitId: string, ratio: number) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const newRoot = resizeSplitInTree(s.tabs[idx].root, splitId, ratio);

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? { ...t, root: newRoot } : t
        ),
      }));
    },

    // Resize several splits at once — the snapped-divider drag path, where one
    // continuous line maps to multiple aligned splits that must move together.
    resizeSplits(entries: Array<{ splitId: string; ratio: number }>) {
      if (entries.length === 0) return;
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const ratios = new Map(entries.map((e) => [e.splitId, e.ratio]));
      const newRoot = resizeSplitsInTree(s.tabs[idx].root, ratios);

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? { ...t, root: newRoot } : t
        ),
      }));
    },

    // Double-click on a divider: give every pane along it an equal share.
    equalizeSplits(splitIds: string[]) {
      if (splitIds.length === 0) return;
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const newRoot = equalizeSplits(s.tabs[idx].root, splitIds);
      if (newRoot === s.tabs[idx].root) return;

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? { ...t, root: newRoot } : t
        ),
      }));
    },

    // Drop a dragged pane on a pane of the active tab (or on the active tab's
    // outer edge). The source is normally in the same tab, but not always:
    // holding a dragged pane over another tab's chip opens that tab mid-drag
    // (Pane.tsx), so the drop can land here from a tab that is now hidden.
    movePane(
      sourceId: PaneId,
      targetId: PaneId,
      edge: DropEdge,
      atRoot = false
    ) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;
      if (!findLeafNode(s.tabs[idx].root, sourceId)) {
        this.movePaneAcrossTabs(sourceId, targetId, edge, atRoot);
        return;
      }

      const root = s.tabs[idx].root;
      const newRoot =
        atRoot && edge !== "center"
          ? moveLeafToRootEdge(root, sourceId, edge)
          : moveLeaf(root, sourceId, targetId, edge);
      if (newRoot === root) return;

      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? focusPaneInTab({ ...t, root: newRoot }, sourceId) : t
        ),
      }));
    },

    // movePane for a source that lives in another tab. The same three outcomes
    // as within a tab, with the pane leaving its old tab the way movePaneToTab
    // takes it (focus reseated there, the tab dropped if it is left empty):
    //   - an edge splits the target pane, with the source on that side;
    //   - the outer strip makes it a full column or row of the whole layout;
    //   - the centre swaps the two, so the target pane takes the source's place
    //     back in the other tab — what the centre zone promises everywhere.
    movePaneAcrossTabs(
      sourceId: PaneId,
      targetId: PaneId,
      edge: DropEdge,
      atRoot = false
    ) {
      const s = state();
      const tgtIdx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      const srcIdx = s.tabs.findIndex((t) => findLeafNode(t.root, sourceId));
      if (tgtIdx === -1 || srcIdx === -1 || srcIdx === tgtIdx) return;
      const srcTab = s.tabs[srcIdx];
      const tgtTab = s.tabs[tgtIdx];
      const source = findLeafNode(srcTab.root, sourceId);
      const target = findLeafNode(tgtTab.root, targetId);
      if (!source || !target) return;

      let newTabs: Tab[];
      if (edge === "center") {
        const swap = (node: SplitNode, from: PaneId, to: SplitNode): SplitNode =>
          node.type === "leaf"
            ? node.id === from
              ? to
              : node
            : { ...node, first: swap(node.first, from, to), second: swap(node.second, from, to) };
        newTabs = s.tabs.map((t, i) => {
          if (i === tgtIdx) {
            return focusPaneInTab({ ...t, root: swap(t.root, targetId, source) }, sourceId);
          }
          if (i !== srcIdx) return t;
          // The target pane stands where the source stood, focus included.
          const root = swap(t.root, sourceId, target);
          return {
            ...t,
            root,
            activePaneId: t.activePaneId === sourceId ? targetId : t.activePaneId,
            paneHistory: t.paneHistory.map((id) => (id === sourceId ? targetId : id)),
          };
        });
      } else {
        const prunedSrc = closePane(srcTab.root, sourceId);
        const newTgtRoot: SplitNode = atRoot
          ? {
              type: "split",
              id: nanoid(8),
              direction: edge === "left" || edge === "right" ? "h" : "v",
              first: edge === "left" || edge === "top" ? source : tgtTab.root,
              second: edge === "left" || edge === "top" ? tgtTab.root : source,
              ratio: 0.5,
            }
          : insertBeside(tgtTab.root, targetId, source, edge);
        newTabs = s.tabs.map((t, i) => {
          if (i === tgtIdx) return focusPaneInTab({ ...t, root: newTgtRoot }, sourceId);
          if (i === srcIdx && prunedSrc !== null) return reseatFocus(t, prunedSrc, sourceId);
          return t;
        });
        if (prunedSrc === null) newTabs = newTabs.filter((_, i) => i !== srcIdx);
      }

      const alive = new Set(newTabs.map((t) => t.id));
      update(() => ({
        ...s,
        tabs: newTabs,
        tabHistory: s.tabHistory.filter((id) => alive.has(id)),
      }));
      offerLayoutUndo(
        `Pane moved to ${tgtTab.title}`,
        s,
        [srcTab.id, tgtTab.id],
        [srcTab.id, tgtTab.id].filter((id) => alive.has(id))
      );
    },

    // Detach a pane from its tab and graft it into another one. The pane's leaf
    // keeps its id, so its live terminal (kept alive in the registry across the
    // remount — TerminalPane only detaches, never destroys, on unmount) rides
    // along intact. It lands split beside the target tab's active pane, becomes
    // that tab's active pane, and the target tab is brought to the front. If the
    // moved pane was the last one in its source tab, that now-empty tab is
    // dropped. No-op when source and target are the same tab.
    movePaneToTab(sourcePaneId: PaneId, targetTabId: TabId) {
      const s = state();
      const srcIdx = s.tabs.findIndex((t) => findLeafNode(t.root, sourcePaneId));
      const tgtIdx = s.tabs.findIndex((t) => t.id === targetTabId);
      if (srcIdx === -1 || tgtIdx === -1 || srcIdx === tgtIdx) return;

      const srcTab = s.tabs[srcIdx];
      const tgtTab = s.tabs[tgtIdx];
      const leaf = findLeafNode(srcTab.root, sourcePaneId);
      if (!leaf) return;

      const prunedSrc = closePane(srcTab.root, sourcePaneId);
      const newTgtRoot = insertBeside(
        tgtTab.root,
        tgtTab.activePaneId,
        leaf,
        "right"
      );

      let newTabs = s.tabs.map((t, i) => {
        if (i === tgtIdx) {
          return focusPaneInTab({ ...t, root: newTgtRoot }, sourcePaneId);
        }
        // The pane left this tab, so as far as the source tab is concerned it
        // was closed — same reseat, so the tab you detached *from* keeps focus
        // where you last were rather than snapping to its first pane.
        if (i === srcIdx && prunedSrc !== null) {
          return reseatFocus(t, prunedSrc, sourcePaneId);
        }
        return t;
      });
      // The source tab emptied out — its only pane just left. Drop it.
      if (prunedSrc === null) {
        newTabs = newTabs.filter((_, i) => i !== srcIdx);
      }

      const alive = new Set(newTabs.map((t) => t.id));
      update(() => ({
        ...s,
        tabs: newTabs,
        activeTabId: targetTabId,
        tabHistory: pushMru(s.tabHistory, s.activeTabId).filter(
          (id) => id !== targetTabId && alive.has(id)
        ),
      }));
      offerLayoutUndo(
        `Pane moved to ${tgtTab.title}`,
        s,
        [srcTab.id, tgtTab.id],
        [srcTab.id, tgtTab.id].filter((id) => alive.has(id))
      );
    },

    // Pull a pane out of its split and give it a tab of its own — the gesture is
    // dropping it on the tab bar itself rather than on one of the chips in it.
    // Same mechanics as movePaneToTab: the leaf keeps its id, so the live
    // terminal rides along through the remount instead of being rebuilt.
    //
    // No-op for a pane that is already a whole tab: there is nothing to detach
    // it from, and the "move" would be the tab it is already in.
    movePaneToNewTab(sourcePaneId: PaneId) {
      const s = state();
      const srcIdx = s.tabs.findIndex((t) => findLeafNode(t.root, sourcePaneId));
      if (srcIdx === -1) return;

      const srcTab = s.tabs[srcIdx];
      const leaf = findLeafNode(srcTab.root, sourcePaneId);
      if (!leaf) return;

      const prunedSrc = closePane(srcTab.root, sourcePaneId);
      if (prunedSrc === null) return; // the pane *is* the tab

      const tab: Tab = {
        id: nanoid(8),
        title: paneTitle(leaf),
        manualTitle: false,
        root: leaf,
        activePaneId: sourcePaneId,
        paneHistory: [],
      };

      update(() => ({
        ...s,
        tabs: [
          ...s.tabs.map((t, i) =>
            i === srcIdx ? reseatFocus(t, prunedSrc, sourcePaneId) : t
          ),
          tab,
        ],
        activeTabId: tab.id,
        tabHistory: pushMru(s.tabHistory, s.activeTabId || null),
      }));
      offerLayoutUndo("Pane moved to a new tab", s, [srcTab.id], [srcTab.id, tab.id]);
    },

    // Fold a whole tab into another one, layout and all. The source's tree goes
    // in as one block beside the target's, under a new side-by-side split at the
    // root, so whatever arrangement it had inside survives untouched — the
    // three-drags-and-rebuild-it-by-hand this replaces lost exactly that. Leaf
    // ids are kept, so every terminal rides along through the remount as it
    // does in movePaneToTab, and the source tab is gone afterwards.
    //
    // Focus lands on the pane that was focused in the source: that is what the
    // user just moved, as with a single pane. The target keeps its name, unless
    // only the source was renamed by hand — then the name someone chose wins
    // over one a shell set.
    mergeTab(sourceTabId: TabId, targetTabId: TabId) {
      const s = state();
      const srcIdx = s.tabs.findIndex((t) => t.id === sourceTabId);
      const tgtIdx = s.tabs.findIndex((t) => t.id === targetTabId);
      if (srcIdx === -1 || tgtIdx === -1 || srcIdx === tgtIdx) return;

      const src = s.tabs[srcIdx];
      const tgt = s.tabs[tgtIdx];
      const root: SplitNode = {
        type: "split",
        id: nanoid(8),
        direction: "h",
        first: tgt.root,
        second: src.root,
        ratio: 0.5,
      };
      const takeSourceTitle = src.manualTitle && !tgt.manualTitle;
      const merged = focusPaneInTab(
        {
          ...tgt,
          root,
          title: takeSourceTitle ? src.title : tgt.title,
          manualTitle: tgt.manualTitle || src.manualTitle,
          // The source's own focus order follows the target's, so closing
          // panes walks back through the arrivals before the panes already here.
          paneHistory: [...tgt.paneHistory, ...src.paneHistory].slice(
            0,
            FOCUS_HISTORY_LIMIT
          ),
        },
        src.activePaneId
      );

      // A zoom in the target would hide everything that just arrived, and one
      // in the source names a tab that no longer exists.
      clearZoom(tgt.id);
      clearZoom(src.id);

      const tabs = s.tabs
        .map((t, i) => (i === tgtIdx ? merged : t))
        .filter((_, i) => i !== srcIdx);
      const alive = new Set(tabs.map((t) => t.id));
      update(() => ({
        ...s,
        tabs,
        activeTabId: tgt.id,
        tabHistory: pushMru(s.tabHistory, s.activeTabId).filter(
          (id) => id !== tgt.id && alive.has(id)
        ),
      }));
      offerLayoutUndo("Tabs merged", s, [src.id, tgt.id], [tgt.id]);
    },

    // The inverse of mergeTab: every pane of a tab becomes a tab of its own,
    // in the tab's place in the strip and in reading order, each named after
    // its pane. Leaf ids are kept, so the terminals survive as in
    // movePaneToNewTab. The pane that had focus becomes the active tab when
    // the tab being split was the active one.
    //
    // No-op on a single-pane tab: it already is what this would make.
    splitTabIntoTabs(tabId: TabId) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return;
      const tab = s.tabs[idx];
      const leaves = collectLeaves(tab.root);
      if (leaves.length < 2) return;

      const fresh: Tab[] = leaves.map(({ id, pane }) => {
        const leaf: SplitNode = { type: "leaf", id, pane };
        return {
          id: nanoid(8),
          title: paneTitle(leaf),
          manualTitle: false,
          root: leaf,
          activePaneId: id,
          paneHistory: [],
        };
      });
      // A pane on its own has no split to fold along, and a fold left standing
      // would draw it as a bare title bar across the whole tab.
      for (const leaf of leaves) if (isCollapsed(leaf.id)) toggleCollapsed(leaf.id);
      clearZoom(tab.id);

      const tabs = [...s.tabs];
      tabs.splice(idx, 1, ...fresh);
      const wasActive = s.activeTabId === tabId;
      const focused = fresh.find((t) => t.activePaneId === tab.activePaneId) ?? fresh[0];
      update(() => ({
        ...s,
        tabs,
        activeTabId: wasActive ? focused.id : s.activeTabId,
        tabHistory: s.tabHistory.filter((id) => id !== tabId),
      }));
      offerLayoutUndo(
        `Split into ${fresh.length} tabs`,
        s,
        [tabId],
        fresh.map((t) => t.id)
      );
      return fresh.map((t) => t.id);
    },

    // Close every tab but `tabId`, or only the ones to its right. Each goes
    // through closeTab, so each lands on the reopen-closed stack and the
    // reopen shortcut brings them back one by one — which is why neither asks
    // for confirmation. They are closed from the right end leftwards: each
    // entry records its index at the moment it closed, and reopening in stack
    // order then puts every tab back in the slot it had.
    closeOtherTabs(tabId: TabId) {
      this.closeTabsWhere(tabId, () => true);
    },

    closeTabsToRight(tabId: TabId) {
      this.closeTabsWhere(tabId, (i, keptIdx) => i > keptIdx);
    },

    closeTabsWhere(tabId: TabId, pick: (index: number, keptIndex: number) => boolean) {
      const s = state();
      const keptIdx = s.tabs.findIndex((t) => t.id === tabId);
      if (keptIdx === -1) return;
      const doomed = s.tabs
        .map((t, i) => ({ id: t.id, i }))
        .filter(({ id, i }) => id !== tabId && pick(i, keptIdx))
        .reverse();
      for (const { id } of doomed) this.closeTab(id);
      this.setActiveTab(tabId);
    },

    // Force the orientation of the split that directly contains `paneId`.
    setSplitDirectionForPane(paneId: PaneId, direction: "h" | "v") {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const parent = findParentSplit(s.tabs[idx].root, paneId);
      if (!parent || parent.direction === direction) return;

      const newRoot = setSplitDirection(s.tabs[idx].root, parent.id, direction);
      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? { ...t, root: newRoot } : t
        ),
      }));
    },

    toggleSplitDirection(splitId: string) {
      const s = state();
      const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
      if (idx === -1) return;

      const newRoot = toggleSplitDirection(s.tabs[idx].root, splitId);
      update(() => ({
        ...s,
        tabs: s.tabs.map((t, i) =>
          i === idx ? { ...t, root: newRoot } : t
        ),
      }));
    },

    // A pane's program set its title. It goes to the tab that pane is in —
    // looked up now, not taken from whichever tab is on screen: a terminal in a
    // background tab keeps retitling itself (Claude Code does on every spinner
    // frame), and routing by the visible tab wrote those titles onto the wrong
    // one. Only the tab's focused pane names it, so a split doesn't flip the
    // tab's name back and forth between its panes.
    updatePaneTitle(paneId: PaneId, title: string) {
      const pending = titleDebounce.get(paneId);
      if (pending) clearTimeout(pending);
      titleDebounce.set(
        paneId,
        window.setTimeout(() => {
          titleDebounce.delete(paneId);
          const s = state();
          const tab = s.tabs.find((t) => findLeafNode(t.root, paneId));
          // A manually renamed tab is locked against shell-driven OSC titles
          // (tmux rename-window behavior) until the user clears the rename.
          if (!tab || tab.manualTitle || tab.activePaneId !== paneId) return;
          if (tab.title === title) return;
          update(() => ({
            ...s,
            tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, title } : t)),
          }));
        }, 100)
      );
    },

    // Open the inline rename editor for a tab (defaults to the active tab —
    // e.g. from the ⌘R / Ctrl+Shift+R shortcut).
    startRenameTab(tabId?: string) {
      const id = tabId ?? state().activeTabId;
      if (!id) return;
      update((s) => ({ ...s, renamingTabId: id }));
    },

    // Commit the rename editor's value. An empty (trimmed) value reverts the
    // tab to automatic titling — unlocking it and pulling back whatever OSC
    // title the shell last reported, so the tab bar doesn't go blank.
    commitRenameTab(tabId: string, title: string) {
      const s = state();
      const trimmed = title.trim();
      if (!trimmed) {
        const tab = s.tabs.find((t) => t.id === tabId);
        const autoTitle =
          (tab && getTerminalInstance(tab.activePaneId)?.title) || "Terminal";
        update(() => ({
          ...s,
          renamingTabId: null,
          tabs: s.tabs.map((t) =>
            t.id === tabId ? { ...t, title: autoTitle, manualTitle: false } : t
          ),
        }));
        return;
      }
      update(() => ({
        ...s,
        renamingTabId: null,
        tabs: s.tabs.map((t) =>
          t.id === tabId ? { ...t, title: trimmed, manualTitle: true } : t
        ),
      }));
    },

    cancelRenameTab() {
      update((s) => (s.renamingTabId === null ? s : { ...s, renamingTabId: null }));
    },

    // Reorder tabs by dragging `sourceId` to just before/after `targetId`.
    moveTab(sourceId: TabId, targetId: TabId, before: boolean) {
      if (sourceId === targetId) return;
      const s = state();
      const tabs = [...s.tabs];
      const srcIdx = tabs.findIndex((t) => t.id === sourceId);
      if (srcIdx === -1) return;
      const [moved] = tabs.splice(srcIdx, 1);
      const targetIdx = tabs.findIndex((t) => t.id === targetId);
      if (targetIdx === -1) return;
      tabs.splice(before ? targetIdx : targetIdx + 1, 0, moved);
      update(() => ({ ...s, tabs }));
    },

    // The sidebar slot holds exactly one view at a time. Showing a view evicts
    // whatever was there, so "settings is open" and "the file tree is open" can
    // never both be true — the invariant lives here, not in the callers.
    showSidebar(view: SidebarView) {
      if (state().sidebarView === view) return;
      saveSidebarView(view);
      update((s) => ({ ...s, sidebarView: view }));
    },

    closeSidebar() {
      if (state().sidebarView === null) return;
      saveSidebarView(null);
      update((s) => ({ ...s, sidebarView: null }));
    },

    // Show `view`, or close the sidebar if it's already the one showing.
    toggleSidebarView(view: SidebarView) {
      const next = state().sidebarView === view ? null : view;
      saveSidebarView(next);
      update((s) => ({ ...s, sidebarView: next }));
    },
  };
}
