// Ask Claude: a terminal running Claude Code with a prompt, opened beside the
// pane it is about or in a new tab.
//
// One door for every caller — the terminal's right-click menu, the pane's title
// bar menu and plugins (api.askClaude) — so the two rules below hold for all of
// them:
//
//   1. The prompt is typed on a shell command line inside double quotes, so it
//      may only hold characters every shell we start reads literally there
//      (see shellSafe). A prompt with anything else is refused, not escaped:
//      escaping differs per shell, and a refusal can't go wrong.
//   2. Anything else — a pane's output, a selection, a plugin's alert — goes in
//      a context file only the user can read (electron/ask-context.cjs), and the
//      prompt names the file. The text itself never reaches the shell.
import { getBackend } from "../backends";
import { os } from "./platform";
import {
  getPanePtyId,
  getTerminalCwd,
  getTerminalInstance,
  setSessionMeta,
} from "./terminal-registry";
import { claudeProcess, detect as detectClaude } from "./session-providers/claude";
import type { SessionMeta } from "../types";
import { askClaudePlacement, type AskPlacement } from "../stores/settings";
import { offerNotice } from "../stores/undo-toast";

export type { AskPlacement };

export interface AskClaudeOptions {
  prompt: string;
  // Text for Claude to read, of any shape and size up to the host's cap.
  context?: string;
  // Where Claude starts. Defaults to the source pane's directory.
  cwd?: string;
  // Falls back to the "Ask Claude opens in" setting.
  placement?: AskPlacement;
  // The pane a "split" opens beside. Defaults to the active pane.
  sourcePaneId?: string;
}

export interface TerminalOpenRequest {
  command: string;
  cwd: string;
  run: boolean;
  placement: AskPlacement;
  sourcePaneId?: string;
}

// Set by App: opens the terminal, in a tab or beside a pane, and types (and
// runs) the command once its shell is up.
let openTerminal: ((req: TerminalOpenRequest) => void) | null = null;
let activePaneId: () => string | undefined = () => undefined;

export function initAskClaude(opts: {
  openTerminal: (req: TerminalOpenRequest) => void;
  activePaneId: () => string | undefined;
}) {
  openTerminal = opts.openTerminal;
  activePaneId = opts.activePaneId;
}

// Characters the shell takes literally inside double quotes, and nothing that
// could end the quotes or start an expansion: no `"`, `$`, backtick, `\` or `!`
// (bash history, zsh). The same set the plugins' shared/ask-claude.ts allows,
// ported as is. Windows drops `%` as well: PowerShell leaves it alone, but
// `claude` there is usually an npm .cmd shim, and cmd.exe expands %NAME% even
// inside quotes.
const SAFE = /^[A-Za-z0-9 _.,:;/()\[\]=?#&%@+-]*$/;
const SAFE_WINDOWS = /^[A-Za-z0-9 _.,:;/()\[\]=?#&@+-]*$/;

export function shellSafe(text: string): boolean {
  return (os === "windows" ? SAFE_WINDOWS : SAFE).test(text);
}

/** The command line, or null when the prompt has a character the shell could
 *  read as something else. */
export function claudeCommand(prompt: string): string | null {
  const p = prompt.replace(/\s+/g, " ").trim();
  return p && shellSafe(p) ? `claude "${p}"` : null;
}

/**
 * Open Claude on `opts.prompt`, with `opts.context` in a private file the
 * prompt points at. Resolves false, having opened nothing and run nothing,
 * when the prompt (or the file's path) isn't shell-safe or the file can't be
 * written.
 */
export async function askClaude(opts: AskClaudeOptions): Promise<boolean> {
  const prompt = String(opts?.prompt ?? "").replace(/\s+/g, " ").trim();
  // Checked before anything is written, so a refused prompt leaves no file.
  if (!prompt || !shellSafe(prompt)) {
    refuse(UNSAFE);
    return false;
  }
  const placement: AskPlacement =
    opts.placement === "tab" || opts.placement === "split"
      ? opts.placement
      : askClaudePlacement();
  const source =
    typeof opts.sourcePaneId === "string" && opts.sourcePaneId
      ? opts.sourcePaneId
      : activePaneId();

  let full = prompt;
  let dir = "";
  if (typeof opts.context === "string" && opts.context) {
    let file: string;
    try {
      file = await (await getBackend()).writeAskContext(opts.context);
    } catch (err) {
      console.warn("[ask-claude] context file not written:", err);
      refuse("Ask Claude didn't start: the context file couldn't be written");
      return false;
    }
    full = `Read ${file}: ${prompt}`;
    dir = file.slice(0, file.lastIndexOf("/"));
  }
  // A temp directory with a quote or a non-ASCII letter in its path (a
  // Windows user name, say) makes the path itself unsafe; that is refused like
  // any other prompt. The file is left for the startup cleanup, a day on.
  const base = claudeCommand(full);
  if (!base || (dir && !shellSafe(dir))) {
    refuse(UNSAFE);
    return false;
  }
  // The context file sits in the temp directory, outside the directory claude
  // starts in, and Claude Code won't read outside its working directories
  // without asking: every Ask would stop on a permission prompt for the very
  // file it was handed. --add-dir grants the context directory, which holds
  // nothing but this user's own context files. It goes after the prompt
  // because it takes a list and would swallow anything following it.
  const command = dir ? `${base} --add-dir "${dir}"` : base;
  if (!openTerminal) return false;
  const cwd =
    typeof opts.cwd === "string" && opts.cwd ? opts.cwd : source ? getTerminalCwd(source) : "";
  openTerminal({ command, cwd, run: true, placement, sourcePaneId: source });
  return true;
}

// What a plugin may pass to askClaude, re-read field by field: the object
// comes from plugin code, and only these four reach the host.
export function pluginAskOptions(opts: unknown): AskClaudeOptions {
  const o = (opts ?? {}) as Record<string, unknown>;
  return {
    prompt: typeof o.prompt === "string" ? o.prompt : "",
    context: typeof o.context === "string" ? o.context : undefined,
    cwd: typeof o.cwd === "string" ? o.cwd : undefined,
    placement: o.placement === "tab" || o.placement === "split" ? o.placement : undefined,
  };
}

const UNSAFE = "Ask Claude didn't start: the prompt has characters the shell could misread";

function refuse(message: string) {
  console.warn(`[ask-claude] ${message}`);
  offerNotice(message);
}

/** The Claude session recognized in a pane, if any (lib/session-providers). */
export function claudeSession(paneId: string): SessionMeta | undefined {
  const meta = getTerminalInstance(paneId)?.sessionMeta;
  return meta?.provider === "claude" ? meta : undefined;
}

// A session id goes on the command line bare, so it has to be one: Claude's
// are UUIDs. Anything else is a record gone wrong and is not typed.
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Open a pane beside `paneId` running `claude --resume <id> --fork-session`:
 * the same conversation up to now, going its own way from here.
 *
 * The id the poll recorded may be its guess (the newest transcript in the
 * directory, wrong when two sessions share one), so with claude still running
 * the pane is asked once more here, where the exact route usually answers. The
 * fork starts in claude's own directory when that is known: transcripts are
 * kept per directory, and the pane's may be stale while a full-screen program
 * holds the screen (see detect in session-providers/claude.ts).
 */
export async function forkClaudeSession(paneId: string): Promise<boolean> {
  let meta = claudeSession(paneId);
  if (!meta || !openTerminal) return false;
  let cwd = getTerminalCwd(paneId);
  const ptyId = getPanePtyId(paneId);
  if (ptyId !== null) {
    try {
      const procs = (await (await getBackend()).ptyDescendants([ptyId]))[ptyId] ?? [];
      const running = claudeProcess(procs);
      if (running?.cwd) cwd = running.cwd;
      const found = meta.exact ? meta : await detectClaude(procs, cwd, meta);
      if (found && found !== meta && found.provider === "claude") {
        setSessionMeta(paneId, found);
        meta = found;
      }
    } catch (_) {
      // No process access: the recorded id is still the best answer there is.
    }
  }
  if (!SESSION_ID.test(meta.id)) return false;
  openTerminal({
    command: `claude --resume ${meta.id} --fork-session`,
    cwd,
    run: true,
    placement: "split",
    sourcePaneId: paneId,
  });
  return true;
}

// How much of a pane "Ask Claude about this pane" sends. The case it is for is
// a build or a test that just failed next door: the error, the stack under it
// and the summary after it fit in a couple of screens, and anything further up
// is usually the noise that ran before. 200 logical lines covers that with
// room, and the byte cap bounds the odd pane whose lines are huge (minified
// output, a JSON dump) so the file stays something Claude reads in one go.
export const PANE_TAIL_LINES = 200;
export const PANE_TAIL_BYTES = 64 * 1024;

const encoder = new TextEncoder();

/**
 * The last `maxLines` lines of a pane as plain text: what the buffer holds,
 * not the escape sequences that drew it, with lines the terminal wrapped
 * joined back into the line the program wrote. Blank rows under the last
 * output are left out. Null for a pane with no terminal.
 */
export function paneTailText(
  paneId: string,
  maxLines = PANE_TAIL_LINES,
  maxBytes = PANE_TAIL_BYTES
): string | null {
  const instance = getTerminalInstance(paneId);
  if (!instance || instance.disposed) return null;
  const buf = instance.term.buffer.active;
  let row = buf.length - 1;
  while (row >= 0 && !(buf.getLine(row)?.translateToString(true) ?? "")) row--;

  const lines: string[] = [];
  let bytes = 0;
  while (row >= 0 && lines.length < maxLines) {
    let top = row;
    while (top > 0 && buf.getLine(top)?.isWrapped) top--;
    let text = "";
    // A row followed by a wrapped one was filled to the edge, trailing blanks
    // included, so only the logical line's end is trimmed (spaces a program
    // wrote there too, like the one after a prompt).
    for (let r = top; r <= row; r++) text += buf.getLine(r)?.translateToString(r === row) ?? "";
    text = text.replace(/\s+$/, "");
    const size = encoder.encode(text).length + 1;
    if (bytes + size > maxBytes) {
      // The first line alone is over the cap: keep its end, which is where an
      // error message tends to be.
      if (lines.length === 0) lines.push(text.slice(-maxBytes));
      break;
    }
    bytes += size;
    lines.push(text);
    row = top - 1;
  }
  return lines.reverse().join("\n");
}

// The prompts the menus send. Short, English, and inside the shell-safe set.
export const PANE_PROMPT =
  "the recent output of a terminal in this window. Explain what happened and what to do next.";
export const SELECTION_PROMPT =
  "text I selected in a terminal in this window. Explain it, and what to do about it if anything.";
