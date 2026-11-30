import { Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { PaneType, PaneId } from "../types";
import type { DropEdge } from "../lib/split-tree";
import TerminalPane from "./TerminalPane";
import MarkdownPane from "./MarkdownPane";
import TextPane from "./TextPane";
import ImagePane from "./ImagePane";
import TerminalSearch from "./TerminalSearch";
import DiagramOverlay from "./DiagramOverlay";
import { searchPaneId } from "../stores/terminal-search";
import {
  paneAttention,
  paneAttentionMessage,
  attentionTitle,
} from "../stores/attention";
import {
  draggingPaneId,
  setDraggingPaneId,
  dropTarget,
  setDropTarget,
  dropTabId,
  setDropTabId,
  dropNewTab,
  setDropNewTab,
  computeDropEdge,
  isRootEdgeDrop,
  hoverChipDuringPaneDrag,
  isOwnTabOfDraggedPane,
  endPaneDragTabs,
} from "../stores/pane-drag";
import { tearingOff, trackTearOff, endTearOff } from "../stores/tear-off";
import {
  IconX,
  IconPaneZoom,
  IconPaneUnzoom,
  IconPaneCollapseV,
  IconPaneCollapseH,
  IconPaneHide,
  IconPaneReveal,
} from "../lib/icons";
import {
  zoomedPane,
  toggleZoom,
  isCollapsed,
  toggleCollapsed,
  isHidden,
  toggleHidden,
} from "../stores/pane-view";
import { paneKind } from "../lib/pane-kinds";

interface PaneProps {
  id: PaneId;
  pane: PaneType;
  isActive: boolean;
  tabId: string;
  // Direction of the split this pane sits in; absent for a lone pane.
  axis?: "h" | "v";
  onFocus: () => void;
  onTitle?: (paneId: PaneId, title: string) => void;
  onClose?: () => void;
  onExit?: () => void;
  onOpenFile?: (path: string, mode: "split" | "tab") => void;
  onPaneContent?: (paneId: PaneId, pane: PaneType) => void;
  onDrop?: (
    sourceId: PaneId,
    targetId: PaneId,
    edge: DropEdge,
    atRoot?: boolean
  ) => void;
  onDropToTab?: (sourceId: PaneId, tabId: string) => void;
  // Released on the tab bar itself rather than on one of its chips: the pane
  // becomes a tab of its own, at the end of the bar.
  onDropToNewTab?: (sourceId: PaneId) => void;
  // Released outside the window: hand this pane off to another window (or a new
  // one), where it lands as a tab of its own.
  onTearOff?: (sourceId: PaneId) => void;
  // Right-click on the title bar: the pane's menu (lib/tab-pane-menus.ts).
  onContextMenu?: (paneId: PaneId, e: MouseEvent) => void;
}

export default function Pane(props: PaneProps) {
  // A pane's id is stable for its whole lifetime, so capture it once. Reading
  // `props.id` re-invokes a reactive getter that dereferences the backing leaf
  // node — and during teardown (a split replaces this leaf with a split
  // subtree, or the pane closes) that node is already null. Reading it then
  // threw "Cannot read properties of null (reading 'id')" from inside onCleanup,
  // which propagated through Solid's disposal and poisoned the whole reactive
  // render — freezing new tabs, splits, the sidebar toggle and resize refits.
  const paneId = props.id;
  const [termTitle, setTermTitle] = createSignal("Terminal");
  const [hasTermTitle, setHasTermTitle] = createSignal(false);
  const descriptor = () => paneKind(props.pane.kind);

  // New content of another kind (tabs.setPaneContent) names itself afresh: the
  // name the old content reported no longer describes the pane.
  createEffect(
    on(
      () => props.pane.kind,
      () => setHasTermTitle(false),
      { defer: true }
    )
  );

  // Focus moving to this pane hands it the tab's name: only a tab's focused
  // pane sets the tab title (tabs.updatePaneTitle), so without this the tab
  // would keep the previous pane's name until this program next retitled.
  createEffect(
    on(
      () => props.isActive,
      (active) => {
        if (active && hasTermTitle()) reportTitle(termTitle());
      },
      { defer: true }
    )
  );

  // Label shown in the title-bar: the shell-reported title for terminals, the
  // file name for markdown and text panes.
  const label = () => {
    if (
      props.pane.kind === "markdown" ||
      props.pane.kind === "text" ||
      props.pane.kind === "image"
    ) {
      const { kind, filePath } = props.pane as PaneType & {
        kind: "markdown" | "text" | "image";
      };
      const fallback = kind === "markdown" ? "Markdown" : kind === "image" ? "Image" : "Text";
      return filePath.split(/[\\/]/).pop() || fallback;
    }
    const described = descriptor();
    if (described) {
      return hasTermTitle() ? termTitle() : described.title(paneId, props.pane);
    }
    return termTitle();
  };

  // Where the last press on the title-bar started, so a release that ends a
  // drag doesn't also count as a click on a folded pane's bar.
  let barDownAt = { x: 0, y: 0 };

  // Pointer-driven drag from the title-bar. We don't preventDefault so the
  // compatibility mousedown still bubbles to the pane root and focuses it;
  // the bar is user-select:none in CSS so no text selection starts.
  //
  // The gesture listens on the window, not on the bar, and reads its handlers
  // once, here: holding the pane over another tab's chip brings that tab to the
  // front (stores/pane-drag.ts), which unmounts this pane — bar, listeners and
  // all — while the button is still down. The pointer capture still helps
  // while the bar exists; the browser drops it when the bar goes away, and the
  // window listeners carry on from there.
  function onBarPointerDown(e: PointerEvent) {
    // A right press opens the menu; it must not also pick the pane up, or the
    // release that follows would be read as a drop.
    if (e.button === 2) return;
    barDownAt = { x: e.clientX, y: e.clientY };
    const bar = e.currentTarget as HTMLElement;
    bar.setPointerCapture(e.pointerId);
    setDraggingPaneId(paneId);
    const { onDrop, onDropToTab, onDropToNewTab, onTearOff } = props;

    function onMove(ev: PointerEvent) {
      // Dragged clear of the window: nothing in here can be a drop target any
      // more, and releasing means "move this pane out". The host is told as we
      // go, so the window under the cursor can show what is heading its way.
      if (trackTearOff(ev)) {
        setDropTarget(null);
        setDropTabId(null);
        setDropNewTab(false);
        hoverChipDuringPaneDrag(null);
        return;
      }
      // Overlays are pointer-events:none, so this resolves to the pane under
      // the cursor, whose ancestor carries data-pane-id.
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      // Over a tab-chip? The drop detaches this pane into that tab. This wins
      // over pane-edge targeting, so clear the pane drop indicator too.
      const tabEl = el?.closest<HTMLElement>("[data-tab-id]");
      const overTabId = tabEl?.getAttribute("data-tab-id");
      hoverChipDuringPaneDrag(overTabId ?? null);
      if (overTabId) {
        setDropTarget(null);
        setDropNewTab(false);
        setDropTabId(overTabId);
        return;
      }
      setDropTabId(null);
      // Over the tab bar but not over a chip — the empty stretch past the last
      // tab, the "+" button, the window-drag region. Releasing there means "make
      // this a tab of its own".
      if (el?.closest(".tab-bar")) {
        setDropTarget(null);
        setDropNewTab(true);
        return;
      }
      setDropNewTab(false);
      const paneEl = el?.closest<HTMLElement>("[data-pane-id]");
      const targetId = paneEl?.getAttribute("data-pane-id");
      if (!paneEl || !targetId || targetId === paneId) {
        setDropTarget(null);
        return;
      }
      const edge = computeDropEdge(
        ev.clientX,
        ev.clientY,
        paneEl.getBoundingClientRect()
      );
      // A drop in the thin outer strip of the workspace becomes a full
      // column/row at the layout root rather than a split of just this pane.
      const atRoot =
        edge !== "center" && isRootEdgeDrop(paneEl, edge, ev.clientX, ev.clientY);
      setDropTarget({ paneId: targetId, edge, root: atRoot });
    }

    function finish() {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKey, true);
      setDraggingPaneId(null);
      setDropTarget(null);
      setDropTabId(null);
      setDropNewTab(false);
      endTearOff();
    }

    function onUp() {
      const dt = dropTarget();
      const tabId = dropTabId();
      const newTab = dropNewTab();
      const tearOff = tearingOff();
      finish();
      // Released on the chip of the tab the pane is still in — reachable once
      // a hold has switched away from it — is a drop back where it came from:
      // nothing moves, and the tab it came from comes back to the front.
      const ownTab = !!tabId && isOwnTabOfDraggedPane(paneId, tabId);
      const dropped = tearOff || (!!tabId && !ownTab) || newTab || !!dt;
      endPaneDragTabs(!dropped);
      if (tearOff) onTearOff?.(paneId);
      else if (tabId && !ownTab) onDropToTab?.(paneId, tabId);
      else if (newTab) onDropToNewTab?.(paneId);
      else if (dt) onDrop?.(paneId, dt.paneId, dt.edge, dt.root);
    }

    function onCancel() {
      finish();
      endPaneDragTabs(true);
    }

    // Escape calls the drag off, wherever the pointer is. Taken on the way
    // down so the focused terminal never sees it.
    function onKey(ev: KeyboardEvent) {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      onCancel();
    }

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKey, true);
  }

  // A memo, so it only notifies when the answer changes: `props.tabId` is read
  // through the tab object, which every focus change replaces, and a plain
  // accessor would redraw the button's icon under a press — the press then
  // lands on a node that is gone and the click never fires.
  const zoomed = createMemo(() => zoomedPane(props.tabId) === paneId);
  // Zoomed, the pane is alone on screen and folding it would leave a bar.
  const collapsed = () => isCollapsed(paneId) && !zoomed();
  const hidden = () => isHidden(paneId);

  // What the pane tells its tab it is called. A hidden pane says only that, so
  // the tab and the window title don't give away what it is hiding.
  function reportTitle(title: string) {
    props.onTitle?.(paneId, hidden() ? "Hidden" : title);
  }
  createEffect(
    on(
      hidden,
      () => {
        if (props.isActive && hasTermTitle()) reportTitle(termTitle());
      },
      { defer: true }
    )
  );

  // The view buttons. Everything that changes is passed as an accessor and read
  // inside the button's own bindings, so a change redraws the part it touches
  // rather than rebuilding the button.
  function viewButton(
    title: () => string,
    icon: () => any,
    run: () => void,
    on: () => boolean = () => false
  ) {
    return (
      <button
        class={`pane-view-btn ${on() ? "pane-view-btn-on" : ""}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          run();
        }}
        title={title()}
        aria-label={title()}
      >
        {icon()}
      </button>
    );
  }

  const isDropHere = () =>
    draggingPaneId() !== null &&
    draggingPaneId() !== paneId &&
    dropTarget()?.paneId === paneId &&
    !dropTarget()?.root;

  return (
    <div
      // Folded into `class` rather than a separate `classList`: the two write the
      // same attribute, and this template is reactive, so a re-render for any
      // other reason would wipe a classList-applied token until its own effect
      // caught up.
      class={`pane ${props.isActive ? "pane-active" : ""} pane-${props.pane.kind} ${draggingPaneId() === paneId && tearingOff() ? "tearing-off" : ""} ${collapsed() ? `pane-collapsed pane-collapsed-${props.axis ?? "v"}` : ""} ${hidden() ? "pane-hidden" : ""}`}
      data-pane-id={paneId}
      // A folded pane takes focus when its bar is clicked open, not on the
      // press: a press that starts a drag would otherwise unfold it.
      onMouseDown={() => {
        if (!collapsed()) props.onFocus();
      }}
      style={{ width: "100%", height: "100%", position: "relative" }}
    >
      <div
        class="pane-titlebar"
        title={
          collapsed()
            ? "Click to expand, drag to move"
            : props.axis || zoomed()
              ? zoomed()
                ? "Double-click to restore layout, drag to move"
                : "Double-click to focus, drag to move"
              : "Drag to move / swap pane"
        }
        onPointerDown={onBarPointerDown}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onContextMenu?.(paneId, e);
        }}
        // Same as the focus button: the pane takes the workspace and a second
        // double-click puts the layout back as it was (zoom leaves the split
        // ratios alone, see stores/pane-view.ts). The view buttons stop the
        // press, so a quick double press on one of them never reaches here.
        onDblClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          const moved =
            Math.abs(e.clientX - barDownAt.x) + Math.abs(e.clientY - barDownAt.y);
          if (moved >= 4 || !(props.axis || zoomed())) return;
          toggleZoom(props.tabId, paneId);
          props.onFocus();
        }}
        // A folded pane is just its bar, so a click anywhere on it unfolds it.
        // A drag still moves it: a click is a press and release in one place.
        onClick={(e) => {
          const moved =
            Math.abs(e.clientX - barDownAt.x) + Math.abs(e.clientY - barDownAt.y);
          if (collapsed() && moved < 4) {
            toggleCollapsed(paneId);
            props.onFocus();
          }
        }}
      >
        <span class="pane-grip">
          {/* Drawn here rather than taken from Lucide: its grip puts the dots
              7 units apart on a 24-unit grid, which lands them between pixels
              at any size this bar can hold, so the six dots render at
              different weights. These sit on whole pixels at 1x. */}
          <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" aria-hidden="true">
            <circle cx="1" cy="1" r="1" />
            <circle cx="5" cy="1" r="1" />
            <circle cx="1" cy="5" r="1" />
            <circle cx="5" cy="5" r="1" />
            <circle cx="1" cy="9" r="1" />
            <circle cx="5" cy="9" r="1" />
          </svg>
        </span>
        {/* Which pane in a split is the one waiting. The tab chip only says
            that something in the tab is; this says where. */}
        <Show when={paneAttention(paneId)} keyed>
          {(kind) => (
            <span
              class="pane-attention"
              data-kind={kind}
              title={attentionTitle(kind, paneAttentionMessage(paneId))}
            />
          )}
        </Show>
        <span class="pane-title">{hidden() ? "Hidden" : label()}</span>
        {viewButton(
          () => (hidden() ? "Show pane content" : "Hide pane content"),
          () =>
            hidden() ? (
              <IconPaneReveal size={12} stroke-width={2} />
            ) : (
              <IconPaneHide size={12} stroke-width={2} />
            ),
          () => toggleHidden(paneId),
          hidden
        )}
        <Show when={props.axis && !collapsed()}>
          {viewButton(
            () => "Collapse pane",
            () =>
              props.axis === "h" ? (
                <IconPaneCollapseH size={12} stroke-width={2} />
              ) : (
                <IconPaneCollapseV size={12} stroke-width={2} />
              ),
            () => toggleCollapsed(paneId)
          )}
        </Show>
        <Show when={props.axis || zoomed()}>
          {viewButton(
            () => (zoomed() ? "Restore layout" : "Focus pane"),
            () =>
              zoomed() ? (
                <IconPaneUnzoom size={12} stroke-width={2} />
              ) : (
                <IconPaneZoom size={12} stroke-width={2} />
              ),
            () => toggleZoom(props.tabId, paneId),
            zoomed
          )}
        </Show>
        <button
          class="pane-close-btn"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            props.onClose?.();
          }}
          title="Close pane"
          aria-label="Close pane"
        >
          <IconX size={12} stroke-width={2} />
        </button>
      </div>
      <div class="pane-content">
        <Show when={props.pane.kind === "terminal"}>
          <TerminalPane
            paneId={paneId}
            cwd={
              props.pane.kind === "terminal"
                ? (props.pane as PaneType & { kind: "terminal" }).cwd
                : undefined
            }
            onTitle={(t) => {
              setTermTitle(t);
              setHasTermTitle(true);
              reportTitle(t);
            }}
            onExit={props.onExit}
            onOpenFile={props.onOpenFile}
          />
        </Show>
        <Show when={props.pane.kind === "markdown" ? (props.pane as PaneType & { kind: "markdown" }).filePath : null} keyed>
          {(filePath) => <MarkdownPane filePath={filePath} isActive={props.isActive} onOpenFile={props.onOpenFile} />}
        </Show>
        <Show when={props.pane.kind === "text" ? (props.pane as PaneType & { kind: "text" }).filePath : null} keyed>
          {(filePath) => <TextPane filePath={filePath} isActive={props.isActive} />}
        </Show>
        <Show when={props.pane.kind === "image" ? (props.pane as PaneType & { kind: "image" }).filePath : null} keyed>
          {(filePath) => <ImagePane filePath={filePath} />}
        </Show>
        {/* A kind described in lib/pane-kinds.ts draws itself. Keyed on the
            descriptor, so new content of the same kind updates in place and a
            different kind replaces the view. */}
        <Show when={descriptor()} keyed>
          {(described) => (
            <Dynamic
              component={described.mount}
              paneId={paneId}
              pane={props.pane}
              isActive={props.isActive}
              onFocus={props.onFocus}
              onContent={(pane: PaneType) => props.onPaneContent?.(paneId, pane)}
              onTitle={(t: string) => {
                const name = t || described.title(paneId, props.pane);
                setTermTitle(name);
                setHasTermTitle(true);
                reportTitle(name);
              }}
            />
          )}
        </Show>
        <Show when={props.pane.kind === "terminal" && searchPaneId() === paneId}>
          <TerminalSearch paneId={paneId} />
        </Show>
        {/* A mermaid block that went past in this pane's output, drawn over it.
            Mounted for every terminal pane and empty until one is opened — the
            component is a few hundred bytes and mermaid itself is behind a lazy
            import, so an idle pane pays nothing for it. */}
        <Show when={props.pane.kind === "terminal"}>
          <DiagramOverlay paneId={paneId} />
        </Show>
      </div>
      {/* Stands in for the content, which is out of layout meanwhile: the
          program keeps running and keeps its size, it just can't be read. */}
      <Show when={hidden() && !collapsed()}>
        <div class="pane-privacy-cover" onClick={() => toggleHidden(paneId)}>
          <IconPaneHide size={22} stroke-width={1.75} />
          <span>Content hidden</span>
          <span class="pane-privacy-hint">Click to show</span>
        </div>
      </Show>
      <Show when={isDropHere()}>
        <div class={`drop-indicator drop-indicator-${dropTarget()!.edge}`} />
      </Show>
    </div>
  );
}
