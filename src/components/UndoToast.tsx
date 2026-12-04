import { Show } from "solid-js";
import { Portal } from "solid-js/web";
import { tabBarEdge } from "../stores/settings";
import { IconInfo } from "../lib/icons";
import {
  dismissUndoToast,
  pauseUndoToast,
  resumeUndoToast,
  runUndo,
  undoToast,
} from "../stores/undo-toast";

// "Pane moved to <tab> · Undo", for a few seconds after a move between tabs
// (stores/undo-toast.ts). It sits at the bottom centre of the window, away from
// the tab bar a drag has just been aimed at, and above the bar when the bar is
// at the bottom. Undo greys out the moment it can no longer put things back —
// a pane involved was closed, say — rather than waiting to be clicked to fail.
export default function UndoToast() {
  return (
    <Show when={undoToast()} keyed>
      {(t) => (
        <Portal>
          <div
            class="undo-toast"
            classList={{ "is-above-bar": tabBarEdge() === "bottom" }}
            role="status"
            aria-live="polite"
            onMouseEnter={pauseUndoToast}
            onMouseLeave={resumeUndoToast}
            onKeyDown={(e) => {
              if (e.key === "Escape") dismissUndoToast();
            }}
          >
            <span class="undo-toast-icon">
              <IconInfo size={14} stroke-width={1.75} />
            </span>
            <span class="undo-toast-message">{t.message}</span>
            <Show when={t.canUndo}>
              {(canUndo) => (
                <button
                  class="undo-toast-action"
                  disabled={!canUndo()()}
                  title={canUndo()() ? "Put it back" : "Something it moved is gone"}
                  onClick={runUndo}
                >
                  Undo
                </button>
              )}
            </Show>
          </div>
        </Portal>
      )}
    </Show>
  );
}
