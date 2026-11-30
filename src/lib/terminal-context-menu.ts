// Right-clicking a terminal: Copy, Paste, Ask Claude, Find (the items are in
// lib/tab-pane-menus.ts, terminalMenu).
//
// The one rule is about programs that read the mouse. With mouse reporting on
// (vim, htop, tmux with `mouse on`, Claude Code), a right-click belongs to the
// program — tmux opens its own menu on it — so the press goes through to it and
// no menu of ours appears. Shift+right-click opens ours instead, and then the
// program sees neither the press nor the release: Shift is already how you
// take the mouse back from a program in this terminal (xterm's force-selection
// key, and what lib/mouse-selection.ts replays a drag with). xterm itself only
// skips the report for Shift off macOS, so the press is stopped here, ahead of
// it, on every OS.
//
// With no program reading the mouse, a right-click always opens the menu.
// xterm's own right-click handling still runs first (it moves its textarea
// under the pointer and, on macOS, selects the word there), so the menu sees
// the selection as it stands after that.
import { getTerminalInstance } from "./terminal-registry";

type Opener = (paneId: string, e: MouseEvent) => void;
let opener: Opener | null = null;

/** Set by App, which knows the store the menu acts on. */
export function setTerminalMenuOpener(fn: Opener | null) {
  opener = fn;
}

/** Wire the menu to one pane's container. Returns the teardown. */
export function installTerminalContextMenu(container: HTMLElement, paneId: string): () => void {
  const programOwnsMouse = () => {
    const instance = getTerminalInstance(paneId);
    return !!instance && instance.term.modes.mouseTrackingMode !== "none";
  };

  // Capture phase, so a Shift+right press never reaches xterm's listener on
  // the element below and is never reported to the program.
  const onButton = (e: MouseEvent) => {
    if (e.button === 2 && e.shiftKey && programOwnsMouse()) e.stopPropagation();
  };

  const onContextMenu = (e: MouseEvent) => {
    if (!opener) return;
    if (programOwnsMouse() && !e.shiftKey) return; // the program's click
    e.preventDefault();
    e.stopPropagation();
    opener(paneId, e);
  };

  container.addEventListener("mousedown", onButton, true);
  container.addEventListener("mouseup", onButton, true);
  container.addEventListener("contextmenu", onContextMenu);
  return () => {
    container.removeEventListener("mousedown", onButton, true);
    container.removeEventListener("mouseup", onButton, true);
    container.removeEventListener("contextmenu", onContextMenu);
  };
}
