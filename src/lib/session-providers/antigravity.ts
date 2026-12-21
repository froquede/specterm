// Recognizing an Antigravity CLI (`agy`) session running in a pane.
//
// Same goal as claude.ts — the one string `agy --conversation=` takes — by a
// different route, because agy gives nothing away through its processes: it
// exports no session variable to what it spawns. It does hold the conversation's
// database open, but reading another process's open files isn't something Windows
// offers, and the log below says the same thing without asking the OS.
//
//   1. **Exact** — the conversation agy was told to resume, off its command line,
//      as moved on by its log. Each run writes a log that opens with the pid
//      writing it and names every conversation that run puts on screen. Neither
//      is enough alone: a new conversation is on no command line, and runs
//      started in the same second share one log file and write over each other in
//      it — which is what restoring several panes at once does.
//   2. **Heuristic** — the prompt history, which records the directory and the
//      conversation of every prompt. Only for when neither of those answers (a new
//      conversation in a run with `--log-file`, or whose log another run took
//      over), and wrong in the same case as Claude's: two sessions in one
//      directory.
//
// The file access is passed in rather than imported so this module has no
// runtime imports, and test/antigravity-session.mjs can load it straight into
// node.

import type { SessionMeta } from "../../types";
import type { Backend, ProcessInfo } from "../../backends/types";

const PROVIDER = "antigravity";

export type SessionFiles = Pick<
  Backend,
  "getHomePath" | "readDirStats" | "readTextFile" | "readFileTail"
>;

// Under the user's home. Seen on macOS; not checked on Windows or Linux yet.
const DATA_DIR = ".gemini/antigravity-cli";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const uuidOnly = new RegExp(`^${UUID}$`, "i");

// `cli.log` is a link to the newest of these, and would only be read twice.
const LOG_NAME = /^cli-.+\.log$/;
const LOG_PID = /\] Starting language server process with pid (\d+)\s*$/m;
// "Streaming" is the conversation coming on screen, and "Stopping" the one there
// leaving it. Subagents have conversations too, and are logged as "Starting
// conversation update stream for".
const LOG_CONVERSATION = new RegExp(
  `\\] (?:(Stopping) conversation stream|Streaming conversation (${UUID}))\\s*$`,
  "gim"
);

const ARGS_CONVERSATION = new RegExp(
  `\\s--?(?:conversation|resume|r)(?:=|\\s+)(${UUID})(?=\\s|$)`,
  "i"
);

// The same bound, for the same reason, as claude.ts's TRANSCRIPT_MAX_AGE_MS.
const HISTORY_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const HISTORY_TAIL_BYTES = 64 * 1024;

// Ways of invoking the same binary that aren't a conversation in this pane.
const NON_INTERACTIVE_SUBCOMMANDS = new Set([
  "acp",
  "agent",
  "agents",
  "changelog",
  "conversations",
  "help",
  "install",
  "login",
  "logout",
  "mcp",
  "mic-serve",
  "models",
  "plugin",
  "plugins",
  "remote-control",
  "server",
  "update",
  "usage",
]);
const NON_INTERACTIVE_FLAGS = new Set([
  "-p",
  "--print",
  "--prompt",
  "--input-format",
  "--hub",
]);

/** Does this process look like an interactive Antigravity CLI session? */
export function isAgy(proc: ProcessInfo): boolean {
  if (proc.comm.toLowerCase() !== "agy") return false;
  const rest = (proc.args ?? "").trim().split(/\s+/).slice(1);
  if (rest.some((a) => NON_INTERACTIVE_FLAGS.has(a.split("=")[0]))) return false;
  return !(rest[0] && NON_INTERACTIVE_SUBCOMMANDS.has(rest[0]));
}

function meta(id: string): SessionMeta {
  // The form agy itself prints on the way out.
  return { provider: PROVIDER, id, resumeCommand: `agy --conversation=${id}` };
}

// Which run each log belongs to, by path, so that a poll opens only the logs of
// the runs it is asking about. What a log *says* is never kept: Windows may leave
// a file's date alone for as long as it is held open, so nothing short of reading
// it tells whether it has grown.
const logPids = new Map<string, number>();

/** The log of the run with this pid, or null when none is its. */
async function runLog(pid: number, files: SessionFiles): Promise<string | null> {
  const dir = `${await files.getHomePath()}/${DATA_DIR}/log`;
  const paths = (await files.readDirStats(dir))
    .filter((e) => !e.isDirectory && LOG_NAME.test(e.name))
    // Newest first: pids get reused, and old logs stay around for a while.
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map((e) => `${dir}/${e.name}`);
  for (const path of logPids.keys()) if (!paths.includes(path)) logPids.delete(path);

  for (const path of paths) {
    if ((logPids.get(path) ?? pid) !== pid) continue;
    try {
      const log = await files.readTextFile(path);
      const owner = Number(LOG_PID.exec(log)?.[1]);
      if (owner) logPids.set(path, owner);
      if (owner === pid) return log;
    } catch (_) {
      // agy prunes its old logs — this one went between the listing and here.
    }
  }
  return null;
}

/**
 * The conversation a run is on, given the one it was told to resume, if any.
 *
 * `/resume` and `/new` move a run to another, and always stop the one on screen
 * first. A conversation that comes up without that belongs to another run that is
 * writing to the same file.
 */
function currentConversation(log: string, named: string | null): string | null {
  let current = named;
  let stopped = false;
  for (const [, stopping, id] of log.matchAll(LOG_CONVERSATION)) {
    if (stopping) stopped = true;
    else if (!current || stopped) {
      current = id;
      stopped = false;
    }
  }
  return current;
}

// Windows spells one directory several ways: either slash, either drive case.
function comparablePath(path: string): string {
  const p = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(p) ? p.toLowerCase() : p;
}

/** The conversation of the last prompt sent from this directory. */
async function latestFromHistory(cwd: string, files: SessionFiles): Promise<string | null> {
  if (!cwd) return null;
  const path = `${await files.getHomePath()}/${DATA_DIR}/history.jsonl`;
  const lines = (await files.readFileTail(path, HISTORY_TAIL_BYTES)).split("\n");
  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  const wanted = comparablePath(cwd);

  for (const line of lines.reverse()) {
    try {
      const { workspace, conversationId, timestamp } = JSON.parse(line);
      if (
        uuidOnly.test(conversationId) &&
        timestamp >= cutoff &&
        comparablePath(workspace) === wanted
      ) {
        return conversationId;
      }
    } catch (_) {
      // Blank, cut short, or not the shape expected — not an answer.
    }
  }
  return null;
}

/**
 * Inspect one pane's processes and report the agy session in it, if any.
 *
 * `known` is sticky as in claude.ts: it survives agy being quit, and a guess
 * never replaces it. An exact answer does, though, even another exact one: a
 * single agy moves between conversations.
 */
export async function detect(
  descendants: ProcessInfo[],
  cwd: string,
  known: SessionMeta | undefined,
  files: SessionFiles
): Promise<SessionMeta | undefined> {
  const running = descendants.filter(isAgy);
  if (running.length === 0) return known;

  // More than one when a launcher of the same name sits in front of the real
  // binary; only the real one writes a log.
  let log: string | null = null;
  for (const agy of running) log ??= await runLog(agy.pid, files);
  const named = running
    .map((agy) => ARGS_CONVERSATION.exec(agy.args ?? "")?.[1])
    .find(Boolean);

  const id = currentConversation(log ?? "", named ?? null);
  if (id) {
    const same = known?.exact && known.provider === PROVIDER && known.id === id;
    return same ? known : { ...meta(id), exact: true };
  }
  // A conversation starts with its first message; before that there's nothing to
  // resume.
  if (log !== null) return known;

  if (known?.provider === PROVIDER) return known;
  const guess = await latestFromHistory(running[0].cwd || cwd, files);
  return guess ? meta(guess) : known;
}

/**
 * Is this conversation still there to be resumed? Unlike Claude's, it can be
 * picked up from any directory, so its file existing is the whole question.
 */
export async function stillResumable(
  session: SessionMeta,
  files: SessionFiles
): Promise<boolean> {
  try {
    const dir = `${await files.getHomePath()}/${DATA_DIR}/conversations`;
    const entries = await files.readDirStats(dir);
    return entries.some((e) => !e.isDirectory && e.name === `${session.id}.db`);
  } catch (_) {
    return false;
  }
}
