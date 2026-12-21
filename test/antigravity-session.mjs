// Recognizing an Antigravity CLI session (src/lib/session-providers/antigravity.ts).
//
// The id has to be exact, because it ends up typed at a prompt: two `agy` in the
// same directory must not swap conversations, and a one-shot `agy -p` run by some
// other tool must not be taken for the pane's session.
//
// Real files in a temp directory, laid out the way agy lays them out, read
// through the same four calls the app's host answers. Nothing here depends on the
// platform, which is the point: the provider reads files and never asks the OS
// about a process, so the Windows cases below run anywhere.
//
// Run: node --experimental-strip-types test/antigravity-session.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
// A URL, not a bare path: on Windows the ESM loader reads "C:" as a scheme.
const { isAgy, detect, stillResumable } = await import(
  pathToFileURL(path.join(root, "src/lib/session-providers/antigravity.ts")).href
);

let passed = 0;
let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passed++;
  else failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`
  );
};

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const C = "cccccccc-3333-4333-8333-cccccccccccc";

const homes = [];
let clock = Date.now() - 60_000;

// One agy data directory, and the host calls that read it.
function machine() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-agy-"));
  homes.push(home);
  const data = path.join(home, ".gemini", "antigravity-cli");
  for (const dir of ["log", "conversations"]) {
    fs.mkdirSync(path.join(data, dir), { recursive: true });
  }
  let reads = [];
  const write = (file, text, sameDate) => {
    const { mtime } = sameDate ? fs.statSync(file) : {};
    fs.writeFileSync(file, text);
    if (sameDate) return fs.utimesSync(file, mtime, mtime);
    // Distinct, increasing mtimes: the provider goes by them.
    clock += 1000;
    fs.utimesSync(file, clock / 1000, clock / 1000);
  };
  return {
    // The logs read since the last time this was asked.
    reads: () => reads.splice(0),
    log: (name, lines, { sameDate = false } = {}) =>
      write(path.join(data, "log", name), lines.join("\n") + "\n", sameDate),
    history: (rows) =>
      write(
        path.join(data, "history.jsonl"),
        rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n"
      ),
    conversation: (id) => write(path.join(data, "conversations", `${id}.db`), "x"),
    files: {
      getHomePath: async () => home,
      readTextFile: async (p) => {
        reads.push(path.basename(p));
        return fs.readFileSync(p, "utf8");
      },
      readFileTail: async (p, max) => {
        try {
          return fs.readFileSync(p, "utf8").slice(-max);
        } catch {
          return "";
        }
      },
      readDirStats: async (dir) => {
        try {
          return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
            name: e.name,
            isDirectory: e.isDirectory(),
            mtimeMs: fs.statSync(path.join(dir, e.name)).mtimeMs,
          }));
        } catch {
          return [];
        }
      },
    },
  };
}

// The lines agy 1.5.x writes, thread and source columns included.
const started = (pid) =>
  `I1221 11:58:13.556509      51 server.go:3675] Starting language server process with pid ${pid}`;
const streaming = (id) =>
  `I1221 11:58:14.361143     298 conversation_manager.go:1950] Streaming conversation ${id}`;
const subagent = (id) =>
  `I1221 12:10:00.000000    1107 server.go:1532] Starting conversation update stream for ${id}`;
const stopping =
  "I1221 11:59:30.998254    1178 conversation_manager.go:1865] Stopping conversation stream";
const noise = "I1221 11:58:13.561736      51 server.go:1591] Setting GOMAXPROCS to 4";

const proc = (pid, args = "agy", extra = {}) => ({ pid, ppid: 1, comm: "agy", args, cwd: null, ...extra });
const session = (id, exact) => ({
  provider: "antigravity",
  id,
  resumeCommand: `agy --conversation=${id}`,
  ...(exact ? { exact: true } : {}),
});

try {
  // --- which processes are a conversation in the pane ----------------------
  for (const [args, want] of [
    ["agy", true],
    [null, true],
    [`agy --conversation=${A}`, true],
    [`agy --resume ${A}`, true],
    ["agy -c", true],
    ["agy -i explain this repo", true],
    ["agy -p say ok", false],
    ["agy --model x --print say ok", false],
    ["agy --prompt=ok", false],
    ["agy mcp list", false],
    ["agy conversations list", false],
    ["agy --hub", false],
    ["agy --input-format stream-json --output-format stream-json", false],
  ]) {
    eq(`isAgy: ${args}`, isAgy(proc(1, args)), want);
  }
  eq("isAgy: Windows may report another case", isAgy(proc(1, "agy", { comm: "AGY" })), true);
  eq("isAgy: another program", isAgy(proc(1, "claude", { comm: "claude" })), false);

  // --- the exact route: agy's own log --------------------------------------
  {
    const m = machine();
    m.log("cli-1.log", [started(100), noise, streaming(A)]);
    eq("a running agy is known by its conversation", await detect([proc(100)], "/w", undefined, m.files), session(A, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), streaming(A)]);
    m.log("cli-2.log", [started(200), streaming(B)]);
    eq("two agy in one directory: the older one", await detect([proc(100)], "/w", undefined, m.files), session(A, true));
    eq("two agy in one directory: the newer one", await detect([proc(200)], "/w", undefined, m.files), session(B, true));
    eq("a pid is matched whole", await detect([proc(10)], "/w", undefined, m.files), undefined);
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), streaming(A), subagent(C)]);
    eq("a subagent's conversation is not the pane's", await detect([proc(100)], "/w", undefined, m.files), session(A, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), streaming(A)]);
    const known = await detect([proc(100)], "/w", undefined, m.files);
    eq("unchanged: the same object comes back", (await detect([proc(100)], "/w", known, m.files)) === known && known !== undefined, true);
    m.log("cli-1.log", [started(100), streaming(A), stopping, streaming(B)]);
    eq("switching conversation inside agy is followed", await detect([proc(100)], "/w", known, m.files), session(B, true));
  }
  {
    // Windows may leave a file's date alone for as long as it is held open.
    const m = machine();
    m.log("cli-1.log", [started(100)]);
    await detect([proc(100)], "/w", undefined, m.files);
    m.log("cli-1.log", [started(100), streaming(A)], { sameDate: true });
    eq("a log that grew without a new date is still read", await detect([proc(100)], "/w", undefined, m.files), session(A, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), streaming(A)]);
    m.log("cli-2.log", [started(200), streaming(B)]);
    await detect([proc(100)], "/w", undefined, m.files);
    m.reads();
    await detect([proc(100)], "/w", undefined, m.files);
    eq("another run's log is read only once", m.reads(), ["cli-1.log"]);
  }

  // --- the conversation named on the command line ---------------------------
  // Runs started in the same second share one log and write over each other in
  // it, which is what restoring several panes at once does.
  for (const args of [`agy --conversation=${A}`, `agy --conversation ${A}`, `agy --resume ${A}`, `agy -r ${A}`, `agy --model x -r ${A} --sandbox`]) {
    const m = machine();
    m.log("cli-1.log", [started(200), streaming(B)]);
    m.history([{ workspace: "/w", conversationId: B, timestamp: Date.now() }]);
    eq(`no log of its own: ${args.replace(A, "A")}`, await detect([proc(100, args)], "/w", undefined, m.files), session(A, true));
  }
  {
    const m = machine();
    const mine = proc(100, `agy --conversation=${A}`);
    m.log("cli-1.log", [started(100), noise]);
    eq("its log lost the line that names it", await detect([mine], "/w", undefined, m.files), session(A, true));
    m.log("cli-1.log", [started(100), streaming(B)]);
    eq("its log carries another run's line", await detect([mine], "/w", undefined, m.files), session(A, true));
    m.log("cli-1.log", [started(100), streaming(A), streaming(B)]);
    eq("its log carries both", await detect([mine], "/w", undefined, m.files), session(A, true));
    m.log("cli-1.log", [started(100), streaming(A), stopping, streaming(B)]);
    eq("it moved to another conversation", await detect([mine], "/w", undefined, m.files), session(B, true));
    m.log("cli-1.log", [started(100), streaming(A), stopping]);
    eq("it is between conversations", await detect([mine], "/w", undefined, m.files), session(A, true));
  }
  {
    const m = machine();
    eq("a new agy replaces what an earlier one left", await detect([proc(100, `agy -r ${A}`)], "/w", session(B, true), m.files), session(A, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), streaming(A)]);
    m.log("cli-2.log", [started(100), streaming(B)]);
    eq("a reused pid means the newer log", await detect([proc(100)], "/w", undefined, m.files), session(B, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(100), noise]);
    m.history([{ workspace: "/w", conversationId: B, timestamp: Date.now() }]);
    eq("no message sent yet: nothing to resume", await detect([proc(100)], "/w", undefined, m.files), undefined);
    eq("no message sent yet: the earlier session stays", await detect([proc(100)], "/w", session(A, true), m.files), session(A, true));
  }
  {
    const m = machine();
    m.log("cli-1.log", [started(300), streaming(A)]);
    eq("a launcher in front of the real agy", await detect([proc(299), proc(300)], "/w", undefined, m.files), session(A, true));
  }

  // --- after it exits -------------------------------------------------------
  {
    const m = machine();
    eq("agy was quit: its session is remembered", await detect([], "/w", session(A, true), m.files), session(A, true));
    eq("nothing ever ran", await detect([], "/w", undefined, m.files), undefined);
  }

  // --- the fallback: the prompt history ------------------------------------
  {
    const m = machine();
    const now = Date.now();
    m.history([
      { workspace: "/w", conversationId: A, timestamp: now - 5000 },
      { workspace: "/w", conversationId: B, timestamp: now - 4000 },
      { workspace: "/elsewhere", conversationId: C, timestamp: now - 3000 },
      { workspace: "/w", timestamp: now - 2000 },
      "{ cut short",
    ]);
    eq("no log: the directory's latest conversation, as a guess", await detect([proc(100)], "/w", undefined, m.files), session(B));
    eq("no log: agy's own directory wins over the pane's", await detect([proc(100, "agy", { cwd: "/elsewhere" })], "/w", undefined, m.files), session(C));
    eq("a guess never replaces what was known", await detect([proc(100)], "/w", session(A, true), m.files), session(A, true));
    m.history([{ workspace: "/w", conversationId: A, timestamp: now - 13 * 3600_000 }]);
    eq("no log: a conversation from yesterday is not a guess", await detect([proc(100)], "/w", undefined, m.files), undefined);
    m.history([{ workspace: "/w", conversationId: "x; rm -rf ~", timestamp: now }]);
    eq("an id that isn't one is never typed", await detect([proc(100)], "/w", undefined, m.files), undefined);
  }
  {
    const m = machine();
    m.history([{ workspace: "C:\\Users\\me\\dev", conversationId: A, timestamp: Date.now() }]);
    eq("Windows: slashes and drive case don't matter", await detect([proc(100)], "c:/Users/me/dev/", undefined, m.files), session(A));
  }
  eq("no agy data at all", await detect([proc(100)], "/w", undefined, { ...machine().files, getHomePath: async () => "/nope" }), undefined);

  // --- before typing it back ------------------------------------------------
  {
    const m = machine();
    m.conversation(A);
    eq("a conversation still on disk is offered", await stillResumable(session(A, true), m.files), true);
    eq("a deleted one is not", await stillResumable(session(B, true), m.files), false);
  }
} finally {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
