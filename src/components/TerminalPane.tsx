import { onMount, onCleanup } from "solid-js";
import { attachTerminal, detachTerminal } from "../lib/terminal-registry";
import { installTerminalContextMenu } from "../lib/terminal-context-menu";

interface TerminalPaneProps {
  paneId: string;
  // Directory this pane's shell should start in — carried on the pane since the
  // split that created it (see tabs.ts). Only read on first mount: a remount
  // from a split or a cross-tab drag reuses the live terminal, which already
  // has its own cwd.
  cwd?: string;
  onTitle?: (title: string) => void;
  onExit?: () => void;
  onOpenFile?: (path: string, mode: "split" | "tab") => void;
}

export default function TerminalPane(props: TerminalPaneProps) {
  let containerRef!: HTMLDivElement;
  let removeMenu: (() => void) | undefined;

  onMount(() => {
    attachTerminal(props.paneId, containerRef, {
      initialCwd: props.cwd,
      onTitle: props.onTitle,
      onExit: props.onExit,
      onOpenFile: props.onOpenFile,
    });
    removeMenu = installTerminalContextMenu(containerRef, props.paneId);
  });

  onCleanup(() => {
    removeMenu?.();
    // Only detach (disconnect resize observer), don't destroy
    detachTerminal(props.paneId);
  });

  return (
    <div
      ref={containerRef}
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: "transparent",
      }}
    />
  );
}
