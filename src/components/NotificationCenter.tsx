import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { IconBellOff, IconInfo, IconTerminalSquare, IconUpdate, IconX } from "../lib/icons";
import { pluginIcon } from "../lib/plugin-icons";
import { tabBarEdge } from "../stores/settings";
import {
  clearNotifications,
  dismissNotification,
  markAllRead,
  notifications,
  openNotification,
  relativeTime,
  toggleCenter,
  type NotificationSource,
} from "../stores/notifications";

/** The icon a row (or a toast) shows for where it came from. */
export function SourceIcon(props: { source: NotificationSource; size?: number }) {
  const size = () => props.size ?? 14;
  const s = props.source;
  if (s.kind === "plugin") {
    const Icon = pluginIcon(s.icon);
    return <Icon size={size()} stroke-width={1.75} />;
  }
  if (s.kind === "pane") return <IconTerminalSquare size={size()} stroke-width={1.75} />;
  return s.icon === "update" ? (
    <IconUpdate size={size()} stroke-width={1.75} />
  ) : (
    <IconInfo size={size()} stroke-width={1.75} />
  );
}

// The list behind the bell on the tab bar (stores/notifications.ts). Portalled
// and placed from the bell's rect, for the same reasons the plugin toast is
// (see TabBar). Opening it marks everything read; the rows that were unread
// when it opened keep their dot until it closes, so you can still tell which
// ones are new.
export default function NotificationCenter(props: { anchor: HTMLElement | undefined }) {
  const wasUnread = new Set(notifications().filter((e) => !e.read).map((e) => e.id));
  markAllRead();

  const [now, setNow] = createSignal(Date.now());
  const tick = window.setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => window.clearInterval(tick));

  const WIDTH = 360;
  const MARGIN = 8;
  const [pos, setPos] = createSignal<{ left: number; top?: number; bottom?: number }>({ left: MARGIN });
  function place() {
    const rect = props.anchor?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(Math.max(MARGIN, rect.left + rect.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - MARGIN);
    setPos(
      tabBarEdge() === "bottom"
        ? { left, bottom: Math.max(MARGIN, window.innerHeight - rect.top + 6) }
        : { left, top: Math.max(MARGIN, rect.bottom + 6) }
    );
  }

  let panel: HTMLDivElement | undefined;
  const onPointerDown = (e: PointerEvent) => {
    const t = e.target as Node;
    if (panel?.contains(t) || props.anchor?.contains(t)) return;
    toggleCenter(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") toggleCenter(false);
  };
  onMount(() => {
    place();
    window.addEventListener("resize", place);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
  });
  onCleanup(() => {
    markAllRead(); // what arrived while it was open was seen too
    window.removeEventListener("resize", place);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("keydown", onKey, true);
  });

  return (
    <Portal>
      <div
        ref={panel}
        class="notif-center"
        classList={{ "is-above": tabBarEdge() === "bottom" }}
        role="dialog"
        aria-label="Notifications"
        style={{
          left: `${pos().left}px`,
          top: pos().top !== undefined ? `${pos().top}px` : undefined,
          bottom: pos().bottom !== undefined ? `${pos().bottom}px` : undefined,
        }}
      >
        <div class="notif-center-head">
          <span class="notif-center-title">Notifications</span>
          <Show when={notifications().length > 0}>
            <button class="notif-center-clear" onClick={clearNotifications}>
              Clear all
            </button>
          </Show>
        </div>
        <Show
          when={notifications().length > 0}
          fallback={
            <div class="notif-center-empty">
              <IconBellOff size={20} stroke-width={1.5} />
              <span>You're all caught up</span>
            </div>
          }
        >
          <div class="notif-center-list">
            <For each={notifications()}>
              {(entry) => (
                <div
                  class="notif-row"
                  classList={{ "is-unread": wasUnread.has(entry.id) || !entry.read, "is-actionable": !!entry.open }}
                  data-source={entry.source.kind}
                  role={entry.open ? "button" : undefined}
                  tabIndex={entry.open ? 0 : undefined}
                  onClick={() => {
                    if (!entry.open) return;
                    toggleCenter(false);
                    openNotification(entry.id);
                  }}
                  onKeyDown={(e) => {
                    if (entry.open && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      toggleCenter(false);
                      openNotification(entry.id);
                    }
                  }}
                >
                  <span class="notif-icon" data-source={entry.source.kind}>
                    <SourceIcon source={entry.source} />
                  </span>
                  <span class="notif-text">
                    <span class="notif-head">
                      <span class="notif-title">{entry.title}</span>
                      <Show when={entry.tag}>
                        <span class="notif-tag">{entry.tag}</span>
                      </Show>
                      <span class="notif-time">{relativeTime(entry.at, now())}</span>
                    </span>
                    <Show when={entry.body}>
                      <span class="notif-body">{entry.body}</span>
                    </Show>
                  </span>
                  <button
                    class="notif-dismiss"
                    title="Dismiss"
                    aria-label="Dismiss"
                    onClick={(e) => {
                      e.stopPropagation();
                      dismissNotification(entry.id);
                    }}
                  >
                    <IconX size={12} stroke-width={2} />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Portal>
  );
}
