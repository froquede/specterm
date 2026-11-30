// The app's right-click menu, and the short filterable list some of its items
// open. One component for every menu, so they all place, dismiss and answer
// the keyboard the same way:
//
//   - opened at the pointer, and moved back inside the window when it would
//     spill past an edge (flipped to the other side of the pointer first, so it
//     stays next to what was clicked);
//   - closed by Escape, by a click or right-click anywhere else, and by the
//     window losing focus or changing size;
//   - arrow keys walk the items (skipping separators and disabled ones), Enter
//     or Space runs the highlighted one;
//   - an item tied to a keymap row prints that row's chord, so the menu is
//     where people learn the shortcut.
//
// The menu takes keyboard focus while it is open, so arrows and Enter go to it
// rather than to the terminal underneath, and hands it back to whatever had it
// before an item runs, so an action that moves focus itself (to a pane that
// just moved) has the last word.
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import {
  closeContextMenu,
  closePicker,
  contextMenu,
  isSeparator,
  picker,
  type MenuAction,
  type MenuEntry,
  type PickerOption,
} from "../stores/context-menu";
import { bindingLabel } from "../stores/keybindings";

const EDGE = 4;

// Where to put a box of `w`×`h` opened at (x, y): at the pointer when it fits,
// on the other side of the pointer when it doesn't, and pinned inside the
// window as the last resort.
function placeAt(x: number, y: number, w: number, h: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = x + w + EDGE > vw ? x - w : x;
  let top = y + h + EDGE > vh ? y - h : y;
  left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
  top = Math.max(EDGE, Math.min(top, vh - h - EDGE));
  return { left, top };
}

// Close on anything that means the user has moved on: the window losing focus
// (another app, another Specterm window) or changing size (the anchor moved).
function dismissOnWindowChange(close: () => void) {
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  onCleanup(() => {
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
  });
}

// Remember who had focus when a popup opened, to give it back on the way out.
function focusKeeper() {
  const previous = document.activeElement;
  return () => {
    if (previous instanceof HTMLElement && previous.isConnected) {
      previous.focus({ preventScroll: true });
    }
  };
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
  label?: string;
  // Extra classes on the menu and on each item, for callers whose tests and
  // styles already name them (the file tree's menu).
  class?: string;
  itemClass?: string;
}

export function ContextMenu(props: ContextMenuProps) {
  let el: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal({ left: props.x, top: props.y });
  const [active, setActive] = createSignal(-1);
  const restoreFocus = focusKeeper();

  const usable = (i: number) => {
    const entry = props.items[i];
    return !!entry && !isSeparator(entry) && !entry.disabled;
  };

  // The next usable item from `from` in direction `step`, wrapping. -1 if none.
  function stepFrom(from: number, step: 1 | -1): number {
    const n = props.items.length;
    for (let k = 1; k <= n; k++) {
      const i = (((from + step * k) % n) + n) % n;
      if (usable(i)) return i;
    }
    return -1;
  }

  function close() {
    restoreFocus();
    props.onClose();
  }

  function run(item: MenuAction) {
    if (item.disabled) return;
    close();
    item.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        setActive(stepFrom(active(), 1));
        break;
      case "ArrowUp":
        setActive(stepFrom(active() === -1 ? 0 : active(), -1));
        break;
      case "Home":
        setActive(stepFrom(-1, 1));
        break;
      case "End":
        setActive(stepFrom(0, -1));
        break;
      case "Enter":
      case " ": {
        const entry = props.items[active()];
        if (entry && !isSeparator(entry)) run(entry);
        break;
      }
      case "Escape":
      case "Tab":
        close();
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onMount(() => {
    if (!el) return;
    const box = el.getBoundingClientRect();
    setPos(placeAt(props.x, props.y, box.width, box.height));
    el.focus({ preventScroll: true });
  });
  dismissOnWindowChange(() => props.onClose());

  return (
    <Portal>
      <div
        class="context-menu-backdrop"
        onMouseDown={(e) => e.preventDefault()}
        onClick={close}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div
          ref={el}
          class={`context-menu ${props.class ?? ""}`}
          role="menu"
          aria-label={props.label}
          tabIndex={-1}
          style={{ left: `${pos().left}px`, top: `${pos().top}px` }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={onKeyDown}
          onMouseLeave={() => setActive(-1)}
        >
          <For each={props.items}>
            {(entry, i) =>
              isSeparator(entry) ? (
                <div class="context-menu-sep" role="separator" />
              ) : (
                <button
                  class={`context-menu-item ${props.itemClass ?? ""}`}
                  classList={{ active: active() === i() }}
                  role="menuitem"
                  data-action={entry.id}
                  disabled={entry.disabled}
                  aria-disabled={entry.disabled ? "true" : undefined}
                  tabIndex={-1}
                  onMouseEnter={() => setActive(entry.disabled ? -1 : i())}
                  onClick={() => run(entry)}
                >
                  <span class="context-menu-label">{entry.label}</span>
                  <Show when={entry.binding && bindingLabel(entry.binding)}>
                    {(chord) => <span class="context-menu-shortcut">{chord()}</span>}
                  </Show>
                </button>
              )
            }
          </For>
        </div>
      </div>
    </Portal>
  );
}

export interface PickerProps {
  title: string;
  options: PickerOption[];
  onPick: (id: string) => void;
  onClose: () => void;
  empty?: string;
  x?: number;
  y?: number;
}

// A short list to choose one thing from — the tabs a pane can move to. Typing
// filters it, arrows walk it, Enter takes the highlighted row (the first one,
// until the arrows say otherwise).
export function Picker(props: PickerProps) {
  let el: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  const [pos, setPos] = createSignal<{ left: number; top: number } | null>(null);
  const restoreFocus = focusKeeper();

  const shown = () => {
    const q = query().trim().toLowerCase();
    return q
      ? props.options.filter((o) => o.label.toLowerCase().includes(q))
      : props.options;
  };

  function close() {
    restoreFocus();
    props.onClose();
  }

  function pick(option: PickerOption | undefined) {
    if (!option) return;
    close();
    props.onPick(option.id);
  }

  function onKeyDown(e: KeyboardEvent) {
    const n = shown().length;
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        if (n) setActive((active() + 1) % n);
        break;
      case "ArrowUp":
        if (n) setActive((active() - 1 + n) % n);
        break;
      case "Enter":
        pick(shown()[active()]);
        break;
      case "Escape":
        close();
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onMount(() => {
    if (el && props.x !== undefined && props.y !== undefined) {
      const box = el.getBoundingClientRect();
      setPos(placeAt(props.x, props.y, box.width, box.height));
    }
    input?.focus({ preventScroll: true });
  });
  dismissOnWindowChange(() => props.onClose());

  return (
    <Portal>
      <div
        class="context-menu-backdrop"
        onClick={close}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div
          ref={el}
          class="picker"
          classList={{ "picker-centered": !pos() }}
          role="dialog"
          aria-label={props.title}
          style={pos() ? { left: `${pos()!.left}px`, top: `${pos()!.top}px` } : undefined}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <div class="picker-title">{props.title}</div>
          <input
            ref={input}
            class="picker-input"
            placeholder="Filter"
            spellcheck={false}
            value={query()}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <div class="picker-list" role="listbox">
            <Show
              when={shown().length > 0}
              fallback={
                <div class="picker-empty">
                  {props.options.length ? "No match" : (props.empty ?? "Nothing to pick")}
                </div>
              }
            >
              <For each={shown()}>
                {(option, i) => (
                  <button
                    class="picker-item"
                    classList={{ active: active() === i() }}
                    role="option"
                    aria-selected={active() === i()}
                    data-option={option.id}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(i())}
                    onClick={() => pick(option)}
                  >
                    <span class="picker-label">{option.label}</span>
                    <Show when={option.detail}>
                      <span class="picker-detail">{option.detail}</span>
                    </Show>
                  </button>
                )}
              </For>
            </Show>
          </div>
        </div>
      </div>
    </Portal>
  );
}

// The window's shared menu and picker (stores/context-menu.ts), drawn once in
// App. Keyed, so a new request replaces the old popup instead of reusing it
// with stale position and highlight.
export function ContextMenuHost() {
  return (
    <>
      <Show when={contextMenu()} keyed>
        {(m) => (
          <ContextMenu
            x={m.x}
            y={m.y}
            items={m.items}
            label={m.label}
            onClose={closeContextMenu}
          />
        )}
      </Show>
      <Show when={picker()} keyed>
        {(p) => (
          <Picker
            title={p.title}
            options={p.options}
            onPick={p.onPick}
            empty={p.empty}
            x={p.x}
            y={p.y}
            onClose={closePicker}
          />
        )}
      </Show>
    </>
  );
}
