// What the tab chip's and the pane title bar's right-click menus hold, and the
// tab pickers two of their items open. Kept apart from the components that are
// clicked so the keymap can reach the same actions with no component under it:
// "Move pane to tab…" from the keyboard opens the very picker the menu does.
//
// Every move here goes through the same store calls the drag gestures use, so
// a terminal survives a move from the menu exactly as it survives a drag.
import type { useTabStore } from "../stores/tabs";
import type { PaneId, Tab, TabId } from "../types";
import { collectLeaves, findLeafNode, findParentSplit } from "./split-tree";
import {
  isCollapsed,
  isHidden,
  toggleCollapsed,
  toggleHidden,
  toggleZoom,
  zoomedPane,
} from "../stores/pane-view";
import { openPicker, type MenuEntry, type PickerOption } from "../stores/context-menu";
import { runBinding } from "../stores/keybindings";
import { getTerminalInstance, terminalSelectionText } from "./terminal-registry";
import {
  askClaude,
  claudeSession,
  forkClaudeSession,
  paneTailText,
  PANE_PROMPT,
  SELECTION_PROMPT,
} from "./ask-claude";

export interface TabPaneMenuContext {
  store: ReturnType<typeof useTabStore>;
  // Hand a tab or a pane to a window of its own — the tear-off path, aimed at
  // a new window rather than wherever the cursor is.
  moveToNewWindow: (kind: "tab" | "pane", id: string) => void;
  // Put keyboard focus in a pane once a move has landed it somewhere new.
  focusPane: (paneId: PaneId) => void;
}

// Where a popup opened from a menu item should appear: where the menu was.
export interface At {
  x: number;
  y: number;
}

const separator = { separator: true } as const;

const paneCount = (tab: Tab) => collectLeaves(tab.root).length;

function otherTabs(ctx: TabPaneMenuContext, exceptId: TabId): PickerOption[] {
  return ctx.store.state.tabs
    .filter((t) => t.id !== exceptId)
    .map((t) => {
      const n = paneCount(t);
      return { id: t.id, label: t.title, detail: `${n} ${n === 1 ? "pane" : "panes"}` };
    });
}

const tabOfPane = (ctx: TabPaneMenuContext, paneId: PaneId) =>
  ctx.store.state.tabs.find((t) => findLeafNode(t.root, paneId));

/** Choose a tab to move `paneId` into. */
export function pickTabForPane(ctx: TabPaneMenuContext, paneId: PaneId, at?: At) {
  const from = tabOfPane(ctx, paneId);
  if (!from) return;
  openPicker({
    title: "Move pane to tab",
    options: otherTabs(ctx, from.id),
    empty: "No other tabs",
    ...at,
    onPick: (tabId) => {
      ctx.store.movePaneToTab(paneId, tabId);
      ctx.focusPane(paneId);
    },
  });
}

/** Choose a tab to fold the whole of `tabId` into. */
export function pickTabToMerge(ctx: TabPaneMenuContext, tabId: TabId, at?: At) {
  const tab = ctx.store.state.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  // Read before the merge: afterwards it is the target's active pane.
  const focusAfter = tab.activePaneId;
  openPicker({
    title: "Merge tab into",
    options: otherTabs(ctx, tabId),
    empty: "No other tabs",
    ...at,
    onPick: (targetId) => {
      ctx.store.mergeTab(tabId, targetId);
      ctx.focusPane(focusAfter);
    },
  });
}

export function tabMenu(ctx: TabPaneMenuContext, tabId: TabId, at: At): MenuEntry[] {
  const { store } = ctx;
  const tabs = store.state.tabs;
  const idx = tabs.findIndex((t) => t.id === tabId);
  const tab = tabs[idx];
  if (!tab) return [];
  const alone = tabs.length < 2;
  return [
    {
      id: "rename",
      label: "Rename",
      binding: "tab.rename",
      run: () => store.startRenameTab(tabId),
    },
    {
      id: "merge-into",
      label: "Merge into tab…",
      binding: "tab.mergeInto",
      disabled: alone,
      run: () => pickTabToMerge(ctx, tabId, at),
    },
    {
      id: "split-into-tabs",
      label: "Split panes into tabs",
      binding: "tab.splitIntoTabs",
      disabled: paneCount(tab) < 2,
      run: () => store.splitTabIntoTabs(tabId),
    },
    {
      id: "new-window",
      label: "Move to new window",
      // The window's only tab has nowhere to leave from: it would rebuild this
      // window somewhere else and leave an empty one behind (see takeTab).
      disabled: alone,
      run: () => ctx.moveToNewWindow("tab", tabId),
    },
    separator,
    {
      id: "close-others",
      label: "Close other tabs",
      disabled: alone,
      run: () => store.closeOtherTabs(tabId),
    },
    {
      id: "close-right",
      label: "Close tabs to the right",
      disabled: idx === tabs.length - 1,
      run: () => store.closeTabsToRight(tabId),
    },
    {
      id: "close",
      label: "Close",
      binding: "tab.close",
      run: () => store.closeTab(tabId, { closeWindowIfLast: true }),
    },
  ];
}

export function paneMenu(ctx: TabPaneMenuContext, paneId: PaneId, at: At): MenuEntry[] {
  const { store } = ctx;
  const tab = tabOfPane(ctx, paneId);
  if (!tab) return [];
  const tabs = store.state.tabs;
  const single = tab.root.type === "leaf";
  // Same conditions the title bar's own buttons appear under (Pane.tsx): a
  // lone pane has nothing to focus away from or fold against.
  const zoomed = zoomedPane(tab.id) === paneId;
  const inSplit = !!findParentSplit(tab.root, paneId);
  const collapsed = isCollapsed(paneId) && !zoomed;
  return [
    {
      id: "move-to-tab",
      label: "Move to tab…",
      binding: "pane.moveToTab",
      disabled: tabs.length < 2,
      run: () => pickTabForPane(ctx, paneId, at),
    },
    {
      id: "move-to-new-tab",
      label: "Move to new tab",
      binding: "pane.moveToNewTab",
      // A pane that is the whole tab already is one.
      disabled: single,
      run: () => {
        store.movePaneToNewTab(paneId);
        ctx.focusPane(paneId);
      },
    },
    {
      id: "new-window",
      label: "Move to new window",
      // Same refusal as takePane: the window's last pane can't leave it.
      disabled: single && tabs.length < 2,
      run: () => ctx.moveToNewWindow("pane", paneId),
    },
    separator,
    {
      id: "focus",
      label: zoomed ? "Restore layout" : "Focus",
      binding: "pane.zoom",
      disabled: !inSplit && !zoomed,
      run: () => toggleZoom(tab.id, paneId),
    },
    {
      id: "collapse",
      label: collapsed ? "Expand" : "Collapse",
      binding: "pane.collapse",
      disabled: !inSplit || zoomed,
      run: () => toggleCollapsed(paneId),
    },
    {
      id: "hide",
      label: isHidden(paneId) ? "Show content" : "Hide content",
      binding: "pane.hide",
      run: () => toggleHidden(paneId),
    },
    separator,
    ...askClaudeGroup(paneId),
    {
      id: "close",
      label: "Close",
      binding: "pane.close",
      run: () => store.closePane(paneId, { closeWindowIfLast: true }),
    },
  ];
}

function askAboutPane(paneId: PaneId) {
  const context = paneTailText(paneId);
  if (context) void askClaude({ prompt: PANE_PROMPT, context, sourcePaneId: paneId });
}

// The pane menu's Ask Claude items, with their own separator after. Only a
// terminal has output to ask about; fork only shows where a Claude session was
// recognized (lib/session-providers — which needs Settings → Resumable
// sessions on, the poll that finds it).
function askClaudeGroup(paneId: PaneId): MenuEntry[] {
  if (!getTerminalInstance(paneId)) return [];
  const items: MenuEntry[] = [
    { id: "ask-claude-pane", label: "Ask Claude about this pane", run: () => askAboutPane(paneId) },
  ];
  if (claudeSession(paneId)) {
    items.push({
      id: "fork-claude",
      label: "Fork Claude session",
      run: () => void forkClaudeSession(paneId),
    });
  }
  return [...items, separator];
}

/**
 * The terminal's own right-click menu. The clipboard items and Find are the
 * keymap's rows run for this pane (made active first), so they behave exactly
 * as their shortcuts do.
 */
export function terminalMenu(ctx: TabPaneMenuContext, paneId: PaneId): MenuEntry[] {
  const selection = terminalSelectionText(paneId);
  const forPane = (id: string) => () => {
    ctx.store.setActivePaneId(paneId);
    runBinding(id);
  };
  const items: MenuEntry[] = [];
  if (selection) {
    items.push({ id: "copy", label: "Copy", binding: "clipboard.copy", run: forPane("clipboard.copy") });
  }
  items.push({ id: "paste", label: "Paste", binding: "clipboard.paste", run: forPane("clipboard.paste") });
  items.push(separator);
  if (selection) {
    items.push({
      id: "ask-claude-selection",
      label: "Ask Claude about selection",
      run: () =>
        void askClaude({ prompt: SELECTION_PROMPT, context: selection, sourcePaneId: paneId }),
    });
  }
  items.push({ id: "ask-claude-pane", label: "Ask Claude about this pane", run: () => askAboutPane(paneId) });
  items.push(separator);
  items.push({ id: "find", label: "Find", binding: "terminal.search", run: forPane("terminal.search") });
  return items;
}
