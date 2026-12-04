import { pushNotification } from "./notifications";
import { createSignal } from "solid-js";

// The host's own heads-up: "Pane moved to <tab> · Undo" after a move that
// reshapes the tab strip. Separate from the plugin toast (stores/plugins.ts),
// which hangs off a plugin's button and opens its view when clicked; this one
// belongs to no button and its only action is the Undo inside it. The timer
// follows the plugin toast's: it holds while the pointer is over it, so the
// user reaching for Undo doesn't watch it vanish under the cursor.
//
// The store doesn't know what undoing means. Whoever offers it (stores/tabs.ts)
// hands over two closures: `canUndo`, reactive, which goes false as soon as a
// pane or tab the undo would need has gone away, and `undo` itself.

export const UNDO_TOAST_MS = 6000;

export interface UndoOffer {
  message: string;
  canUndo: () => boolean;
  undo: () => void;
}

// The same toast with nothing to undo: a heads-up about something the host
// declined to do (Ask Claude refusing a prompt). No button is drawn.
export interface Notice {
  message: string;
  canUndo?: undefined;
  undo?: undefined;
}

type ActiveUndo = (UndoOffer | Notice) & {
  // Bumped per offer, so the toast re-mounts (and replays its entrance) when a
  // second move replaces the first one's offer.
  seq: number;
};

const [undoToast, setUndoToast] = createSignal<ActiveUndo | null>(null);
export { undoToast };

let seq = 0;
let timer: number | undefined;
let remaining = UNDO_TOAST_MS;
let startedAt = 0;

function startTimer(ms: number) {
  window.clearTimeout(timer);
  remaining = ms;
  startedAt = Date.now();
  timer = window.setTimeout(() => setUndoToast(null), ms);
}

/** Show the toast for a move that just happened, replacing any earlier one. */
export function offerUndo(offer: UndoOffer) {
  setUndoToast({ ...offer, seq: ++seq });
  startTimer(UNDO_TOAST_MS);
}

/** Show a message with no Undo, replacing any earlier toast. */
export function offerNotice(message: string) {
  // Kept in the notification centre too, already read: it was shown here, in
  // front of whoever caused it. Undo offers are not — "pane moved" is only
  // worth anything while it can still be undone.
  pushNotification({ source: { kind: "host", icon: "info" }, title: message, read: true });
  setUndoToast({ message, seq: ++seq });
  startTimer(UNDO_TOAST_MS);
}

export function pauseUndoToast() {
  if (!undoToast()) return;
  window.clearTimeout(timer);
  remaining = Math.max(0, remaining - (Date.now() - startedAt));
}

export function resumeUndoToast() {
  if (!undoToast()) return;
  startTimer(Math.max(remaining, 1500));
}

export function dismissUndoToast() {
  window.clearTimeout(timer);
  setUndoToast(null);
}

/** The Undo button: run it if it can still run, and close the toast either way. */
export function runUndo() {
  const active = undoToast();
  dismissUndoToast();
  if (active?.undo && active.canUndo()) active.undo();
}
