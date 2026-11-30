// The one context menu and the one picker a window shows at a time.
//
// Held here rather than in the component that was right-clicked, because the
// things that open them are scattered: a tab chip, a pane's title bar, and a
// keymap row that runs with no component under it at all ("Move pane to tab…"
// from the keyboard). Each just says what to show; ContextMenuHost, mounted
// once in App, draws it. Opening either closes the other: a picker is what a
// menu item opens, and the menu has done its job by then.
import { createSignal } from "solid-js";

export interface MenuAction {
  // Stable name for the action, written to the item's data-action so tests and
  // styles can find it without matching on a label that may change.
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  // A keymap row id. When that row has a chord, the item prints it, so the menu
  // teaches the shortcut without anyone reading the docs.
  binding?: string;
}

export type MenuEntry = MenuAction | { separator: true };

export const isSeparator = (e: MenuEntry): e is { separator: true } =>
  "separator" in e;

export interface MenuRequest {
  // Viewport coordinates of the pointer that opened it.
  x: number;
  y: number;
  items: MenuEntry[];
  // What the menu is about, for screen readers.
  label?: string;
}

export interface PickerOption {
  id: string;
  label: string;
  // Shown dimmed beside the label (a tab's pane count).
  detail?: string;
}

export interface PickerRequest {
  title: string;
  options: PickerOption[];
  onPick: (id: string) => void;
  // Shown instead of the list when there is nothing to pick from.
  empty?: string;
  // Where to open: at the pointer when a menu item opened it, centred near the
  // top of the window when a shortcut did.
  x?: number;
  y?: number;
}

const [contextMenu, setContextMenu] = createSignal<MenuRequest | null>(null);
const [picker, setPicker] = createSignal<PickerRequest | null>(null);

export { contextMenu, picker };

export function openContextMenu(req: MenuRequest) {
  setPicker(null);
  setContextMenu(req);
}

export function closeContextMenu() {
  setContextMenu(null);
}

export function openPicker(req: PickerRequest) {
  setContextMenu(null);
  setPicker(req);
}

export function closePicker() {
  setPicker(null);
}
