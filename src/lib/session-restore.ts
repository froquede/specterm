// Putting a resumed session back into a restored pane.
//
// When a snapshot with a `session` on it is hydrated, the pane it becomes is
// registered here. Later — once that pane has actually mounted, spawned a pty
// and its shell has drawn a prompt — the resume command is delivered.
//
// The two halves are split because they happen at very different times: panes
// are hydrated all at once at boot (or the instant a tab is reopened), while a
// pane in a background tab may not mount for minutes, if ever. A map keyed by
// pane id bridges that gap without the tab store having to hold on to anything.
//
// Whether the command is *executed* is the user's call (Settings → Session
// restore). The default types it and stops: a session id is a remembered fact,
// and by the time it's read back the session may have been deleted or the
// project moved. Typing puts the command on screen, where it can be read before
// Enter, instead of running something the user never asked for at startup.

import type { SessionMeta } from "../types";
import { sessionRestoreMode } from "../stores/settings";
import { writePty } from "./pty";
import { getBackend } from "../backends";
import { stillResumable as claudeResumable } from "./session-providers/claude";
import { stillResumable as antigravityResumable } from "./session-providers/antigravity";
import { getTerminalCwd } from "./terminal-registry";

const pending = new Map<string, SessionMeta>();

// Commands a plugin asked to open a terminal with (api.openTerminal). Unlike a
// resume, the user just clicked for this, so the restore setting doesn't apply
// and nothing is checked before it is written.
const pendingCommands = new Map<string, { command: string; run: boolean }>();

export function registerPendingCommand(paneId: string, command: string, run: boolean) {
  pendingCommands.set(paneId, { command, run });
}

export function registerPendingRestore(paneId: string, meta: SessionMeta) {
  pending.set(paneId, meta);
}

export function consumePendingRestore(paneId: string): SessionMeta | undefined {
  const meta = pending.get(paneId);
  pending.delete(paneId);
  return meta;
}

/** Drop a pane's pending restore without delivering it (the pane went away). */
export function cancelPendingRestore(paneId: string) {
  pending.delete(paneId);
  pendingCommands.delete(paneId);
}

/** Ask the provider that recorded a session whether it is still there. */
async function stillResumable(meta: SessionMeta, cwd: string): Promise<boolean> {
  if (meta.provider === "claude") return claudeResumable(meta, cwd);
  if (meta.provider === "antigravity") return antigravityResumable(meta, await getBackend());
  return false; // written by a version that knew a provider this one doesn't
}

// How long to wait after the shell's first output before writing. The command
// has to arrive after the prompt is drawn: send it earlier and the shell's line
// editor either swallows it or echoes it over the prompt it then prints. First
// output means the rc has run and the prompt is on screen; the extra beat covers
// prompt frameworks (powerlevel10k, starship) that paint asynchronously.
const AFTER_PROMPT_DELAY_MS = 250;

// Long enough for a slow rc, short enough that a shell which never says anything
// (rare, but a silent `sh` with an empty prompt exists) still gets the command
// rather than losing it forever.
const FIRST_OUTPUT_TIMEOUT_MS = 3000;

/**
 * Claim `paneId`'s pending resume command for `ptyId`.
 *
 * Returns a one-shot "the shell produced output" hook, or **null** — which is
 * the answer for every pane that wasn't restored, i.e. nearly all of them. The
 * caller wires the returned hook into its pty-output listener only when it isn't
 * null, so a normal pane's output path is exactly what it was before this
 * feature existed. Output is the hottest path in the app — every echoed
 * keystroke and every line of a build log goes through it — and this can only
 * ever matter once, so it has no business being checked there forever.
 *
 * The hook disarms itself after the first call.
 */
export function takePendingRestore(
  paneId: string,
  ptyId: number
): (() => void) | null {
  const asked = pendingCommands.get(paneId);
  if (asked) {
    pendingCommands.delete(paneId);
    return afterPrompt(() => writePty(ptyId, asked.run ? `${asked.command}\r` : asked.command));
  }

  const mode = sessionRestoreMode();
  if (mode === "off") {
    // Still consume it: leaving the entry behind would deliver the command if
    // the setting were flipped on while this pane sat in a background tab.
    consumePendingRestore(paneId);
    return null;
  }

  const meta = consumePendingRestore(paneId);
  if (!meta) return null;

  // Confirm the session is still there before putting its command on screen.
  // A recorded id is a remembered fact, and a resume command for a session that
  // has since been pruned — or that this pane's directory can't reach — looks
  // authoritative and fails the moment it's run. Nothing is written in that
  // case: the pane already has its transcript replayed above the prompt, which
  // is the part that was worth keeping.
  return afterPrompt(() => {
    void stillResumable(meta, getTerminalCwd(paneId)).then((ok) => {
      if (!ok) return;
      // "run" submits with a carriage return — the byte a real Enter sends, and
      // the one ConPTY/PowerShell needs (a bare "\n" leaves the line sitting at
      // the prompt on Windows). "type" writes the command and nothing else.
      writePty(
        ptyId,
        mode === "run" ? `${meta.resumeCommand}\r` : meta.resumeCommand
      );
    });
  });
}

// Calls `send` once, a beat after the shell's first output (its prompt), or
// after FIRST_OUTPUT_TIMEOUT_MS for a shell that never says anything. Returns
// the hook the pane calls on output.
function afterPrompt(send: () => void): () => void {
  let sent = false;
  const once = () => {
    if (sent) return;
    sent = true;
    send();
  };
  window.setTimeout(once, FIRST_OUTPUT_TIMEOUT_MS);

  let armed = true;
  return () => {
    if (!armed) return;
    armed = false;
    window.setTimeout(once, AFTER_PROMPT_DELAY_MS);
  };
}
