// Ask Claude's context files (electron/ask-context.cjs): private, created
// fresh, refused where they can't be vouched for, and cleaned after a day.
//
// os.tmpdir() reads TMPDIR on every call, so pointing it at a throwaway
// directory gives each case its own /tmp without touching the real one. The
// e2e suites (e2e-ask-claude, e2e-plugins) cover the same files written
// through the running app.
//
// POSIX only: the checks are about mode bits and ownership.
//
// Run: node test/ask-context.mjs
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

if (process.platform === "win32") {
  console.log("SKIP  mode bits and ownership are POSIX");
  process.exit(0);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { writeAskContext, cleanOldAskContexts, askDir } = require(
  path.join(__dirname, "..", "electron", "ask-context.cjs")
);

let passed = 0;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-ask-context-"));
const realTmp = process.env.TMPDIR;
process.env.TMPDIR = tmp;
try {
  const dir = askDir();
  check("the directory is per user, under the temp directory", dir === path.join(tmp, `specterm-ask-${process.getuid()}`), dir);

  const text = 'line one\n"quoted" $HOME `id` \\ !\n';
  const file = await writeAskContext(text);
  check("the file is written whole, in that directory", path.dirname(file) === dir && fs.readFileSync(file, "utf8") === text);
  check("the file is 0600 and the directory 0700", mode(file) === "600" && mode(dir) === "700", `${mode(file)} / ${mode(dir)}`);
  check("its name is random", /^[0-9a-f]{16}\.txt$/.test(path.basename(file)) && file !== (await writeAskContext("x")));

  fs.chmodSync(dir, 0o755);
  await writeAskContext("y");
  check("a directory of ours left open is closed again", mode(dir) === "700", mode(dir));

  let tooBig = false;
  try {
    await writeAskContext("x".repeat(1024 * 1024 + 1));
  } catch (_) {
    tooBig = true;
  }
  check("more than 1 MB is refused", tooBig);

  // Old files go, new ones and anything not ours stay.
  const old = await writeAskContext("old");
  const day = 24 * 60 * 60 * 1000;
  const then = new Date(Date.now() - day - 60_000);
  fs.utimesSync(old, then, then);
  const stranger = path.join(dir, "notes.txt");
  fs.writeFileSync(stranger, "keep");
  fs.utimesSync(stranger, then, then);
  await cleanOldAskContexts();
  check(
    "startup cleanup removes files over a day old, and only its own",
    !fs.existsSync(old) && fs.existsSync(file) && fs.existsSync(stranger)
  );

  // A symlink planted where the directory goes is refused, not followed.
  fs.rmSync(dir, { recursive: true, force: true });
  const elsewhere = fs.mkdtempSync(path.join(tmp, "elsewhere-"));
  fs.symlinkSync(elsewhere, dir);
  let refused = false;
  try {
    await writeAskContext("secret");
  } catch (_) {
    refused = true;
  }
  check("a symlink in place of the directory is refused", refused && fs.readdirSync(elsewhere).length === 0);
  fs.unlinkSync(dir);

  // A plain file there too.
  fs.writeFileSync(dir, "");
  refused = false;
  try {
    await writeAskContext("secret");
  } catch (_) {
    refused = true;
  }
  check("a file in place of the directory is refused", refused);
} finally {
  if (realTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = realTmp;
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? "PASS" : "FAIL"}  ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
