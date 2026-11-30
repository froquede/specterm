// Clicking a path or a link in terminal output puts it on the clipboard.
//
// The path you want is almost never the thing you can grab: it sits inside a
// stack trace, an `ls` listing or a sentence an agent wrote, and getting it out
// meant dragging across a monospace grid without catching the space before it
// or the period after. So paths get the treatment URLs had — hover underlines
// them, a click copies.
//
// Copy, not open, because copy is what the click is nearly always for: the path
// goes into the next command, into a message, into an editor. Ctrl/⌘+click is
// the modifier every browser already uses for "do the other thing", and here it
// opens: a URL in the browser, a file Specterm can display in a pane beside
// this one, anything else in whatever application the OS gives it, and a
// directory in the file manager. Ctrl/⌘+Shift+click is "show me where it is":
// a URL still goes to the browser, and a path is revealed selected in its
// folder, whatever kind of file it is.
//
// # Hyperlinks a program wrapped in OSC 8
//
// Claude Code prints its links as OSC 8 hyperlinks: the URL travels in an
// escape sequence and the row may show only a label. xterm activates those on
// its own, and its default handler asks `confirm("…could potentially be
// dangerous")` and then opens a window — after this layer had already acted on
// the same click, so the link opened first and the warning came second. The
// layer takes those clicks over (see installLinkLayer), so an OSC 8 link
// behaves exactly like one matched in the text, and a click this layer already
// handled is not handled twice.
//
// # Why this doesn't use xterm's linkifier
//
// xterm has a link-provider API, and it was the obvious way to do this. It
// caches provider replies per *line number* and only invalidates them when the
// pointer moves to a different line, or when a render touches a line it already
// found a link on (Linkifier._handleHover / _handleNewLink). A pane where a
// program redraws the same rows in place — which is every TUI, and Claude Code
// most of all — breaks both assumptions: rest the pointer on a row with no link
// in it, let the program redraw that row, and the cached "nothing here" answers
// for whatever is drawn there next. The link never appears until the pointer
// crosses onto another row.
//
// That is the pane this feature exists for, so hovering and clicking are done
// here instead: hover is recomputed from the buffer whenever the pointer moves
// to a new cell *or the pane redraws*, which is the invalidation the cache is
// missing. Matching itself is lib/path-links.ts, and finding the line a cell
// belongs to (a path the terminal or the program wrapped onto two rows) is
// lib/link-target.ts; both stay DOM-free so the guessing can be tested
// directly.

import type { IBufferRange, ILinkHandler, Terminal } from "@xterm/xterm";
import { lineSuffixOf, opensInSpecterm, resolveMatchedPath } from "./path-links";
import { targetAt, type HoverTarget } from "./link-target";
import { homeDir, locatePath, type LocateContext } from "./path-locate";
import { clipboardWriteText } from "./pty";
import { getBackend } from "../backends";
import { os } from "./platform";

// Ceiling on how often a redraw or a scroll can make the layer re-read the
// hovered line. A busy TUI renders far faster than a hand can move.
const REFRESH_THROTTLE_MS = 80;

function sameTarget(a: HoverTarget | null, b: HoverTarget | null): boolean {
  if (!a || !b) return a === b;
  if (a.text !== b.text || a.segments.length !== b.segments.length) return false;
  return a.segments.every((s, i) => {
    const o = b.segments[i];
    return s.y === o.y && s.x0 === o.x0 && s.x1 === o.x1;
  });
}

/**
 * The OSC 8 handler for a terminal with no link layer attached. `null` would
 * bring back xterm's default — the "could potentially be dangerous" confirm
 * and a window.open — so it is replaced by one that does nothing instead.
 */
export const INERT_LINK_HANDLER: ILinkHandler = { activate: () => {} };

// Panes with a live link layer, so the selection bridge can ask this one
// question about a click it is holding: was it aimed at a link?
const layers = new WeakMap<HTMLElement, (event: MouseEvent) => boolean>();

/**
 * Copy the link under a click, if there is one. Returns whether it did.
 *
 * The way in for lib/mouse-selection, which swallows presses in a pane whose
 * program has grabbed the mouse (Claude Code, vim, htop) and replays them as a
 * click — a release this layer's own listener never sees, since that bridge
 * stops the event at the window before it reaches the pane. The click is still
 * forwarded to the program afterwards; copying is in addition to it, not
 * instead of it.
 */
export function activateLinkAt(container: HTMLElement, event: MouseEvent): boolean {
  return layers.get(container)?.(event) ?? false;
}

/**
 * Make paths and URLs in `term` hoverable and clickable inside `container`.
 *
 * Returns a teardown, because the container is what a split or a cross-tab drag
 * replaces — the layer is re-installed on every attach, alongside the selection
 * and paste bridges.
 */
export function installLinkLayer(
  term: Terminal,
  container: HTMLElement,
  opts: {
    // The pane's working directory, read at click time. A relative path in
    // output only means something relative to where the shell currently is.
    cwd: () => string;
    // The pane's Claude Code session id, when it has one — where a relative
    // path an agent printed can be traced back to the full one it wrote.
    sessionId: () => string | undefined;
    // Open a file in a pane of this window, split off the active one.
    openFile: (path: string) => void;
  }
): () => void {
  const found = term.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!found) return () => {};
  // Re-bound with a non-nullable type: the geometry helpers below all close
  // over it, and a closure doesn't carry the null check with it.
  const screen: HTMLElement = found;

  // The underline is drawn here rather than by the renderer: the WebGL renderer
  // owns its canvas, and this is one absolutely-positioned box per row of the
  // hovered span, over the top of it.
  const overlay = document.createElement("div");
  overlay.className = "term-link-overlay";
  screen.appendChild(overlay);

  let pointer: { x: number; y: number } | null = null;
  // The cell the pointer was last seen over. Mousemove fires per pixel, and the
  // answer can only change when the cell does — a redraw under a still pointer
  // is scheduleRefresh's job, not this one's.
  let pointerCell: { col: number; row: number } | null = null;
  let target: HoverTarget | null = null;
  let pressed: { col: number; row: number; target: HoverTarget } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRefresh = 0;

  /** Cell size, read from the screen element so a font or zoom change is free. */
  function cellSize(): { cw: number; ch: number; rect: DOMRect } {
    const rect = screen.getBoundingClientRect();
    return { cw: rect.width / term.cols, ch: rect.height / term.rows, rect };
  }

  /** Buffer coordinates under a pointer position, or null when outside. */
  function cellAt(clientX: number, clientY: number): { col: number; row: number } | null {
    const { cw, ch, rect } = cellSize();
    if (!cw || !ch) return null;
    const col = Math.floor((clientX - rect.left) / cw);
    const viewRow = Math.floor((clientY - rect.top) / ch);
    if (col < 0 || col >= term.cols || viewRow < 0 || viewRow >= term.rows) return null;
    return { col, row: term.buffer.active.viewportY + viewRow };
  }

  function draw(): void {
    overlay.textContent = "";
    screen.style.cursor = target ? "pointer" : "";
    if (!target) return;
    const { cw, ch } = cellSize();
    const viewportY = term.buffer.active.viewportY;
    for (const segment of target.segments) {
      const row = segment.y - viewportY;
      if (row < 0 || row >= term.rows) continue;
      const mark = document.createElement("div");
      mark.className = "term-link-underline";
      mark.style.left = `${segment.x0 * cw}px`;
      mark.style.top = `${row * ch}px`;
      mark.style.width = `${(segment.x1 - segment.x0 + 1) * cw}px`;
      mark.style.height = `${ch}px`;
      overlay.appendChild(mark);
    }
  }

  function refresh(): void {
    lastRefresh = Date.now();
    const next = (() => {
      if (!pointer) return null;
      const cell = cellAt(pointer.x, pointer.y);
      return cell ? targetAt(term, cell.col, cell.row) : null;
    })();
    if (sameTarget(next, target)) {
      // Same link, but the pane may have scrolled under it — the underline is
      // positioned in viewport rows, so it still has to be redrawn.
      if (target) draw();
      return;
    }
    target = next;
    draw();
  }

  // A redraw and a scroll both change what is under a motionless pointer, so
  // both have to re-ask — that re-ask is the whole reason this layer exists.
  // They also arrive many times a second from a TUI, and each one walks the
  // hovered line cell by cell, so they are throttled to one pass every
  // REFRESH_THROTTLE_MS. A link appearing under a still pointer a frame or two
  // late is invisible; the pointer's own moves are never throttled.
  function scheduleRefresh(): void {
    // Nothing hovered and nothing drawn: a pane printing output with the
    // pointer elsewhere has no question to re-ask, so it arms no timer.
    if (timer !== undefined || (!pointer && !target)) return;
    const wait = Math.max(0, REFRESH_THROTTLE_MS - (Date.now() - lastRefresh));
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, wait);
  }

  const onMove = (event: MouseEvent) => {
    // Synthetic events are the selection bridge replaying a press it held back
    // (lib/mouse-selection); the real one already came through here.
    if (!event.isTrusted) return;
    pointer = { x: event.clientX, y: event.clientY };
    const cell = cellAt(event.clientX, event.clientY);
    if (cell && pointerCell && cell.col === pointerCell.col && cell.row === pointerCell.row) {
      return;
    }
    pointerCell = cell;
    refresh();
  };

  const onLeave = () => {
    pointer = null;
    pointerCell = null;
    pressed = null;
    if (target) {
      target = null;
      draw();
    }
  };

  const onDown = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0) return;
    pointer = { x: event.clientX, y: event.clientY };
    refresh();
    const cell = cellAt(event.clientX, event.clientY);
    pressed = cell && target ? { ...cell, target } : null;
  };

  const onUp = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0) return;
    const started = pressed;
    pressed = null;
    if (!started) return;
    // Released somewhere else: that was a drag to select, not a click.
    const cell = cellAt(event.clientX, event.clientY);
    if (!cell || cell.col !== started.col || cell.row !== started.row) return;
    activate(event, started.target);
  };

  /** Copy (or open) whatever is under this event's pointer. */
  function activateAt(event: MouseEvent): boolean {
    pressed = null;
    pointer = { x: event.clientX, y: event.clientY };
    const cell = cellAt(event.clientX, event.clientY);
    const hit = cell ? targetAt(term, cell.col, cell.row) : null;
    if (!hit) return false;
    activate(event, hit);
    return true;
  }
  layers.set(container, activateAt);

  // Set while this layer is acting on a click, for the rest of the task the
  // click is dispatched in. xterm's own link handling sees the same click
  // afterwards — the same event in a plain pane, the selection bridge's replay
  // of it in one whose program owns the mouse; either way synchronously, after
  // this layer — and must not act on it a second time. A timeout, not a
  // microtask: microtasks run between the listeners of a single dispatch.
  let handledThisTask = false;
  let handledTimer: ReturnType<typeof setTimeout> | undefined;

  function activate(event: MouseEvent, hit: HoverTarget): void {
    handledThisTask = true;
    clearTimeout(handledTimer);
    handledTimer = setTimeout(() => {
      handledThisTask = false;
    }, 0);
    routeClick(event, hit, opts);
  }

  // An OSC 8 hyperlink whose row shows a label rather than the URL is
  // something only xterm knows is there, so its click arrives here — with the
  // URL — and is routed the same way a matched link is.
  //
  // xterm's default handler asked before opening; this one doesn't, so a
  // label link names where it goes while hovered instead. Ctrl/⌘+click on
  // "the docs" must not open a URL nobody was shown.
  term.options.linkHandler = {
    // file:// links are let through to be treated as the path they name;
    // routeClick decides what may be opened.
    allowNonHttpProtocols: true,
    activate: (event, uri) => {
      hideLinkTip();
      if (handledThisTask) return;
      const hit = oscTarget(uri);
      if (hit) routeClick(event, hit, opts);
    },
    hover: (event, uri, range) => {
      if (linkLabel(term, range).trim() !== uri) showLinkTip(event, uri);
    },
    leave: () => hideLinkTip(),
  };

  // Capture phase, so these run before the selection bridge decides what to do
  // with the same press.
  container.addEventListener("mousemove", onMove, true);
  container.addEventListener("mousedown", onDown, true);
  container.addEventListener("mouseup", onUp, true);
  container.addEventListener("mouseleave", onLeave, true);

  const onRender = term.onRender(scheduleRefresh);
  const onScroll = term.onScroll(scheduleRefresh);
  const onResize = term.onResize(scheduleRefresh);

  return () => {
    if (layers.get(container) === activateAt) layers.delete(container);
    container.removeEventListener("mousemove", onMove, true);
    container.removeEventListener("mousedown", onDown, true);
    container.removeEventListener("mouseup", onUp, true);
    container.removeEventListener("mouseleave", onLeave, true);
    onRender.dispose();
    onScroll.dispose();
    onResize.dispose();
    clearTimeout(timer);
    clearTimeout(handledTimer);
    term.options.linkHandler = INERT_LINK_HANDLER;
    hideLinkTip();
    overlay.remove();
    screen.style.cursor = "";
  };
}

/**
 * Copy what was clicked, and say so.
 *
 * The selection is cleared first: the click has usually just placed an empty
 * one, and leaving it behind means the next ⌘C reads that instead of what we
 * put on the clipboard.
 */
export async function copyTerminalLink(event: MouseEvent, text: string): Promise<void> {
  window.getSelection()?.removeAllRanges();
  await clipboardWriteText(text);
  flash(event, `Copied ${forFlash(text)}`);
}

type LinkOpts = {
  cwd: () => string;
  sessionId: () => string | undefined;
  openFile: (path: string) => void;
};

function locateContext(opts: LinkOpts): LocateContext {
  return { cwd: opts.cwd(), sessionId: opts.sessionId(), windows: os === "windows" };
}

/**
 * Plain click: copy the link — and for a path, the full path.
 *
 * What is printed is often relative to somewhere other than where you are
 * pasting it, so the clipboard gets the absolute path it stands for (keeping a
 * compiler's `:12:5`). When it can't be found, the text goes as printed: a
 * wrong full path is worse than a partial one.
 */
async function copyTarget(event: MouseEvent, hit: HoverTarget, opts: LinkOpts): Promise<void> {
  window.getSelection()?.removeAllRanges();
  let text = hit.text;
  if (hit.kind === "path") {
    const full = await locatePath(hit.text, locateContext(opts)).catch(() => null);
    if (full) text = full + lineSuffixOf(hit.text);
  }
  await copyTerminalLink(event, text);
}

/**
 * What a click does, by its modifiers: copy, open (Ctrl/⌘), or show where it
 * is (Ctrl/⌘+Shift).
 */
function routeClick(event: MouseEvent, hit: HoverTarget, opts: LinkOpts): void {
  const modified = event.ctrlKey || event.metaKey;
  if (modified && event.shiftKey) void revealTarget(event, hit, opts);
  else if (modified) void openTarget(event, hit, opts);
  else void copyTarget(event, hit, opts);
}

/**
 * The target an OSC 8 hyperlink stands for. A `file://` URI is the path it
 * names, so it copies, opens and reveals like a path printed in the text; a
 * `file://host/…` one names a network share and is dropped.
 */
function oscTarget(uri: string): HoverTarget | null {
  if (!/^file:/i.test(uri)) return { kind: "url", text: uri, segments: [] };
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.host && url.host !== "localhost") return null;
  let p: string;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    // A stray `%` (`file:///tmp/100%`) is not an escape; the path is as printed.
    p = url.pathname;
  }
  if (os === "windows") {
    // `/C:/Users/x` → `C:\Users\x`
    p = p.replace(/^\/([A-Za-z]:)/, "$1").replace(/\//g, "\\");
  }
  return p ? { kind: "path", text: p, segments: [] } : null;
}

/** A bare `www.example.com` is a URL the moment someone clicks it. */
function withScheme(url: string): string {
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) ? url : `https://${url}`;
}

/**
 * Ctrl/⌘+click: open the thing instead of copying it.
 *
 * A URL goes to the browser. A path goes to whatever application owns its type,
 * which means it first has to become a real path — the `:12:5` a compiler
 * appended comes off, a `~` is expanded, and a relative path is looked for
 * from the pane's directory outwards. Terminal output is full of paths that were true
 * when they were printed, so a miss is reported rather than swallowed.
 */
async function openTarget(
  event: MouseEvent,
  hit: HoverTarget,
  opts: LinkOpts
): Promise<void> {
  window.getSelection()?.removeAllRanges();
  const backend = await getBackend();

  if (hit.kind === "url") {
    await openUrl(event, hit.text);
    return;
  }

  const found = await existingPath(event, hit, opts);
  if (!found) return;
  const { resolved, isDirectory } = found;

  // A file Specterm can display opens where you are looking — a pane split off
  // this one, not a new tab and certainly not a second copy of the app. The
  // pane appearing is its own confirmation, so nothing is flashed for it.
  if (!isDirectory && opensInSpecterm(resolved)) {
    opts.openFile(resolved);
    return;
  }

  // Everything else belongs to the OS: a PDF to whatever reads PDFs, a
  // directory to the file manager.
  const result = await backend.openPathInDefaultApp(resolved);
  if (result.revealed) {
    flash(event, `Shown in folder: ${forFlash(resolved)}`);
  } else if (result.ok) {
    flash(event, `Opening ${forFlash(resolved)}`);
  } else if (result.reason === "missing") {
    flash(event, `Not here any more: ${forFlash(resolved)}`, "problem");
  } else {
    flash(event, `Nothing opens ${forFlash(resolved)}`, "problem");
  }
}

/**
 * Ctrl/⌘+Shift+click: show where the thing is. A URL has no folder, so it
 * opens in the browser as Ctrl/⌘+click does. A path — file or directory — is
 * shown selected in its containing folder, never opened, so this is also the
 * safe way to reach a file the OS would run.
 */
async function revealTarget(
  event: MouseEvent,
  hit: HoverTarget,
  opts: LinkOpts
): Promise<void> {
  window.getSelection()?.removeAllRanges();
  if (hit.kind === "url") {
    await openUrl(event, hit.text);
    return;
  }
  const found = await existingPath(event, hit, opts);
  if (!found) return;
  const backend = await getBackend();
  // `false` even for a directory: revealInFileManager opens a directory into
  // itself, and what was asked for is the folder it sits in.
  await backend.revealInFileManager(found.resolved, false);
  flash(event, `Shown in folder: ${forFlash(found.resolved)}`);
}

/** Hand a URL to the browser, or say why it wasn't. */
async function openUrl(event: MouseEvent, text: string): Promise<void> {
  const url = withScheme(text);
  // The host only hands web and mail links to the OS (see open-external in
  // electron/main.cjs); saying "Opening" for a file:// or ssh:// it drops
  // would be a lie.
  if (!/^(https?|mailto):/i.test(url)) {
    flash(event, `Won't open ${forFlash(text)}`, "problem");
    return;
  }
  const backend = await getBackend();
  await backend.openExternal(url);
  flash(event, `Opening ${forFlash(text)}`);
}

/**
 * The real path a clicked path stands for, when it is there to act on. Every
 * way it isn't is flashed, and answers null.
 */
async function existingPath(
  event: MouseEvent,
  hit: HoverTarget,
  opts: LinkOpts
): Promise<{ resolved: string; isDirectory: boolean } | null> {
  // Looked for, not just joined onto the pane's directory (lib/path-locate.ts).
  // Not found anywhere, the plain join is what gets reported missing.
  const ctx = locateContext(opts);
  const resolved =
    (await locatePath(hit.text, ctx).catch(() => null)) ??
    resolveMatchedPath(hit.text, { cwd: ctx.cwd, home: await homeDir(), windows: ctx.windows });
  if (!resolved) {
    flash(event, `Nowhere to look for ${forFlash(hit.text)}`, "problem");
    return null;
  }

  // Not even stat'd: on Windows that alone connects to the host (see
  // isNetworkSharePath in electron/main.cjs).
  if (os === "windows" && /^[\\/]{2}/.test(resolved)) {
    flash(event, `Won't open a network path: ${forFlash(resolved)}`, "problem");
    return null;
  }

  const backend = await getBackend();
  const stat = await backend.statPath(resolved);
  if (!stat.exists) {
    flash(event, `Not here any more: ${forFlash(resolved)}`, "problem");
    return null;
  }
  return { resolved, isDirectory: stat.isDirectory };
}

/** The text an OSC 8 link's cells show, row by row. */
function linkLabel(term: Terminal, range: IBufferRange): string {
  const buffer = term.buffer.active;
  let text = "";
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = buffer.getLine(y - 1);
    if (!line) continue;
    const from = y === range.start.y ? range.start.x - 1 : 0;
    const to = y === range.end.y ? range.end.x : undefined;
    text += line.translateToString(true, from, to);
  }
  return text;
}

// Where a hovered OSC 8 label link goes. Like the flash, it lives on <body> at
// the pointer so the pane's clipping can't cut it, and it shows the whole URI
// (ellipsised at the end, so the host is always visible): it is the only place
// the real target is shown before a click acts on it.
let linkTip: HTMLElement | null = null;

function showLinkTip(event: MouseEvent, uri: string): void {
  hideLinkTip();
  const el = document.createElement("div");
  el.className = "link-hover-tip";
  el.textContent = uri;
  el.style.left = `${event.clientX}px`;
  el.style.top = `${event.clientY}px`;
  document.body.appendChild(el);
  linkTip = el;
  const rect = el.getBoundingClientRect();
  const half = rect.width / 2;
  el.style.left = `${Math.min(
    Math.max(event.clientX, half + FLASH_EDGE_GAP_PX),
    Math.max(half + FLASH_EDGE_GAP_PX, window.innerWidth - half - FLASH_EDGE_GAP_PX)
  )}px`;
  // Same rule as the flash: no room above the pointer inside the pane, hang below.
  const paneTop =
    (event.target instanceof Element
      ? event.target.closest(".xterm")?.getBoundingClientRect().top
      : undefined) ?? 0;
  if (event.clientY - rect.height - FLASH_GAP_PX < paneTop) el.classList.add("is-below");
  requestAnimationFrame(() => el.classList.add("is-visible"));
}

function hideLinkTip(): void {
  linkTip?.remove();
  linkTip = null;
}

// The flash — what tells you the click landed, and what it did. It lives on
// <body> at the pointer, not inside the pane: a pane is a clipped, transformed
// box in a split tree, and a confirmation that gets cut in half by its own
// container confirms nothing.
let activeFlash: HTMLElement | null = null;
let flashHideTimer: ReturnType<typeof setTimeout> | undefined;
let flashRemoveTimer: ReturnType<typeof setTimeout> | undefined;

const FLASH_VISIBLE_MS = 900;
const FLASH_FADE_MS = 160;
// How far the flash sits from the pointer, and from the window's side edges.
const FLASH_GAP_PX = 8;
const FLASH_EDGE_GAP_PX = 8;

/**
 * Shorten a long path for the flash. The end is the part you recognise; the
 * start is what says a relative path was copied as a full one.
 */
function forFlash(text: string): string {
  return text.length > 44 ? `${text.slice(0, 14)}…${text.slice(-29)}` : text;
}

function flash(event: MouseEvent, message: string, tone?: "problem"): void {
  clearTimeout(flashHideTimer);
  clearTimeout(flashRemoveTimer);
  activeFlash?.remove();

  const el = document.createElement("div");
  el.className = "copy-flash";
  el.textContent = message;
  if (tone === "problem") el.classList.add("is-problem");
  el.style.left = `${event.clientX}px`;
  el.style.top = `${event.clientY}px`;
  document.body.appendChild(el);
  activeFlash = el;

  // Placement needs the box's own size, so it happens after the append.
  const rect = el.getBoundingClientRect();

  // Centred on the pointer, a long path can hang off either edge of the window.
  const half = rect.width / 2;
  const clamped = Math.min(
    Math.max(event.clientX, half + FLASH_EDGE_GAP_PX),
    Math.max(half + FLASH_EDGE_GAP_PX, window.innerWidth - half - FLASH_EDGE_GAP_PX)
  );
  el.style.left = `${clamped}px`;

  // Click a path on the first row of a pane and there's no room above the
  // pointer: the flash would sit on the tab bar or the title strip, reading as
  // part of the window chrome rather than as an answer to the click. When it
  // won't fit inside the pane it came from, it hangs below the pointer instead.
  const paneTop =
    (event.target instanceof Element
      ? event.target.closest(".xterm")?.getBoundingClientRect().top
      : undefined) ?? 0;
  if (event.clientY - rect.height - FLASH_GAP_PX < paneTop) {
    el.classList.add("is-below");
  }

  requestAnimationFrame(() => el.classList.add("is-visible"));
  flashHideTimer = setTimeout(() => {
    el.classList.remove("is-visible");
    flashRemoveTimer = setTimeout(() => {
      el.remove();
      if (activeFlash === el) activeFlash = null;
    }, FLASH_FADE_MS);
  }, FLASH_VISIBLE_MS);
}
