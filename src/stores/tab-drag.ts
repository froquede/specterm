import { createSignal } from "solid-js";

// Shared state for pointer-driven tab drag-and-reorder (see
// src/stores/pane-drag.ts for the pane equivalent). Tabs are a flat list, so
// there's no split-tree edge math here — just "insert before/after this
// other tab", or "fold into it" when released on its middle.

export const [draggingTabId, setDraggingTabId] = createSignal<string | null>(
  null
);
export const [tabDropTarget, setTabDropTarget] = createSignal<{
  tabId: string;
  before: boolean;
  // Over the chip's middle rather than one of its ends: the release merges the
  // dragged tab into this one instead of reordering (TabBar's reorderBand).
  merge: boolean;
} | null>(null);
