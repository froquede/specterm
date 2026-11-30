// Ask Claude from the host — end to end, against the real app.
//
// The terminal's right-click menu, the pane menu's Ask Claude items, where the
// new terminal opens (the setting), the context file and Fork Claude session.
//
// Nothing here runs the real Claude Code. A stand-in named `claude` goes first
// on PATH: given arguments, it appends them (and its directory) to a log and
// exits, which is how the suite sees the exact command line a pane ran; given
// none, it behaves like an idle session — a `claude` process with a child that
// carries CLAUDE_CODE_SESSION_ID, which is what the session poll reads (see
// src/lib/session-providers/claude.ts). The app runs under a sandboxed HOME,
// like e2e-diagrams, so nothing touches the developer's ~/.claude, and the
// shell is a bare bash with no rc.
//
// POSIX only: the stand-in is a shell script.
//
// Run: node test/e2e-ask-claude.mjs   (after `vite build`)
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const MAC = process.platform === "darwin";

const started = Date.now();
const elapsed = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6);
const log = (...a) => console.log(`[ask-claude ${elapsed()}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass });
  log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

if (process.platform === "win32") {
  log("SKIP  the stand-in claude is a POSIX shell script");
  process.exit(0);
}

const HARD_TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS ?? 240000);
const hard =
  HARD_TIMEOUT_MS > 0 &&
  setTimeout(() => {
    console.error("[ask-claude] HARD TIMEOUT");
    process.exit(2);
  }, HARD_TIMEOUT_MS);
if (hard) hard.unref();

const SETTINGS_KEY = MAC ? "Meta+Comma" : "Control+Shift+Comma";

// --- fixtures ---------------------------------------------------------------

const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-ask-home-"));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-ask-ud-"));
const workDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "specterm-ask-work-")));
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-ask-bin-"));
const claudeLog = path.join(binDir, "calls.log");
const SESSION_ID = randomUUID();

// One line per call: the directory, then each argument, separated by \x1f.
fs.writeFileSync(
  path.join(binDir, "claude"),
  `#!/bin/sh
if [ "$#" -eq 0 ]; then
  CLAUDE_CODE_SESSION_ID="$FAKE_SESSION_ID" sleep 600 &
  child=$!
  trap 'kill $child 2>/dev/null; exit 0' HUP INT TERM
  wait
  exit 0
fi
{ printf '%s' "$PWD"; for a in "$@"; do printf '\\037%s' "$a"; done; printf '\\n'; } >> "$FAKE_CLAUDE_LOG"
`,
  { mode: 0o755 }
);

const calls = () =>
  fs.existsSync(claudeLog)
    ? fs
        .readFileSync(claudeLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const [cwd, ...args] = l.split("\x1f");
          return { cwd, args };
        })
    : [];

const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(150);
  }
  return false;
};

// The file a prompt names, or null.
const contextPath = (prompt) => /^Read (\S+?): /.exec(prompt ?? "")?.[1] ?? null;

// --- run --------------------------------------------------------------------

const env = { ...process.env };
delete env.CLAUDE_CODE_SESSION_ID; // a run from inside Claude Code would leak its own
let app;
try {
  app = await electron.launch(
    launchOptions(root, userDataDir, {
      env: {
        ...env,
        HOME: fakeHome,
        SHELL: "/bin/bash",
        PATH: `${binDir}:${process.env.PATH}`,
        FAKE_CLAUDE_LOG: claudeLog,
        FAKE_SESSION_ID: SESSION_ID,
      },
    })
  );
  const win = await app.firstWindow();
  win.on("pageerror", (e) => log("PAGEERROR:", e.message));
  await win.waitForSelector(".xterm-screen canvas", { timeout: 20000 });
  await sleep(2500);

  const panes = () => win.$$eval(".pane[data-pane-id]", (els) => els.map((e) => e.getAttribute("data-pane-id")));
  const tabs = () => win.$$eval(".tab[data-tab-id]", (els) => els.map((e) => e.getAttribute("data-tab-id")));
  const typeIn = async (paneId, text) => {
    await win.click(`[data-pane-id="${paneId}"] .pane-content`, { force: true });
    await win.keyboard.type(text);
    await win.keyboard.press("Enter");
  };
  const menuItems = () =>
    win.$$eval(".context-menu-item", (els) => els.map((e) => e.getAttribute("data-action"))).catch(() => []);
  const closeMenu = async () => {
    if (!(await win.$(".context-menu"))) return;
    await win.keyboard.press("Escape");
    await sleep(150);
  };
  // Cell geometry of a pane's terminal, for clicks on a given row and column.
  const cellAt = async (paneId, col, row) => {
    const m = await win.$eval(`[data-pane-id="${paneId}"]`, (pane) => {
      const s = pane.querySelector(".xterm-screen").getBoundingClientRect();
      const c = pane.querySelector(".xterm-helper-textarea").getBoundingClientRect();
      return { x: s.x, y: s.y, cw: c.width, ch: c.height };
    });
    return { x: m.x + m.cw * (col + 0.5), y: m.y + m.ch * (row + 0.5) };
  };
  const rightClick = async (paneId, col, row, opts = {}) => {
    const at = await cellAt(paneId, col, row);
    if (opts.shift) await win.keyboard.down("Shift");
    await win.mouse.click(at.x, at.y, { button: "right" });
    if (opts.shift) await win.keyboard.up("Shift");
    await sleep(250);
  };

  const [a] = await panes();
  await typeIn(a, `cd "${workDir}"`);
  await sleep(600);
  // The output reads ASKSELPROOF, on the first row once the screen is clear;
  // the command line that printed it doesn't.
  await typeIn(a, "clear; printf 'ASK%sPROOF\\n' SEL");
  await sleep(800);

  // 1. No selection: Paste, Ask about this pane, Find — no Copy.
  await rightClick(a, 30, 8);
  check(
    "right-click on a terminal opens its menu, without the selection items when nothing is selected",
    (await menuItems()).join(",") === "paste,ask-claude-pane,find",
    (await menuItems()).join(",")
  );
  await closeMenu();

  // 2. With a selection: Copy and Ask about selection appear, and Copy copies.
  const word = await cellAt(a, 3, 0);
  await win.mouse.dblclick(word.x, word.y);
  await sleep(250);
  await rightClick(a, 3, 0);
  check(
    "with a selection the menu adds Copy and Ask Claude about selection",
    (await menuItems()).join(",") === "copy,paste,ask-claude-selection,ask-claude-pane,find",
    (await menuItems()).join(",")
  );
  await app.evaluate(({ clipboard }) => clipboard.writeText("before"));
  await win.click('.context-menu-item[data-action="copy"]');
  check(
    "Copy copies the selection",
    await until(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())) === "ASKSELPROOF"),
    await app.evaluate(({ clipboard }) => clipboard.readText())
  );

  // 3. Ask about selection: a split beside, the context file holds the
  //    selection, private.
  await win.mouse.dblclick(word.x, word.y);
  await sleep(250);
  await rightClick(a, 3, 0);
  await win.click('.context-menu-item[data-action="ask-claude-selection"]');
  const gotSel = await until(() => calls().length >= 1);
  const sel = calls()[0];
  check(
    "Ask Claude about selection opens a pane beside (the default) and runs claude there",
    gotSel && (await panes()).length === 2 && (await tabs()).length === 1,
    `${(await panes()).length} panes, ${(await tabs()).length} tabs, ${calls().length} calls`
  );
  check(
    "it runs in the source pane's directory: the prompt, then --add-dir for the context directory",
    sel && sel.cwd === workDir && sel.args.length === 3 && sel.args[1] === "--add-dir" &&
      sel.args[2] === path.dirname(contextPath(sel.args[0]) ?? ""),
    JSON.stringify(sel)
  );
  const selFile = contextPath(sel?.args[0]);
  check(
    "the prompt names a context file and says what it is",
    !!selFile && /: text I selected in a terminal/.test(sel.args[0]),
    sel?.args[0]
  );
  if (selFile && fs.existsSync(selFile)) {
    const st = fs.statSync(selFile);
    const dirSt = fs.statSync(path.dirname(selFile));
    check(
      "the context file is 0600 in a 0700 directory of this user's",
      (st.mode & 0o777) === 0o600 && (dirSt.mode & 0o777) === 0o700 && dirSt.uid === process.getuid(),
      `file ${(st.mode & 0o777).toString(8)} dir ${(dirSt.mode & 0o777).toString(8)}`
    );
    check(
      "and holds exactly the selection",
      fs.readFileSync(selFile, "utf8") === "ASKSELPROOF",
      JSON.stringify(fs.readFileSync(selFile, "utf8"))
    );
  } else {
    check("the context file is 0600 in a 0700 directory of this user's", false, `no file at ${selFile}`);
    check("and holds exactly the selection", false, "no file");
  }

  // 4. Ask about this pane, from the pane's title-bar menu: the pane's tail as
  //    plain text. A line longer than the (now half-width) pane wraps on
  //    screen and has to come back as the one line printed.
  await typeIn(a, "printf 'LONG%0300dEND\\n' 0");
  await sleep(500);
  await win.click(`[data-pane-id="${a}"] .pane-title`, { button: "right" });
  await sleep(250);
  const paneMenu = await menuItems();
  check(
    "the pane menu has Ask Claude about this pane, and no Fork without a session",
    paneMenu.includes("ask-claude-pane") && !paneMenu.includes("fork-claude"),
    paneMenu.join(",")
  );
  await win.click('.context-menu-item[data-action="ask-claude-pane"]');
  const gotPane = await until(() => calls().length >= 2);
  const paneCall = calls()[1];
  const paneFile = contextPath(paneCall?.args[0]);
  const paneText = paneFile && fs.existsSync(paneFile) ? fs.readFileSync(paneFile, "utf8") : "";
  check(
    "Ask Claude about this pane opens another pane beside",
    gotPane && (await panes()).length === 3,
    `${(await panes()).length} panes`
  );
  check(
    "its context file is the pane's text: plain, no escape sequences, wrapped lines joined",
    paneText.includes("ASKSELPROOF") &&
      !paneText.includes("PROOF\\n") &&
      !/\x1b/.test(paneText) &&
      paneText.split("\n").includes(`LONG${"0".repeat(300)}END`) &&
      /: the recent output of a terminal/.test(paneCall?.args[0] ?? ""),
    JSON.stringify(paneText.slice(-200))
  );

  // 5. A program with mouse reporting on gets the right-click; Shift+right
  //    gets the menu, and the program sees nothing of it.
  const rec = path.join(workDir, "mouse.rec");
  // SGR encoding (?1006) as well, as every current program asks for: the
  // terminal only forwards text reports to the shell.
  await typeIn(a, `clear; stty -icanon -echo; printf '\\033[?1000h\\033[?1006h'; dd bs=1 of=${rec} 2>/dev/null`);
  await sleep(800);
  await rightClick(a, 10, 5);
  const reported = await until(() => fs.existsSync(rec) && fs.readFileSync(rec, "latin1").includes("\x1b[<2;"), 3000);
  check(
    "with mouse reporting on, a right-click goes to the program and opens no menu",
    reported && !(await win.$(".context-menu")),
    `reported=${reported} menu=${!!(await win.$(".context-menu"))}`
  );
  await closeMenu();
  const sizeBefore = fs.existsSync(rec) ? fs.statSync(rec).size : 0;
  await rightClick(a, 10, 5, { shift: true });
  const shiftMenu = !!(await win.$(".context-menu"));
  await sleep(400);
  const sizeAfter = fs.existsSync(rec) ? fs.statSync(rec).size : 0;
  check(
    "Shift+right-click opens the menu instead, and the program gets no report",
    shiftMenu && sizeAfter === sizeBefore,
    `menu=${shiftMenu} bytes ${sizeBefore} → ${sizeAfter}`
  );
  await closeMenu();
  // Typed without clicking: a click here would be reported too, and land on
  // the shell's prompt as text once dd is gone.
  await win.click(`[data-pane-id="${a}"] .pane-content`, { force: true });
  await win.keyboard.press("Control+c");
  await sleep(300);
  await win.keyboard.type("printf '\\033[?1006l\\033[?1000l'; stty sane; clear");
  await win.keyboard.press("Enter");
  await sleep(500);

  // 6. The setting: New tab.
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForSelector("#ask-claude-placement", { timeout: 10000 });
  check(
    "the setting defaults to a new pane beside",
    (await win.$eval("#ask-claude-placement", (e) => e.value)) === "split"
  );
  await win.selectOption("#ask-claude-placement", "tab");
  await sleep(400);
  const tabsBefore = (await tabs()).length;
  await rightClick(a, 30, 8);
  await win.click('.context-menu-item[data-action="ask-claude-pane"]');
  const gotTab = await until(() => calls().length >= 3);
  check(
    "set to New tab, Ask Claude opens a tab of one pane instead",
    gotTab && (await tabs()).length === tabsBefore + 1 && (await panes()).length === 1,
    `tabs ${tabsBefore} → ${(await tabs()).length}, ${(await panes()).length} pane(s) shown`
  );
  check("and in the same directory", calls()[2]?.cwd === workDir, calls()[2]?.cwd);

  // 7. Fork: only with a recognized session, and it resumes that one, forked,
  //    beside, in the session's directory.
  await win.click(`.tab[data-tab-id="${(await tabs())[0]}"]`);
  await sleep(400);
  await typeIn(a, "claude");
  // The session poll runs every 20s (its first pass 2s after boot).
  let forkShown = false;
  let escapeChecked = false;
  const giveUpAt = Date.now() + 50000;
  while (!forkShown && Date.now() < giveUpAt) {
    await win.click(`[data-pane-id="${a}"] .pane-title`, { button: "right" });
    await sleep(250);
    forkShown = (await menuItems()).includes("fork-claude");
    if (!forkShown) {
      await closeMenu();
      if (!escapeChecked) {
        escapeChecked = true;
        check(
          "Escape closes a menu while Settings is open, and leaves Settings open",
          !(await win.$(".context-menu")) && !!(await win.$("#ask-claude-placement"))
        );
      }
      if (await win.$(".context-menu")) await win.mouse.click(2, 2);
      await sleep(1800);
    }
  }
  check(
    "Fork Claude session shows once the pane's session is recognized",
    forkShown,
    forkShown
      ? ""
      : execSync(`ps -eo pid,ppid,comm,args | grep -E "claude|sleep 600" | grep -v grep || true`).toString()
  );
  if (forkShown) {
    const panesBefore = (await panes()).length;
    await win.click('.context-menu-item[data-action="fork-claude"]');
    const gotFork = await until(() => calls().length >= 4);
    const fork = calls()[3];
    check(
      "Fork runs claude --resume <id> --fork-session in a pane beside, in the same directory",
      gotFork &&
        (await panes()).length === panesBefore + 1 &&
        fork.args.join(" ") === `--resume ${SESSION_ID} --fork-session` &&
        fork.cwd === workDir,
      JSON.stringify(fork)
    );
  } else {
    check("Fork runs claude --resume <id> --fork-session in a pane beside, in the same directory", false, "no fork item");
  }

  await win.screenshot({ path: path.join(root, "test", "shot-ask-claude.png") });
} catch (err) {
  console.error("[ask-claude] ERROR:", err?.stack || err);
  results.push({ name: "suite ran", pass: false });
} finally {
  try {
    await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 3000))]);
  } catch (_) {
    // Best effort; the kill below is the backstop.
  }
  try { app?.process().kill("SIGKILL"); } catch {}
  for (const dir of [userDataDir, fakeHome, workDir, binDir]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

const failed = results.filter((r) => !r.pass).length;
log(`\n===== ${results.length - failed} passed, ${failed} failed =====`);
if (hard) clearTimeout(hard);
process.exit(failed === 0 ? 0 : 1);
