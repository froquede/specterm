import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { shortcutLabel } from "../lib/platform";
import { clockEnabled, tabBarSide, tabBarEdge, isBarButtonShown } from "../stores/settings";
import {
  ownControls,
  isFullscreen,
  toggleFullscreen,
} from "../stores/window-chrome";
import {
  IconSidebarOpen,
  IconSidebarClose,
  IconPlus,
  IconFullscreen,
  IconFullscreenExit,
  IconSettings,
  IconBell,
  IconX,
  ICON_SIZE,
  ICON_STROKE,
} from "../lib/icons";
import Clock from "./Clock";
import WindowControls from "./WindowControls";
import {
  draggingTabId,
  setDraggingTabId,
  tabDropTarget,
  setTabDropTarget,
} from "../stores/tab-drag";
import { draggingPaneId, dropTabId, dropNewTab } from "../stores/pane-drag";
import { tearingOff, trackTearOff, endTearOff } from "../stores/tear-off";
import {
  paneAttention,
  paneAttentionMessage,
  attentionTitle,
  type AttentionKind,
} from "../stores/attention";
import { collectLeaves, findLeafNode } from "../lib/split-tree";
import { updaterPhase, updaterVersion } from "../stores/updater";
import {
  dismissPluginToast,
  openPluginToast,
  pausePluginToast,
  pluginBadges,
  pluginButtons,
  pluginToast,
  pluginUpdatesPending,
  resumePluginToast,
} from "../stores/plugins";
import { pluginIcon } from "../lib/plugin-icons";
import NotificationCenter, { SourceIcon } from "./NotificationCenter";
import { centerOpen, toggleCenter, unreadCount } from "../stores/notifications";
import type { PluginViewKey, SidebarView } from "../types";
import type { Tab } from "../types";
import { WHEEL_STEP_COOLDOWN_MS, wheelDelta } from "../lib/wheel-step";

interface TabBarProps {
  tabs: Tab[];
  activeTabId: string;
  sidebarOpen: boolean;
  renamingTabId: string | null;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCreate: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  // Plugin buttons open plugin views, so they need to know which view is up.
  sidebarView: SidebarView | null;
  onTogglePluginView: (key: PluginViewKey) => void;
  onStartRename: (tabId: string) => void;
  onCommitRename: (tabId: string, title: string) => void;
  onCancelRename: () => void;
  onReorder: (sourceId: string, targetId: string, before: boolean) => void;
  // A chip released on the middle of another chip: fold the dragged tab into
  // that one (tabs.mergeTab).
  onMerge?: (sourceId: string, targetId: string) => void;
  // What a tab's focused pane is called, for the hint under a chip a pane is
  // being dragged over ("Goes right of …").
  activePaneTitle?: (tabId: string) => string;
  // Released outside the window: hand this tab off to another window (or a new
  // one). See src/stores/tear-off.ts.
  onTearOff: (tabId: string) => void;
  // Right-click on a chip: the tab's menu (lib/tab-pane-menus.ts).
  onContextMenu?: (tabId: string, e: MouseEvent) => void;
  settingsOpen: boolean;
}

// Minimum pointer travel (px) before a tab press counts as a drag rather than
// a click. Tabs have no dedicated drag handle (unlike panes' title-bar), so a
// plain click must not trigger a reorder.
const DRAG_THRESHOLD = 4;

// How much of each end of a chip still means "reorder" when another chip is
// dragged over it; the middle between them means "merge into this tab". A
// quarter of the chip, held between 10 and 36 px. The floor keeps reordering
// reachable on the narrowest chip the bar draws (a short title plus the close
// button is about 50 px, which leaves 12-13 px a side and a 25 px middle); the
// ceiling stops a long-titled chip from turning into a wide reorder zone with
// the merge squeezed into a sliver — at 200 px the middle is still 128 px. A
// fixed fraction alone (the old halves) had no middle at all.
function reorderBand(width: number) {
  return Math.min(Math.max(width * 0.25, 10), 36);
}

// Is anything in this tab waiting on the user, and if so what's the most urgent
// of it? A tab is only ever a summary of its panes: the dot says "there is
// something in here", the pane title-bars inside say which pane. A permission
// prompt outranks a finished turn — one blocks until answered, the other waits
// patiently — so with both open the chip shows the prompt.
interface TabAttention {
  kind: AttentionKind;
  // What the program said, when it sent a notification sequence rather than
  // just a bell. Carried up with the kind so the chip's tooltip can show it
  // without the tab bar having to know which pane it came from.
  message?: string;
}

function tabAttention(tab: Tab): TabAttention | undefined {
  let found: TabAttention | undefined;
  for (const leaf of collectLeaves(tab.root)) {
    const kind = paneAttention(leaf.id);
    if (!kind) continue;
    const entry: TabAttention = {
      kind,
      message: paneAttentionMessage(leaf.id),
    };
    if (kind === "permission") return entry;
    found ??= entry;
  }
  return found;
}

// The inline tab-rename editor. A fresh instance mounts each time a tab
// enters rename mode (its parent <Show> disposes/recreates it), so `settled`
// — guarding against a Escape/Enter *and* the blur it triggers both firing a
// commit/cancel — starts false on every edit session without extra plumbing.
function TabTitleInput(props: {
  title: string;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  let settled = false;
  return (
    <input
      class="tab-title-input"
      ref={(el) => {
        el.value = props.title;
        // Focus needs a frame: the input isn't laid out yet on this same tick.
        requestAnimationFrame(() => {
          el.focus();
          el.select();
        });
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          settled = true;
          props.onCommit((e.currentTarget as HTMLInputElement).value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          settled = true;
          props.onCancel();
        }
      }}
      onBlur={(e) => {
        if (settled) return;
        settled = true;
        props.onCommit((e.currentTarget as HTMLInputElement).value);
      }}
    />
  );
}

export default function TabBar(props: TabBarProps) {
  // Found, downloading or downloaded but not yet installed: anything short of
  // "you're on the latest" is worth the dot.
  const appUpdatePending = () => {
    const phase = updaterPhase();
    return phase === "available" || phase === "downloading" || phase === "downloaded";
  };
  // A plugin added from Settings with a newer release counts too.
  const updatePending = () => appUpdatePending() || pluginUpdatesPending();
  // Set right before a completed drag's reorder call, so the click event that
  // follows pointerup doesn't also re-select a tab out from under the drag.
  let suppressClick = false;

  // Pointer-driven drag-to-reorder, modeled on Pane.tsx's title-bar drag
  // (src/components/Pane.tsx:56-96) but adapted for a target that is ALSO the
  // click-to-select surface and hosts a close button + rename hit-area.
  //
  // We deliberately do NOT use setPointerCapture here. Capturing on pointerdown
  // makes Chromium retarget the follow-up compatibility mouse events — `click`
  // AND `dblclick` — to the capturing element (the tab), so the close button's
  // onClick and the title's onDblClick would never fire (the × just re-selected
  // the tab; double-click never entered rename). Instead we track movement on
  // window listeners, which follow the pointer outside the tab's bounds just as
  // capture would, and gate the reorder behind a small movement threshold so a
  // plain click/double-click is left completely untouched.
  function onTabPointerDown(e: PointerEvent, tabId: string) {
    if (e.button !== 0) return;
    // Clear any stale suppress left by a prior drag whose pointerup landed on a
    // different tab (so no click fired there to consume it). A genuine click in
    // THIS gesture arrives after pointerup, so resetting here is safe.
    suppressClick = false;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    function onMove(ev: PointerEvent) {
      if (!dragging) {
        if (
          Math.abs(ev.clientX - startX) < DRAG_THRESHOLD &&
          Math.abs(ev.clientY - startY) < DRAG_THRESHOLD
        ) {
          return;
        }
        dragging = true;
        setDraggingTabId(tabId);
      }
      // Dragged clear of the window: no reorder target can apply any more, and
      // releasing here means "move this tab out". The host is told as we go, so
      // the window under the cursor can show it is about to receive this tab.
      if (trackTearOff(ev)) {
        setTabDropTarget(null);
        return;
      }
      const target = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest<HTMLElement>("[data-tab-id]");
      const targetId = target?.getAttribute("data-tab-id");
      if (!target || !targetId || targetId === tabId) {
        setTabDropTarget(null);
        return;
      }
      const rect = target.getBoundingClientRect();
      const band = reorderBand(rect.width);
      const x = ev.clientX - rect.left;
      setTabDropTarget({
        tabId: targetId,
        before: x < rect.width / 2,
        merge: x >= band && x <= rect.width - band,
      });
    }

    function teardown() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    }

    function onUp() {
      teardown();
      if (dragging) {
        const dt = tabDropTarget();
        const tearOff = tearingOff();
        setDraggingTabId(null);
        setTabDropTarget(null);
        endTearOff();
        if (tearOff) {
          suppressClick = true;
          props.onTearOff(tabId);
        } else if (dt?.merge) {
          suppressClick = true;
          props.onMerge?.(tabId, dt.tabId);
        } else if (dt) {
          suppressClick = true;
          props.onReorder(tabId, dt.tabId, dt.before);
        }
      }
    }

    function onCancel() {
      teardown();
      setDraggingTabId(null);
      setTabDropTarget(null);
      endTearOff();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  // Scrolling over the tab strip switches the active tab instead of scrolling
  // it — mirrors ⌘]/⌘[ (see keymap.ts's tab.next/tab.prev), wrapping past
  // either end rather than stopping.
  let lastWheelSwitchAt = 0;
  function onTabListWheel(e: WheelEvent) {
    const delta = wheelDelta(e);
    if (delta === 0) return;
    e.preventDefault();

    const now = Date.now();
    if (now - lastWheelSwitchAt < WHEEL_STEP_COOLDOWN_MS) return;

    const tabs = props.tabs;
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === props.activeTabId);
    if (idx === -1) return;

    lastWheelSwitchAt = now;
    const next = delta > 0 ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    props.onSelect(tabs[next].id);
  }

  const sidebarKey = () => shortcutLabel("B");
  const settingsKey = () => shortcutLabel(",");

  // A plugin's toast hangs off its button. It is portalled to <body> and
  // placed from the button's rect rather than nested in it: the bar is a drag
  // region, the panes below paint over anything it overflows into, and an
  // auto-hidden bar would carry the toast off screen with it.
  const pluginButtonEls = new Map<string, HTMLButtonElement>();
  let bellEl: HTMLButtonElement | undefined;
  let settingsEl: HTMLButtonElement | undefined;
  const [toastPos, setToastPos] = createSignal<{
    left: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  function placeToast() {
    const active = pluginToast();
    // A plugin whose button is switched off still gets its toast: it hangs off
    // the bell instead, where it will be filed, or off settings, the one button
    // that is always there.
    const anchor = active
      ? pluginButtonEls.get(active.pluginId) ?? (bellEl?.isConnected ? bellEl : settingsEl)
      : undefined;
    if (!anchor) {
      setToastPos(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const width = 300;
    const margin = 8;
    const centre = rect.left + rect.width / 2;
    const left = Math.min(
      Math.max(margin, centre - width / 2),
      window.innerWidth - width - margin
    );
    if (tabBarEdge() === "bottom") {
      setToastPos({ left, bottom: Math.max(margin, window.innerHeight - rect.top + 6) });
    } else {
      setToastPos({ left, top: Math.max(margin, rect.bottom + 6) });
    }
  }
  createEffect(() => {
    // The view was opened some other way while the toast was up: it has done
    // its job.
    const active = pluginToast();
    if (active && props.sidebarView === active.viewKey) dismissPluginToast();
    else placeToast();
  });
  window.addEventListener("resize", placeToast);
  onCleanup(() => window.removeEventListener("resize", placeToast));

  // The bar's three regions are ordered by CSS (see .tab-bar[data-side]), so
  // anchoring the tabs and icons to the right corner is a reflow, not a
  // different DOM: the tabs keep their left-to-right reading order either way.
  // A pane is being dragged over the bar itself, not over any chip in it:
  // releasing gives it a tab of its own. The whole bar lights up, and a ghost
  // chip shows where that tab will appear.
  //
  // Not for a pane that is already the whole tab, though: it has nothing to
  // detach from, so the drop is a no-op and lighting the bar up would promise
  // something that doesn't happen.
  //
  // The pane's own tab, not the active one: holding it over a chip may have
  // brought another tab to the front (stores/pane-drag.ts).
  const tabOfDraggedPane = () => {
    const paneId = draggingPaneId();
    return paneId === null
      ? undefined
      : props.tabs.find((t) => findLeafNode(t.root, paneId));
  };
  const newTabDrop = () => {
    if (draggingPaneId() === null || !dropNewTab()) return false;
    const tab = tabOfDraggedPane();
    return !!tab && collectLeaves(tab.root).length > 1;
  };

  // A chip a pane is being dragged over says where a release would put it:
  // beside its tab's focused pane, on the right. Gone once the hold has brought
  // the tab to the front — its own drop zones say more than this can. Portalled
  // and placed from the chip's rect, like the plugin toast: the tab list clips
  // anything that hangs out of it.
  const paneHint = () => {
    const tabId = dropTabId();
    if (draggingPaneId() === null || !tabId || tabId === props.activeTabId) return null;
    const own = tabOfDraggedPane();
    if (own?.id === tabId) return null;
    const title = props.activePaneTitle?.(tabId);
    if (!title) return null;
    const chip = document.querySelector<HTMLElement>(`.tab-bar [data-tab-id="${tabId}"]`);
    if (!chip) return null;
    const rect = chip.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, rect.left), window.innerWidth - 240 - margin);
    return tabBarEdge() === "bottom"
      ? { title, left, bottom: window.innerHeight - rect.top + 6 }
      : { title, left, top: rect.bottom + 6 };
  };

  return (
    <div
      class="tab-bar"
      classList={{
        "drop-new-tab": newTabDrop(),
        // A pane is in flight anywhere: keep an auto-hidden bar out where it can
        // be aimed at, since it is one of the places the pane can land.
        "pane-dragging": draggingPaneId() !== null,
      }}
      data-side={tabBarSide()}
    >
      <div class="tab-actions">
        {/* The sidebar toggle shows what the click will do, not what is: the
            panel-with-an-arrow pair reads as "open this" / "close this", where
            the old ◧/▯ pair only said which state you were in. */}
        <Show when={isBarButtonShown("sidebar")}>
          <button
            class="tab-icon-btn tab-sidebar"
            classList={{ active: props.sidebarOpen }}
            onClick={props.onToggleSidebar}
            aria-pressed={props.sidebarOpen}
            title={`${props.sidebarOpen ? "Hide" : "Show"} sidebar (${sidebarKey()})`}
          >
            <Show
              when={props.sidebarOpen}
              fallback={<IconSidebarOpen size={ICON_SIZE} stroke-width={ICON_STROKE} />}
            >
              <IconSidebarClose size={ICON_SIZE} stroke-width={ICON_STROKE} />
            </Show>
          </button>
        </Show>
        {/* Arrows out of the corners going in or out — the direction of the
            change, which is what the ⊞/⊡ boxes never managed to say. */}
        <Show when={isBarButtonShown("fullscreen")}>
          <button
            class="tab-icon-btn tab-fullscreen"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen() ? "Exit fullscreen" : "Fullscreen"}
          >
            <Show
              when={isFullscreen()}
              fallback={<IconFullscreen size={ICON_SIZE} stroke-width={ICON_STROKE} />}
            >
              <IconFullscreenExit size={ICON_SIZE} stroke-width={ICON_STROKE} />
            </Show>
          </button>
        </Show>
        <button
          ref={settingsEl}
          class="tab-icon-btn tab-settings"
          classList={{ active: props.settingsOpen }}
          onClick={props.onOpenSettings}
          aria-pressed={props.settingsOpen}
          title={
            updatePending()
              ? `${appUpdatePending() ? `Update available${updaterVersion() ? ` (v${updaterVersion()})` : ""}` : "Plugin update available"} · ${props.settingsOpen ? "hide" : "open"} settings (${settingsKey()})`
              : `${props.settingsOpen ? "Hide" : "Open"} settings (${settingsKey()})`
          }
        >
          <IconSettings size={ICON_SIZE} stroke-width={ICON_STROKE} />
          {/* The same dot a waiting pane gets, for the one other thing worth a
              glance: an update is there to install. It sits on the button that
              leads to it, and says nothing louder until someone looks. */}
          <Show when={updatePending()}>
            <span class="tab-icon-badge" />
          </Show>
        </button>
        {/* One per enabled plugin that asked for a button. Drawn from the
            manifest (see stores/plugins), so they are here on the first frame
            and no plugin code runs to paint them. */}
        <For each={pluginButtons().filter((b) => isBarButtonShown(`plugin:${b.pluginId}`))}>
          {(button) => {
            const Icon = pluginIcon(button.icon);
            const open = () => props.sidebarView === button.viewKey;
            const badge = () => pluginBadges()[button.pluginId] ?? null;
            return (
              <button
                ref={(el) => {
                  pluginButtonEls.set(button.pluginId, el);
                  onCleanup(() => {
                    if (pluginButtonEls.get(button.pluginId) === el) pluginButtonEls.delete(button.pluginId);
                  });
                }}
                class="tab-icon-btn tab-plugin"
                classList={{ active: open() }}
                data-plugin={button.pluginId}
                onClick={() => props.onTogglePluginView(button.viewKey)}
                aria-pressed={open()}
                title={`${open() ? "Hide" : "Open"} ${button.title}${
                  typeof badge() === "number" ? ` · ${badge()}` : ""
                }`}
              >
                <Icon size={ICON_SIZE} stroke-width={ICON_STROKE} />
                <Show when={badge() === "dot"}>
                  <span class="tab-icon-badge" />
                </Show>
                <Show when={typeof badge() === "number"}>
                  <span class="tab-icon-badge tab-icon-count">
                    {(badge() as number) > 99 ? "99+" : badge()}
                  </span>
                </Show>
              </button>
            );
          }}
        </For>
      </div>
      <Show when={pluginToast() && toastPos() ? pluginToast() : null}>
        {(t) => (
          <Portal>
            <button
              class="plugin-toast"
              classList={{ "is-above": tabBarEdge() === "bottom" }}
              data-plugin={t().pluginId}
              style={{
                left: `${toastPos()?.left ?? 0}px`,
                top: toastPos()?.top !== undefined ? `${toastPos()!.top}px` : undefined,
                bottom:
                  toastPos()?.bottom !== undefined ? `${toastPos()!.bottom}px` : undefined,
              }}
              role="status"
              aria-live="polite"
              onMouseEnter={pausePluginToast}
              onMouseLeave={resumePluginToast}
              onClick={openPluginToast}
            >
              <span class="notif-icon" data-source="plugin">
                <SourceIcon
                  source={{
                    kind: "plugin",
                    pluginId: t().pluginId,
                    icon: pluginButtons().find((b) => b.pluginId === t().pluginId)?.icon ?? "plug",
                  }}
                />
              </span>
              <span class="plugin-toast-text">
                <span class="plugin-toast-head">
                  <span class="plugin-toast-title">{t().toast.title}</span>
                  <Show when={t().toast.tag}>
                    <span class="plugin-toast-tag">{t().toast.tag}</span>
                  </Show>
                  <Show when={t().toast.more > 0}>
                    <span class="plugin-toast-more">+{t().toast.more}</span>
                  </Show>
                </span>
                <Show when={t().toast.body}>
                  <span class="plugin-toast-body">{t().toast.body}</span>
                </Show>
              </span>
            </button>
          </Portal>
        )}
      </Show>
      <Show when={paneHint()}>
        {(hint) => (
          <Portal>
            <div
              class="tab-drop-hint"
              role="status"
              style={{
                left: `${hint().left}px`,
                top: hint().top !== undefined ? `${hint().top}px` : undefined,
                bottom: hint().bottom !== undefined ? `${hint().bottom}px` : undefined,
              }}
            >
              Goes right of <strong>{hint().title}</strong>
            </div>
          </Portal>
        )}
      </Show>
      <div class="tab-list" onWheel={onTabListWheel}>
        <For each={props.tabs}>
          {(tab) => (
            <div
              class="tab"
              classList={{
                active: tab.id === props.activeTabId,
                dragging: draggingTabId() === tab.id,
                // Cursor is outside the window — release moves this tab out.
                "tearing-off": draggingTabId() === tab.id && tearingOff(),
                // Highlighted while a dragged pane hovers this chip — release
                // detaches the pane into this tab. Never the source tab (always
                // the active one), where the drop would be a no-op.
                //
                // Nor the pane's own tab, once a hold has switched away from
                // it: a release there just goes back.
                "drop-tab":
                  (draggingPaneId() !== null &&
                    dropTabId() === tab.id &&
                    tab.id !== props.activeTabId &&
                    !findLeafNode(tab.root, draggingPaneId()!)) ||
                  // A dragged chip over this chip's middle: release merges it
                  // in. Same look as a pane on its way in — it is the same
                  // promise, "this lands inside that tab".
                  (draggingTabId() !== null &&
                    tabDropTarget()?.tabId === tab.id &&
                    !!tabDropTarget()?.merge),
              }}
              data-tab-id={tab.id}
              onClick={() => {
                if (suppressClick) {
                  suppressClick = false;
                  return;
                }
                props.onSelect(tab.id);
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  props.onClose(tab.id);
                }
              }}
              onPointerDown={(e) => onTabPointerDown(e, tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                props.onContextMenu?.(tab.id, e);
              }}
            >
              <Show when={tabAttention(tab)} keyed>
                {(att) => (
                  <span
                    class="tab-attention"
                    data-kind={att.kind}
                    title={attentionTitle(att.kind, att.message)}
                  />
                )}
              </Show>
              <Show
                when={props.renamingTabId === tab.id}
                fallback={
                  <span
                    class="tab-title"
                    onDblClick={(e) => {
                      e.stopPropagation();
                      props.onStartRename(tab.id);
                    }}
                  >
                    {tab.title}
                  </span>
                }
              >
                <TabTitleInput
                  title={tab.title}
                  onCommit={(title) => props.onCommitRename(tab.id, title)}
                  onCancel={props.onCancelRename}
                />
              </Show>
              <button
                class="tab-close"
                title="Close tab"
                aria-label="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClose(tab.id);
                }}
              >
                <IconX size={12} stroke-width={2} />
              </button>
              <Show
                when={
                  draggingTabId() !== null &&
                  tabDropTarget()?.tabId === tab.id &&
                  !tabDropTarget()?.merge
                }
              >
                <div
                  class={`tab-drop-indicator ${
                    tabDropTarget()!.before ? "before" : "after"
                  }`}
                />
              </Show>
            </div>
          )}
        </For>
        {/* Where the pane will land if it's released now. */}
        <Show when={newTabDrop()}>
          <div class="tab tab-ghost">
            <span class="tab-title">New tab</span>
          </div>
        </Show>
      </div>
      {/* Immediately after the last tab, on whichever side the tabs grow —
          which is the only place it can be if it is going to mean "one more
          of these". Parked in the icon cluster it was just another button in a
          row of unrelated ones, and on the right-hand layout it sat past the
          window controls, at the opposite end of the bar from the tabs it
          adds to. It sits outside .tab-list on purpose: inside, it would
          scroll away with the tabs the moment they overflow. */}
      <button
        class="tab-icon-btn tab-new"
        onClick={props.onCreate}
        title="New tab"
        aria-label="New tab"
      >
        <IconPlus size={ICON_SIZE} stroke-width={ICON_STROKE} />
      </button>
      {/* Flexible draggable strip: fills the empty space so the window can be
          moved by dragging the tab bar (the tabs/buttons stay no-drag). */}
      <div class="tab-drag-region" />
      {/* Window controls, for the platforms where the tab bar *is* the title bar
          and there is no frame left to click — so only while it is actually up
          at the top. Moved to the bottom edge it stops being the title bar, and
          they stay behind in a strip of their own (see TitleStrip); dragging the
          close button down to the bottom-left corner of the screen was never the
          point of moving the tabs there. Hidden in fullscreen too: there is no
          window to minimise or restore up there, and the OS has taken the chrome
          away anyway. macOS never shows these; it keeps its own traffic lights,
          which the tab bar leaves room for. */}
      <Show when={ownControls() && !isFullscreen() && tabBarEdge() === "top"}>
        <WindowControls />
      </Show>
      {/* Optional clock, at the far end from the tabs. Mounted only when it's
          switched on, so when it's off there is no timer running at all. */}
      <Show when={clockEnabled()}>
        <Clock />
      </Show>
      {/* The notification centre (stores/notifications.ts): everything that
          asked for attention in this window, newest first. The count is what
          came in since it was last opened. It sits at the far end from the
          tabs, past the clock, rather than in the icon cluster: it is about
          the window as a whole, like the clock, not a panel the cluster opens
          beside the panes. */}
      <Show when={isBarButtonShown("notifications")}>
        <button
          ref={bellEl}
          class="tab-icon-btn tab-notifications"
          classList={{ active: centerOpen() }}
          onClick={() => toggleCenter()}
          aria-pressed={centerOpen()}
          aria-haspopup="dialog"
          title={unreadCount() > 0 ? `Notifications · ${unreadCount()} new` : "Notifications"}
        >
          <IconBell size={ICON_SIZE} stroke-width={ICON_STROKE} />
          <Show when={unreadCount() > 0}>
            <span class="tab-icon-badge tab-icon-count">
              {unreadCount() > 99 ? "99+" : unreadCount()}
            </span>
          </Show>
        </button>
      </Show>
      <Show when={centerOpen() && isBarButtonShown("notifications")}>
        <NotificationCenter anchor={bellEl} />
      </Show>
    </div>
  );
}
