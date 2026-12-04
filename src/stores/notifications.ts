import { createSignal } from "solid-js";

// The notification centre: one list of what asked for attention in this
// window, wherever it came from — a plugin's toast, a pane that started waiting,
// a heads-up from the host, an update. Each of those still shows itself where it
// always did (the toast under its button, the dot on the pane); this is the
// history behind them, for the one that went by while you were looking
// elsewhere.
//
// Per window and in memory, like the toasts it records: a notification is about
// something happening now, and the sources that matter keep their own state
// (the plugin's inbox, the waiting pane) to come back to after a restart.
//
// Unread is "not acted on and not seen in the list": opening the centre marks
// everything read, and so does doing the thing an entry is about by any other
// route — clicking the toast, opening the plugin's view, answering the pane.

export const NOTIFICATIONS_MAX = 50;

export type NotificationSource =
  | { kind: "plugin"; pluginId: string; icon: string }
  | { kind: "pane"; paneId: string }
  | { kind: "host"; icon: "info" | "update" };

export interface NotificationEntry {
  id: number;
  source: NotificationSource;
  title: string;
  tag?: string;
  body?: string;
  at: number;
  read: boolean;
  /** What clicking the entry does; none means it is just a record. */
  open?: () => void;
}

const [notifications, setNotifications] = createSignal<NotificationEntry[]>([]);
export { notifications };

let seq = 0;

export function unreadCount(): number {
  let n = 0;
  for (const e of notifications()) if (!e.read) n++;
  return n;
}

/** Add an entry, newest first. Returns its id, for marking it read later. */
export function pushNotification(entry: Omit<NotificationEntry, "id" | "at" | "read"> & { read?: boolean }): number {
  const id = ++seq;
  setNotifications((list) =>
    [{ ...entry, id, at: Date.now(), read: entry.read ?? false }, ...list].slice(0, NOTIFICATIONS_MAX)
  );
  return id;
}

function markWhere(match: (e: NotificationEntry) => boolean) {
  setNotifications((list) =>
    list.some((e) => !e.read && match(e)) ? list.map((e) => (!e.read && match(e) ? { ...e, read: true } : e)) : list
  );
}

export function markRead(id: number) {
  markWhere((e) => e.id === id);
}

/** Everything a plugin raised, once its view has been opened. */
export function markPluginRead(pluginId: string) {
  markWhere((e) => e.source.kind === "plugin" && e.source.pluginId === pluginId);
}

/** A pane's waiting entries, once it has stopped waiting. */
export function markPaneRead(paneId: string) {
  markWhere((e) => e.source.kind === "pane" && e.source.paneId === paneId);
}

export function markAllRead() {
  markWhere(() => true);
}

export function dismissNotification(id: number) {
  setNotifications((list) => list.filter((e) => e.id !== id));
}

export function clearNotifications() {
  setNotifications([]);
}

/** Run an entry's action and mark it read. The caller closes the centre. */
export function openNotification(id: number) {
  const entry = notifications().find((e) => e.id === id);
  if (!entry) return;
  markRead(id);
  entry.open?.();
}

// --- the centre's open state -----------------------------------------------------

const [centerOpen, setCenterOpen] = createSignal(false);
export { centerOpen };

export function toggleCenter(open = !centerOpen()) {
  setCenterOpen(open);
}

/** "2m", "3h", "yesterday": short enough for a row's corner. */
export function relativeTime(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return d === 1 ? "1d" : `${d}d`;
}
