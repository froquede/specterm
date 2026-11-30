// Context files for Ask Claude (src/lib/ask-claude.ts).
//
// Asking Claude about a pane means handing it text the shell must never parse:
// a build log, a stack trace, a plugin's alert. That text can't ride on the
// command line (the prompt there only admits characters the shell reads
// literally inside double quotes), so it goes in a file and the prompt names the
// file. What's in it is whatever was on someone's screen, which can include a
// token or a password a program printed, so the file is the user's alone:
//
//   - one directory per user, created 0700, never shared. On Linux os.tmpdir()
//     is /tmp, which every user can write to, so the directory carries the uid
//     and is refused if someone else got there first (owned by another user, a
//     symlink, or not a directory) instead of being written into. macOS and
//     Windows already hand each user a temp directory of their own; the checks
//     are the same on macOS, and Windows (where mode bits mean nothing) relies
//     on that per-user directory's ACL.
//   - each file 0600, created exclusively ("wx") under a random name, so a
//     file planted under the name we pick can't be written through.
//
// Files older than a day are removed when the app starts. Claude reads the file
// when it starts, so a day is far past the last moment anyone needs it, and
// short enough that the directory doesn't collect a log of everything asked.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Generous for anything a person would ask about (a pane's tail is capped far
// below this by the renderer), and a bound on what a plugin can write.
const MAX_BYTES = 1024 * 1024;

function askDir() {
  if (process.platform === "win32") return path.join(os.tmpdir(), "specterm-ask");
  return path.join(os.tmpdir(), `specterm-ask-${process.getuid()}`);
}

// The directory, created or vetted. Throws rather than writing anywhere it
// can't vouch for.
async function ensureDir() {
  const dir = askDir();
  try {
    await fs.promises.mkdir(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  if (process.platform === "win32") return dir;
  const st = await fs.promises.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new Error(`${dir} is not a directory`);
  }
  if (st.uid !== process.getuid()) {
    throw new Error(`${dir} belongs to another user`);
  }
  // Ours but opened up (a umask at creation, a hand chmod): close it again.
  if ((st.mode & 0o077) !== 0) await fs.promises.chmod(dir, 0o700);
  return dir;
}

/** Write `text` to a new private file and return its path. */
async function writeAskContext(text) {
  if (typeof text !== "string") throw new Error("context must be a string");
  if (Buffer.byteLength(text, "utf-8") > MAX_BYTES) {
    throw new Error("context is too large");
  }
  const dir = await ensureDir();
  const file = path.join(dir, `${crypto.randomBytes(8).toString("hex")}.txt`);
  await fs.promises.writeFile(file, text, { encoding: "utf-8", mode: 0o600, flag: "wx" });
  // The prompt that names this file is typed into PowerShell on Windows, and a
  // backslash is outside what the prompt may hold. Forward slashes are a valid
  // separator there and Claude reads them as such.
  return process.platform === "win32" ? file.replace(/\\/g, "/") : file;
}

/** Remove context files older than a day. Best-effort, never throws. */
async function cleanOldAskContexts(now = Date.now()) {
  try {
    const dir = askDir();
    const st = await fs.promises.lstat(dir).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) return;
    if (process.platform !== "win32" && st.uid !== process.getuid()) return;
    for (const name of await fs.promises.readdir(dir)) {
      if (!/^[0-9a-f]{16}\.txt$/.test(name)) continue;
      const file = path.join(dir, name);
      const fst = await fs.promises.lstat(file).catch(() => null);
      if (fst && fst.isFile() && now - fst.mtimeMs > MAX_AGE_MS) {
        await fs.promises.unlink(file).catch(() => {});
      }
    }
  } catch (_) {
    // Nothing here is worth failing a launch over.
  }
}

module.exports = { writeAskContext, cleanOldAskContexts, askDir };
