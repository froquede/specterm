// Antigravity CLI sessions — end to end, against the real app.
//
// What the unit suite (antigravity-session.mjs) can't show: that the poll finds
// an `agy` running in a pane, that closing the tab records it, and that
// reopening the tab leaves the command that resumes it at the prompt — unless the
// conversation has been deleted since.
//
// Nothing here runs the real agy. A stand-in goes first on PATH: given no
// arguments it writes the two log lines the provider reads, creates the
// conversation named by $AGY_ID and idles; given some, it appends them to a file, which is how the
// suite sees the exact command line that was waiting at the prompt. The app runs
// under a sandboxed HOME, so nothing touches the developer's ~/.gemini.
//
// POSIX only: the stand-in is a shell script.
//
// Run: node test/e2e-antigravity.mjs   (after `vite build`)
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const MAC = process.platform === "darwin";

const started = Date.now();
const elapsed = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6);
const log = (...a) => console.log(`[antigravity ${elapsed()}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass });
  log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

if (process.platform === "win32") {
  log("SKIP  the stand-in agy is a POSIX shell script");
  process.exit(0);
}

const HARD_TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS ?? 120000);
const hard =
  HARD_TIMEOUT_MS > 0 &&
  setTimeout(() => {
    console.error("[antigravity] HARD TIMEOUT");
    process.exit(2);
  }, HARD_TIMEOUT_MS);
if (hard) hard.unref();

const NEW_TAB_KEY = MAC ? "Meta+T" : "Control+Shift+T";
const CLOSE_TAB_KEY = MAC ? "Meta+Shift+W" : "Control+Shift+Q";
const REOPEN_KEY = MAC ? "Meta+Shift+T" : "Control+Shift+R";

// --- fixtures ---------------------------------------------------------------

const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-agy-home-"));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-agy-ud-"));
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-agy-bin-"));
const callsFile = path.join(binDir, "calls.log");
const dataDir = path.join(fakeHome, ".gemini", "antigravity-cli");
const A = randomUUID();
const B = randomUUID();
const conversation = (id) => path.join(dataDir, "conversations", `${id}.db`);
fs.mkdirSync(path.join(dataDir, "log"), { recursive: true });
fs.mkdirSync(path.join(dataDir, "conversations"), { recursive: true });

fs.writeFileSync(
  path.join(binDir, "agy"),
  `#!/bin/bash
# macOS reports a script as its interpreter; Linux, by the script's own name.
if [ "$(uname)" = Darwin ] && [ -z "$AGY_RENAMED" ]; then
  export AGY_RENAMED=1
  exec -a agy /bin/bash "$0" "$@"
fi
if [ "$#" -gt 0 ]; then
  echo "$*" >> "${callsFile}"
  exit 0
fi
{
  echo "I1221 11:58:13.556509      51 server.go:3675] Starting language server process with pid $$"
  echo "I1221 11:58:14.361143     298 conversation_manager.go:1950] Streaming conversation $AGY_ID"
} > "${dataDir}/log/cli-$$.log"
echo x > "${dataDir}/conversations/$AGY_ID.db"
sleep 600 &
child=$!
trap 'kill $child 2>/dev/null; exit 0' HUP INT TERM
wait
`,
  { mode: 0o755 }
);

const calls = () =>
  fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean) : [];

// --- run --------------------------------------------------------------------

let app;
try {
  app = await electron.launch(
    launchOptions(root, userDataDir, {
      env: {
        ...process.env,
        HOME: fakeHome,
        SHELL: "/bin/bash",
        PATH: `${binDir}:${process.env.PATH}`,
      },
    })
  );
  const win = await app.firstWindow();
  win.on("pageerror", (e) => log("PAGEERROR:", e.message));
  await win.waitForSelector(".xterm-screen canvas", { timeout: 20000 });
  await sleep(2500);

  const focusTerminal = () =>
    win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  const lastClosed = () =>
    win.evaluate(() => {
      const raw = localStorage.getItem("specterm.history.closed");
      return raw ? JSON.parse(raw).entries?.[0]?.snapshot?.root?.pane ?? null : null;
    });
  const reopenAndSubmit = async () => {
    await win.keyboard.press(REOPEN_KEY);
    await sleep(4000); // the shell's prompt, a beat, and the existence check
    await focusTerminal();
    await win.keyboard.press("Enter");
    await sleep(1000);
  };

  // Two at once, in the same directory: each tab must get its own back.
  const runAgy = async (id) => {
    await win.keyboard.press(NEW_TAB_KEY);
    await sleep(2000);
    await focusTerminal();
    await win.keyboard.type(`AGY_ID=${id} agy`);
    await win.keyboard.press("Enter");
    return win.locator(".tab.active").getAttribute("data-tab-id");
  };
  const tabA = await runAgy(A);
  await runAgy(B);
  await sleep(23000); // the poll runs every 20s (lib/session-providers)

  await win.keyboard.press(CLOSE_TAB_KEY);
  await sleep(1200);
  const closedB = (await lastClosed())?.session ?? null;
  await reopenAndSubmit();
  check(
    "a pane running agy records its conversation",
    closedB?.provider === "antigravity" && closedB?.id === B && closedB?.exact === true,
    JSON.stringify(closedB)
  );
  check(
    "reopening the tab leaves the command that resumes it at the prompt",
    calls().join("|") === `--conversation=${B}`,
    JSON.stringify(calls())
  );

  // The other tab, whose conversation goes away while the tab is closed. It must
  // come back as a plain prompt rather than with a command that fails.
  fs.rmSync(callsFile, { force: true });
  await win.locator(`.tab[data-tab-id="${tabA}"]`).click();
  await sleep(400);
  await win.keyboard.press(CLOSE_TAB_KEY);
  await sleep(1200);
  const closedA = (await lastClosed())?.session ?? null;
  check("a second agy in the same directory records its own", closedA?.id === A, JSON.stringify(closedA));
  fs.rmSync(conversation(A), { force: true });
  await reopenAndSubmit();
  check("a conversation deleted since is not offered", calls().length === 0, JSON.stringify(calls()));
} catch (e) {
  console.error("[antigravity] EXCEPTION:", e);
  results.push({ name: "suite ran", pass: false });
} finally {
  try {
    await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 3000))]);
  } catch (_) {
    // Best effort; the kill below is the backstop.
  }
  try { app?.process().kill("SIGKILL"); } catch {}
  for (const dir of [userDataDir, fakeHome, binDir]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

const failed = results.filter((r) => !r.pass).length;
log(`\n===== ${results.length - failed} passed, ${failed} failed =====`);
if (hard) clearTimeout(hard);
process.exit(failed === 0 ? 0 : 1);
