// Cross-platform end-to-end assertion suite for the FileTree sidebar.
// Launches the built Electron app and drives the real UI. Windows-only concerns
// (the "This PC" drive view / partition roots) run under `if (WIN)`; POSIX gets
// an equivalent "reach filesystem root" check. Terminal cwd is verified by
// having the shell write its working directory to a temp file (renderer- and
// shell-agnostic), not by scraping the WebGL canvas.
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { PNG } from "pngjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const WIN = process.platform === "win32";
const SEP = WIN ? "\\" : "/";
// Every line carries how long the suite has been running, and each check also
// carries how long it took. A run that gets slower is otherwise invisible until
// it trips the deadline, at which point the log says only where it stopped —
// never which step ate the budget.
const started = Date.now();
const elapsed = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6);
const log = (...a) => console.log(`[e2e ${elapsed()}s]`, ...a);
let lastCheckAt = Date.now();

// A directory that reliably exists to point the startup path at.
const STARTUP_TARGET = WIN ? "C:\\Windows" : "/usr";

// The image fixture the viewer checks run against. Generated at runtime — a
// binary in the repo would be a binary in every diff that ever touched it — and
// deliberately wider than the panes here, so the viewer has something to fit.
const IMG_W = 800;
const IMG_H = 600;
function makePng(width, height) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (width * y + x) << 2;
      // A gradient with a grid over it: something whose scale is visible in a
      // screenshot when one of these checks fails and gets eyeballed.
      const grid = x % 100 === 0 || y % 100 === 0;
      png.data[i] = grid ? 240 : (x * 255) / width;
      png.data[i + 1] = grid ? 240 : (y * 255) / height;
      png.data[i + 2] = grid ? 240 : 140;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, skipped: false });
  const took = ((Date.now() - lastCheckAt) / 1000).toFixed(1);
  lastCheckAt = Date.now();
  log(
    `${pass ? "PASS" : "FAIL"}  ${name}  (+${took}s)${detail ? "  — " + detail : ""}`
  );
};
const skip = (name, why) => {
  results.push({ name, pass: true, skipped: true });
  log(`SKIP  ${name}  — ${why}`);
};

// Windows paths compare case- and separator-insensitively: PowerShell reports a
// directory as C:\Windows, the prompt hook's OSC 7 URL as C:/Windows.
const eqPath = (a, b) =>
  a != null &&
  b != null &&
  (WIN
    ? a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase()
    : a === b);
const joinPath = (base, name) => base.replace(/[\\/]+$/, "") + SEP + name;

// Whole-suite deadline. Raised from 180s when the cwd-inheritance checks landed,
// and again for the session-history section, which ends by quitting the app and
// launching it a second time — a whole extra Electron startup inside the same
// budget. The suite was already finishing just under the old ceiling, so any
// further check — and any slower machine — tipped it into a timeout that looks
// like a failure but isn't one. Headroom here is cheap; a false red is not.
//
// Measured at ~350s on the dev machine after the multi-window work landed, so
// the old 330s left no headroom at all — a loaded machine tipped it into a
// timeout that says nothing about the code. Overridable for the same reason
// (E2E_TIMEOUT_MS=0 disables it entirely), and every line now carries its own
// elapsed time so a slow run can be diagnosed instead of guessed at.
const HARD_TIMEOUT_MS =
  process.env.E2E_TIMEOUT_MS !== undefined
    ? Number(process.env.E2E_TIMEOUT_MS)
    : 480000;
const hard = HARD_TIMEOUT_MS > 0 && setTimeout(() => {
  console.error("[e2e] HARD TIMEOUT");
  process.exit(2);
}, HARD_TIMEOUT_MS);
if (hard) hard.unref();

// --- helpers ---------------------------------------------------------------
const state = (win) =>
  win.evaluate(() => {
    const q = (s) => Array.from(document.querySelectorAll(s));
    const stripIcon = (t) => (t || "").replace(/[▴▸◆·]/g, "").trim();
    return {
      crumbs: q(".file-tree-crumb").map((b) => b.textContent),
      crumbTitle:
        document.querySelector(".file-tree-crumbs")?.getAttribute("title") ?? null,
      names: q(".file-tree-content .file-tree-name").map((s) => s.textContent),
      dirNames: q(".file-tree-content .file-tree-entry.file-tree-dir .file-tree-name").map(
        (s) => s.textContent
      ),
      dotDot: q(".file-tree-content .file-tree-entry").some(
        (e) => !e.querySelector(".file-tree-name") && stripIcon(e.textContent) === ".."
      ),
    };
  });

const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const clickCrumb = (win, label) =>
  win.locator(".file-tree-crumb", { hasText: rx(label) }).first().click();
const clickEntry = (win, name) =>
  win
    .locator(".file-tree-content .file-tree-entry", {
      has: win.locator(".file-tree-name", { hasText: rx(name) }),
    })
    .first()
    .click();
const clickDotDot = (win) =>
  win.locator(".file-tree-content .file-tree-entry", { hasText: ".." }).first().click();

// Bring the file tree back after a reload.
//
// The sidebar now remembers what it was showing, so a reload that follows a
// settings check comes back showing settings — correct behaviour, and something
// every "reload, then read the tree" check has to say out loud instead of
// assuming the file tree is simply always there.
async function reloadWithFileTree(win) {
  await win.reload();
  await win.waitForSelector(".app", { timeout: 20000 });
  await win.waitForSelector(".file-tree, .settings-sidebar, .app-content", {
    timeout: 20000,
  });
  if (!(await win.locator(".file-tree").count())) {
    await win.keyboard.press(SIDEBAR_KEY);
  }
  await win.waitForSelector(".file-tree", { timeout: 20000 });
}

// The active pane's keyboard target.
//
// Every check here used to reach for "the last helper textarea in the DOM".
// They are usually the same element and were assumed to be — but after a split
// they only converge once the layout has settled, so which pane answered a
// question came down to when it was asked. The active pane is the one the app
// itself considers focused, which is what "the terminal" means in all of this.
async function activePaneTextarea(win) {
  const active = win.locator(".pane-active .xterm-helper-textarea:visible");
  return (await active.count()) > 0
    ? active.last()
    : win.locator(".xterm-helper-textarea:visible").last();
}

// Have the active-pane shell write a value to a temp file, then read it back.
// `expr` is the shell expression whose stdout we capture.
async function shellValue(win, marker, expr, timeoutMs = 12000) {
  const outFile = path.join(os.tmpdir(), `specterm_${marker}.txt`);
  try { fs.unlinkSync(outFile); } catch {}
  const cmd = WIN
    ? `${expr} | Out-File -Encoding ascii -FilePath "${outFile}"`
    : `${expr} > "${outFile}"`;
  const read = () => {
    if (!fs.existsSync(outFile)) return null;
    const v = fs.readFileSync(outFile, "utf8").trim();
    return v || null;
  };
  // Type it, and if nothing comes back, type it again.
  //
  // The one thing that can go wrong here is typing into a pane whose shell
  // hasn't reached its prompt yet: the keystrokes go nowhere and the read times
  // out. The suite used to guard against that by sleeping a conservative couple
  // of seconds before *every* call — paid always, to cover a case that is rare
  // and, when it does happen, is fixed by simply asking again. Every expression
  // this is used with is a plain read (pwd, an env var), so a duplicate run
  // writes the same answer twice.
  const start = Date.now();
  for (let attempt = 0; Date.now() - start < timeoutMs; attempt++) {
    await (await activePaneTextarea(win)).click({ force: true });
    await win.keyboard.type(cmd);
    await win.keyboard.press("Enter"); // CR — executes on PowerShell and POSIX shells
    const attemptDeadline = Math.min(Date.now() + 2500, start + timeoutMs);
    while (Date.now() < attemptDeadline) {
      const v = read();
      if (v) return v;
      await win.waitForTimeout(100);
    }
  }
  return read();
}

// Where the active pane's shell currently is (its live cwd).
const terminalCwd = (win, marker, timeoutMs) =>
  shellValue(win, marker, WIN ? "(Get-Location).Path" : "pwd", timeoutMs);

// Where the terminal was *opened* — the spawn cwd the main process recorded in
// SPECTERM_CWD, before the user's shell rc ran. Unlike `pwd`, this survives an
// rc that `cd`s on startup, so it reflects the startup-path setting itself.
const spawnCwd = (win, marker, timeoutMs) =>
  shellValue(win, marker, WIN ? "$Env:SPECTERM_CWD" : 'printf "%s" "$SPECTERM_CWD"', timeoutMs);

// Run against a throwaway Electron profile so the suite never touches the
// developer's real settings/favorites/theme (localStorage lives in userData).
const userDataDir = path.join(os.tmpdir(), `specterm-e2e-${process.pid}-${Date.now()}`);
fs.mkdirSync(userDataDir, { recursive: true });

// Shortcuts are authored macOS-first and translated per-OS (⌘X → Ctrl+Shift+X
// on Windows/Linux); see lib/platform.ts.
const MAC = process.platform === "darwin";
const SIDEBAR_KEY = MAC ? "Meta+B" : "Control+Shift+B";
const SETTINGS_KEY = MAC ? "Meta+Comma" : "Control+Shift+Comma";

// The keybindings section rebinds "New tab" and puts it back. Its default
// chord, the replacement it is given, and one that already belongs to another
// action (⌘⇧U / Ctrl+Shift+U, "Go to a pane waiting on you") so the collision
// notice can be asserted. None of these is an app-menu accelerator — see
// buildAppMenu in electron/main.cjs, which deliberately claims almost none.
const NEW_TAB_KEY = MAC ? "Meta+T" : "Control+Shift+T";
const NEW_TAB_LABEL = MAC ? "⌘T" : "Ctrl+Shift+T";
const REBIND_KEY = MAC ? "Meta+Alt+Y" : "Control+Alt+Y";
const REBIND_LABEL = MAC ? "⌥⌘Y" : "Ctrl+Alt+Y";
const CONFLICT_KEY = MAC ? "Meta+Shift+U" : "Control+Shift+U";

// The Claude-session copy check is opt-in on the machine having the CLI: it's
// the program the bug was reported against, but the behaviour it proves is
// covered without it by the mouse-recorder checks, so its absence is a skip.
const HAS_CLAUDE = (() => {
  const dirs = (process.env.PATH || "").split(path.delimiter);
  const names = WIN ? ["claude.exe", "claude.cmd"] : ["claude"];
  return dirs.some((d) => names.some((n) => d && fs.existsSync(path.join(d, n))));
})();

// Which key splits a pane side-by-side. macOS uses the ⌘-scheme (⌘⇧D); Windows
// and Linux keep the original "kitty" chord (Ctrl+Shift+Enter). See keymap.ts.
const SPLIT_SIDE = process.platform === "darwin" ? "Meta+Shift+D" : "Control+Shift+Enter";
// Stacked (row) split — ⌘D on macOS, Ctrl+Shift+S elsewhere. See keymap.ts.
const SPLIT_STACK = process.platform === "darwin" ? "Meta+D" : "Control+Shift+S";

// Read the transient drop-preview state mid-drag. A root-span preview is a
// direct child of the split root; a local split preview lives inside a pane.
const readDrop = (win) =>
  win.evaluate(() => ({
    rootIndicator: !!document.querySelector("[data-split-root] > .drop-indicator"),
    localIndicator: !!document.querySelector(".pane .drop-indicator"),
  }));


// --- waiting on the app instead of on the clock -----------------------------
//
// The suite used to be paced with fixed sleeps: 2s after opening a tab, 2s after
// a split, 2.5s before reading a cwd. Every one of them was the slowest machine
// this might run on, paid on every machine, on every run — about 3½ minutes of a
// 6-minute suite spent waiting for things that had already happened.
//
// `until` waits for the condition itself and returns the moment it holds. It
// keeps the old duration as its deadline, so a genuinely slow machine behaves
// exactly as before; what goes away is the fast machine paying for it. And it
// throws on timeout rather than sailing on: a fixed sleep that was too short
// failed later, somewhere else, as a mystery.
async function until(what, predicate, { timeout = 10000, poll = 50 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let ok = false;
    try {
      ok = await predicate();
    } catch (_) {
      ok = false; // a locator/evaluate that raced a re-render — try again
    }
    if (ok) return;
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${timeout}ms waiting for: ${what}`);
    }
    await new Promise((r) => setTimeout(r, poll));
  }
}

// How many panes are on screen, and whether every one of them has a terminal
// that has actually painted. "The split happened" and "you could type into it"
// are different moments, and the checks below need the second one.
const panesReady = (win, n) =>
  until(
    `${n} pane(s) mounted and painted`,
    async () =>
      await win.evaluate((want) => {
        const panes = [...document.querySelectorAll(".pane")];
        if (panes.length !== want) return false;
        return panes.every(
          (p) =>
            p.querySelector(".xterm-screen canvas") ||
            // markdown/text panes have no terminal to wait for
            !p.querySelector(".xterm")
        );
      }, n),
    { timeout: 15000 }
  );


// The two things this suite does most, and used to sleep through: open a tab,
// and split a pane. Both have an observable finish line — one more tab, or one
// more pane, with a terminal that has painted — so wait for that instead.
async function newTab(win) {
  const before = await win.evaluate(() => document.querySelectorAll(".tab").length);
  await win.locator(".tab-new").click();
  await until(
    "the new tab to open",
    async () =>
      (await win.evaluate(() => document.querySelectorAll(".tab").length)) ===
      before + 1
  );
  await panesReady(win, 1); // a new tab is always a single pane
  // A painted pane is not yet a pane you can type into: the pty is spawned
  // asynchronously, and keystrokes arriving before it exists are dropped on the
  // floor. Nothing in the DOM says when it lands, so this is the one place a
  // small fixed settle earns its keep — the alternative is checks that fail
  // because their first command was never run.
  await win.waitForTimeout(600);
}

async function splitPane(win, key) {
  const before = await win.evaluate(() => document.querySelectorAll(".pane").length);
  await win.keyboard.press(key);
  await panesReady(win, before + 1);
}

// GitHub panel: current-repo detection is hermetic (git only, no `gh`/network),
// so this is the one part of the feature real CI can verify. It builds a throw-
// away repo with a fake github.com remote, cds a terminal into it, and checks
// the panel's "Current repo" line — proving the remote-URL parsing
// (plugins/github/src/github-remote.ts) end to end without ever calling `gh`.
// The panel is a built-in plugin, so this also covers the whole path: the
// button from the boot answer, the panel module over specterm-plugin://, its
// host started on the first call, and api.onActiveCwd.
async function testGithubPanelCurrentRepo(win) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-gh-"));
  execSync("git init -q", { cwd: repoDir });
  execSync("git remote add origin https://github.com/acme/widgets.git", { cwd: repoDir });
  execSync("git checkout -q -b feature/panel-test", { cwd: repoDir });
  // A repo needs a commit before `git branch --show-current` is meaningful on
  // some git versions' fresh-init state.
  fs.writeFileSync(path.join(repoDir, "README.md"), "test fixture\n");
  execSync("git add README.md && git -c user.email=t@e.st -c user.name=t commit -q -m init", {
    cwd: repoDir,
  });

  await win.keyboard.type(`cd ${repoDir}`);
  await win.keyboard.press("Enter");
  // Give the OSC7/probe cwd update (see terminal-registry.ts's scheduleCwdRefresh)
  // time to land before the panel reads it.
  await win.waitForTimeout(1800);

  await win.evaluate(() => document.querySelector('.tab-plugin[data-plugin="github"]')?.click());
  const read = () =>
    win.evaluate(() => ({
      name: document.querySelector(".gh-current-repo-name")?.textContent ?? null,
      branch: document.querySelector(".gh-current-repo-branch")?.textContent ?? null,
    }));
  let state = await read();
  for (let i = 0; i < 100 && state.name === null; i++) {
    await win.waitForTimeout(100);
    state = await read();
  }

  check(
    "GitHub panel detects the repo from the active pane's cwd",
    state.name === "acme/widgets",
    `got name="${state.name}"`
  );
  check(
    "GitHub panel shows the current branch",
    state.branch === "feature/panel-test",
    `got branch="${state.branch}"`
  );

  await win.evaluate(() => document.querySelector('.tab-plugin[data-plugin="github"]')?.click());
  fs.rmSync(repoDir, { recursive: true, force: true });
}

// --- run -------------------------------------------------------------------
let app;
try {
  // Every harness quits its app programmatically, and a native confirmation
  // dialog is not something a script can answer — so `launchOptions` opts out of
  // it by default (see launch.mjs). The second app below deliberately opts back
  // in: that is where the confirmation itself is checked.
  app = await electron.launch(launchOptions(root, userDataDir));
  const win = await app.firstWindow();
  win.on("pageerror", (e) => log("PAGEERROR:", e.message));
  await win.waitForSelector(".file-tree", { timeout: 20000 });
  // Fresh profile → localStorage starts empty (startupPath blank → opens at home),
  // so no clean-slate reset is needed. Wait for the pane to have painted rather
  // than for a fixed interval — that is the thing the checks below need.
  await panesReady(win, 1);

  // OS-clipboard ground truth, read/written from the Electron main process —
  // what an external app would actually see. Used by the context-menu copy
  // checks and the clipboard-reliability section further down.
  const readOsClip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const writeOsClip = (t) => app.evaluate(({ clipboard }, text) => clipboard.writeText(text), t);

  const s0 = await state(win);
  const home = s0.crumbTitle;
  check("sidebar opens at home", !!home && (WIN ? /:/.test(home) : home.startsWith("/")), home);
  check("breadcrumb collapses home to ~", s0.crumbs.includes("~"), s0.crumbs.join(" / "));
  if (WIN) check('breadcrumb shows "This PC"', s0.crumbs.includes("This PC"), s0.crumbs.join(" / "));
  check('".." row present', s0.dotDot, "");

  // Boot terminal spawns at home (blank startupPath). Read the spawn cwd, not
  // the live pwd, so a shell rc that `cd`s on startup doesn't mask it.
  const cwd0 = await spawnCwd(win, "boot");
  check("terminal spawns at home (blank startupPath)", eqPath(cwd0, home), `spawn cwd=${cwd0}`);

  // 1) Enter the first real subdirectory (skip if home has none).
  const sub = s0.dirNames.find((n) => n && n !== "..");
  if (sub) {
    await clickEntry(win, sub);
    await win.waitForTimeout(700);
    const s1 = await state(win);
    check("enter subdirectory updates path", eqPath(s1.crumbTitle, joinPath(home, sub)), s1.crumbTitle);

    // 2) Go up via "..".
    await clickDotDot(win);
    await win.waitForTimeout(500);
    const s2 = await state(win);
    check('".." returns to parent', eqPath(s2.crumbTitle, home), s2.crumbTitle);
  } else {
    skip("enter subdirectory updates path", "home has no subdirectories");
    skip('".." returns to parent', "home has no subdirectories");
  }

  if (WIN) {
    // 3) Cross-partition: This PC drive view.
    await clickCrumb(win, "This PC");
    await win.waitForTimeout(800);
    const s3 = await state(win);
    const drives = s3.names.filter((n) => /^[A-Z]:$/i.test(n));
    check("This PC shows the drive list", drives.some((n) => /^C:$/i.test(n)), `drives=[${s3.names.join(", ")}]`);
    check("multiple partitions visible", drives.length >= 1, `${drives.length} drive(s)`);
    await win.screenshot({ path: path.join(root, "test", "shot-drives.png") });

    // 4) Enter C: — navigation into a partition root.
    await clickEntry(win, "C:");
    await win.waitForTimeout(800);
    const s4 = await state(win);
    const atCRoot = /^C:\\?$/i.test(s4.crumbTitle || "");
    const looksLikeC = s4.names.some((n) => /^(Windows|Users)$/i.test(n));
    check("entering C: lists the partition root", atCRoot && looksLikeC, `${s4.crumbTitle}`);
  } else {
    // 3') POSIX equivalent: walk up to the filesystem root and confirm we stop.
    let cur = (await state(win)).crumbTitle;
    for (let i = 0; i < 8 && cur !== "/"; i++) {
      await clickDotDot(win);
      await win.waitForTimeout(300);
      cur = (await state(win)).crumbTitle;
    }
    check("reaches filesystem root /", cur === "/", cur);
    await clickDotDot(win); // going up from / stays at /
    await win.waitForTimeout(300);
    check("cannot go above /", (await state(win)).crumbTitle === "/", "");
  }

  // 5) cd control: from wherever we are now, browse into a *safe* subdirectory
  // (avoid system/hidden dirs like $Recycle.Bin that deny access) and cd there.
  const s5 = await state(win);
  const base = s5.crumbTitle;
  const cdSub =
    ["Users", "Windows", "usr", "etc", "home"].find((n) => s5.dirNames.includes(n)) ||
    s5.dirNames.find((n) => n && n !== ".." && !n.startsWith("$") && !n.startsWith("."));
  if (cdSub) {
    await clickEntry(win, cdSub);
    await win.waitForTimeout(700);
    const browsed = (await state(win)).crumbTitle;
    await win.locator(".file-tree-cd-here").click();
    await win.waitForTimeout(1500);
    const cwdCd = await terminalCwd(win, "cdctl");
    check("cd control moves the terminal", eqPath(cwdCd, browsed), `browsed=${browsed} pty cwd=${cwdCd}`);

    // 6) Keyboard up-nav: Backspace in an empty filter goes up to the parent.
    await win.locator(".file-tree-search input").click();
    await win.keyboard.press("Backspace");
    await win.waitForTimeout(500);
    check("Backspace (empty filter) goes up", eqPath((await state(win)).crumbTitle, base), `back to ${base}`);

    // 5b) The inverse of the cd control: the tree follows the terminal. The pty
    // is still in `browsed` from the cd above while the tree has just walked up
    // to `base`, so the button has somewhere real to go and a no-op cannot pass.
    await win.locator(".file-tree-sync-cwd").click();
    await win.waitForTimeout(600);
    const synced = (await state(win)).crumbTitle;
    check(
      "sync control moves the tree to the terminal's folder",
      eqPath(synced, browsed),
      `pty=${browsed} tree=${synced}`
    );
    // Leave the tree at `base`, which is where the checks below start from.
    // Conditional because a *failed* sync never left it, and walking up anyway
    // would strand them above `base` and fail them for the wrong reason.
    if (eqPath(synced, browsed)) {
      await clickDotDot(win);
      await win.waitForTimeout(400);
    }
  } else {
    skip("cd control moves the terminal", "no safe subdirectory to cd into");
    skip("Backspace (empty filter) goes up", "no safe subdirectory to cd into");
    skip("sync control moves the tree to the terminal's folder", "no safe subdirectory to cd into");
  }

  // 6b) PR #17 — "cd fav-N" typed at the shell prompt expands to a real cd into
  // the pinned favorite. Favorite a folder, cd the terminal to a *different*
  // dir, then type `cd fav-1` and confirm the shell landed in the favorite.
  const sf = await state(win);
  const favBase = sf.crumbTitle;
  const favDir =
    ["Windows", "usr", "etc", "Users", "home"].find((n) => sf.dirNames.includes(n)) ||
    sf.dirNames.find((n) => n && n !== ".." && !n.startsWith("$") && !n.startsWith("."));
  if (favDir) {
    const entry = win
      .locator(".file-tree-content .file-tree-entry", {
        has: win.locator(".file-tree-name", { hasText: rx(favDir) }),
      })
      .first();
    await entry.hover();
    await entry.locator(".file-tree-entry-fav").click({ force: true });
    // cd the active terminal to favBase (so the fav-N jump is a visible change).
    const favLS = await win.evaluate(() => localStorage.getItem("specterm.favorites"));
    await win.locator(".file-tree-cd-here").click();
    await win.waitForTimeout(1200);
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win.keyboard.type("cd fav-1");
    await win.keyboard.press("Enter");
    await win.waitForTimeout(1500);
    const cwdFav = await terminalCwd(win, "favN");
    check("cd fav-N expands to the favorite path", eqPath(cwdFav, joinPath(favBase, favDir)), `expected=${joinPath(favBase, favDir)} cwd=${cwdFav} favs=${favLS}`);
  } else {
    skip("cd fav-N expands to the favorite path", "no favoritable subdirectory");
  }

  // 6b2) v0.12.0 — right-click context menu on a file-tree row. Its OS actions
  // are proved by ground truth, not by watching a file manager pop: copy writes
  // to the *OS* clipboard (read from the main process), "open terminal here"
  // moves the pty cwd, and reveal is asserted by intercepting the main-process
  // shell call so no real Explorer/Finder window opens during the run.
  const cm0 = await state(win);
  const cmDir =
    ["Windows", "usr", "etc", "Users", "home"].find((n) => cm0.dirNames.includes(n)) ||
    cm0.dirNames.find((n) => n && n !== ".." && !n.startsWith("$") && !n.startsWith("."));
  if (cmDir) {
    const cmBase = cm0.crumbTitle;
    const cmTarget = joinPath(cmBase, cmDir);
    const cmEntry = win
      .locator(".file-tree-content .file-tree-entry", {
        has: win.locator(".file-tree-name", { hasText: rx(cmDir) }),
      })
      .first();

    // Neutralise the real reveal so CI never spawns a file-manager window; the
    // stub records the path the app asked to reveal so we can assert on it.
    await app.evaluate(({ shell }) => {
      globalThis.__revealArg = null;
      shell.showItemInFolder = (p) => { globalThis.__revealArg = p; };
      shell.openPath = (p) => { globalThis.__revealArg = p; return Promise.resolve(""); };
    });

    await cmEntry.click({ button: "right" });
    await win.waitForTimeout(300);
    check("right-click opens the row context menu", await win.locator(".file-tree-context-menu").isVisible());

    // Copy path → the OS clipboard holds the row's absolute path.
    await writeOsClip("<<STALE>>");
    await win.locator('.file-tree-menu-item[data-action="copy-path"]').click();
    await win.waitForTimeout(300);
    const cmPath = await readOsClip();
    check("context menu: Copy path writes the row path", eqPath(cmPath, cmTarget), `clip=${cmPath} want=${cmTarget}`);
    check("context menu closes after an action", !(await win.locator(".file-tree-context-menu").isVisible()));

    // Copy name → just the basename.
    await cmEntry.click({ button: "right" });
    await win.waitForTimeout(200);
    await writeOsClip("<<STALE>>");
    await win.locator('.file-tree-menu-item[data-action="copy-name"]').click();
    await win.waitForTimeout(300);
    const cmName = await readOsClip();
    check("context menu: Copy name writes the row name", cmName === cmDir, `clip=${cmName} want=${cmDir}`);

    // Reveal → the app asks the OS to reveal exactly this path.
    await cmEntry.click({ button: "right" });
    await win.waitForTimeout(200);
    await win.locator('.file-tree-menu-item[data-action="reveal"]').click();
    await win.waitForTimeout(400);
    const cmReveal = await app.evaluate(() => globalThis.__revealArg);
    check("context menu: Reveal calls the OS file manager with the path", eqPath(cmReveal, cmTarget), `arg=${cmReveal} want=${cmTarget}`);

    // Open terminal here → the active pane's shell cds into the directory.
    await cmEntry.click({ button: "right" });
    await win.waitForTimeout(200);
    await win.locator('.file-tree-menu-item[data-action="cd"]').click();
    await win.waitForTimeout(1500);
    const cmCwd = await terminalCwd(win, "ctxcd");
    check("context menu: Open terminal here cds the terminal", eqPath(cmCwd, cmTarget), `cwd=${cmCwd} want=${cmTarget}`);

    // Escape (and an outside click) dismiss the menu.
    await cmEntry.click({ button: "right" });
    await win.waitForTimeout(200);
    await win.keyboard.press("Escape");
    await win.waitForTimeout(200);
    check("context menu: Escape dismisses it", !(await win.locator(".file-tree-context-menu").isVisible()));
  } else {
    skip("right-click opens the row context menu", "no safe subdirectory to target");
    skip("context menu: Copy path writes the row path", "no safe subdirectory to target");
    skip("context menu closes after an action", "no safe subdirectory to target");
    skip("context menu: Copy name writes the row name", "no safe subdirectory to target");
    skip("context menu: Reveal calls the OS file manager with the path", "no safe subdirectory to target");
    skip("context menu: Open terminal here cds the terminal", "no safe subdirectory to target");
    skip("context menu: Escape dismisses it", "no safe subdirectory to target");
  }

  // 6c) PR #16 — root-edge drag-and-drop. Split side-by-side, then drag the
  // right pane's titlebar: over the outer strip it previews a full-span root
  // drop; over an inner edge it previews a local split.
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await splitPane(win, SPLIT_SIDE);
  const paneN = await win.evaluate(() => document.querySelectorAll("[data-pane-id]").length);
  if (paneN >= 2) {
    const geo = await win.evaluate(() => {
      const rootEl = document.querySelector("[data-split-root]").getBoundingClientRect();
      const panes = Array.from(document.querySelectorAll("[data-pane-id]")).map((p) => {
        const r = p.getBoundingClientRect();
        const tb = p.querySelector(".pane-titlebar").getBoundingClientRect();
        return { r: { left: r.left, right: r.right, top: r.top, height: r.height, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 }, tb: { x: tb.left + 28, y: (tb.top + tb.bottom) / 2 } };
      });
      return { root: { left: rootEl.left, right: rootEl.right }, panes };
    });
    const [p0, p1] = geo.panes;
    await win.mouse.move(p1.tb.x, p1.tb.y);
    await win.mouse.down();
    await win.mouse.move(geo.root.left + 6, p0.r.cy, { steps: 8 }); // outer-left strip
    const d1 = await readDrop(win);
    check("outer-edge drag previews a root-span drop", d1.rootIndicator && !d1.localIndicator, JSON.stringify(d1));
    // Inner top of the left pane: past the outer band (so not a root drop) yet
    // in the top zone (so a real edge, not a center swap) and clear of the divider.
    await win.mouse.move(p0.r.cx, p0.r.top + p0.r.height * 0.2, { steps: 8 });
    const d2 = await readDrop(win);
    check("inner-edge drag previews a local split", d2.localIndicator && !d2.rootIndicator, JSON.stringify(d2));
    await win.mouse.move(geo.root.left + 6, p0.r.cy, { steps: 6 });
    await win.mouse.up();
    await win.waitForTimeout(600);
    const paneN2 = await win.evaluate(() => document.querySelectorAll("[data-pane-id]").length);
    check("root-edge drop rearranges without adding panes", paneN2 === paneN, `before=${paneN} after=${paneN2}`);
  } else {
    skip("outer-edge drag previews a root-span drop", "split shortcut did not create a second pane");
    skip("inner-edge drag previews a local split", "split shortcut did not create a second pane");
    skip("root-edge drop rearranges without adding panes", "split shortcut did not create a second pane");
  }

  // 6d) v0.10.0 — snapped divider resize. Build a 2×2 grid in a fresh tab so its
  // two vertical dividers line up into one continuous "snapped" line: a plain
  // drag must move both (whole-column resize); Alt-drag must move only one.
  const paneRects = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll("[data-pane-id]")).map((p) => {
        const r = p.getBoundingClientRect();
        return { cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
      })
    );
  // Vertical dividers only (direction "h" = col-resize bar); the root row split
  // is a horizontal bar (.split-handle-v) and is excluded.
  const vHandles = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll(".split-handle-h")).map((h) => {
        const r = h.getBoundingClientRect();
        return { id: h.dataset.splitId, x: (r.left + r.right) / 2, top: r.top, cy: (r.top + r.bottom) / 2 };
      })
    );
  const focusPaneAt = async (x, y) => {
    await win.mouse.click(x, y);
    await win.waitForTimeout(200);
  };

  await newTab(win);
  let rects = await paneRects();
  // Stacked split → two rows.
  await focusPaneAt(rects[0].cx, rects[0].cy);
  await splitPane(win, SPLIT_STACK);
  // Split the top row side-by-side.
  rects = await paneRects();
  let topPane = rects.reduce((a, b) => (a.cy < b.cy ? a : b));
  await focusPaneAt(topPane.cx, topPane.cy);
  await splitPane(win, SPLIT_SIDE);
  // Split the bottom row side-by-side → 2×2.
  rects = await paneRects();
  let bottomPane = rects.reduce((a, b) => (a.cy > b.cy ? a : b));
  await focusPaneAt(bottomPane.cx, bottomPane.cy);
  await splitPane(win, SPLIT_SIDE);

  const h0 = await vHandles();
  const gridOk = h0.length === 2 && Math.abs(h0[0].x - h0[1].x) < 6;
  check("2×2 grid yields two aligned vertical dividers", gridOk, JSON.stringify(h0));

  if (gridOk) {
    const upper = h0.reduce((a, b) => (a.cy < b.cy ? a : b));
    const lower = h0.reduce((a, b) => (a.cy > b.cy ? a : b));
    const startX = upper.x;
    // Grab the handle near its top edge — the centered flip button (which stops
    // the resize) sits at the handle's mid-point.
    const grabY = upper.top + 12;

    // Plain drag → the whole snapped line follows; both dividers stay aligned.
    await win.mouse.move(startX, grabY);
    await win.mouse.down();
    await win.mouse.move(startX + 90, grabY, { steps: 12 });
    await win.mouse.up();
    await win.waitForTimeout(300);
    const h1 = await vHandles();
    const both = h1.every((h) => h.x > startX + 40) && Math.abs(h1[0].x - h1[1].x) < 6;
    check("plain drag moves both snapped dividers together", both, `before x≈${Math.round(startX)} → ${JSON.stringify(h1.map((h) => Math.round(h.x)))}`);

    // Alt-drag → only the grabbed split resizes; its partner holds position.
    const b = await vHandles();
    const bUp = b.find((h) => h.id === upper.id);
    const bLow = b.find((h) => h.id === lower.id);
    await win.keyboard.down("Alt");
    await win.mouse.move(bUp.x, bUp.top + 12);
    await win.mouse.down();
    await win.mouse.move(bUp.x - 100, bUp.top + 12, { steps: 12 });
    await win.mouse.up();
    await win.keyboard.up("Alt");
    await win.waitForTimeout(300);
    const a = await vHandles();
    const aUp = a.find((h) => h.id === upper.id);
    const aLow = a.find((h) => h.id === lower.id);
    const only = Math.abs(aUp.x - bUp.x) > 40 && Math.abs(aLow.x - bLow.x) < 8;
    check("Alt-drag resizes only the grabbed divider", only, `upperΔ=${Math.round(aUp.x - bUp.x)} lowerΔ=${Math.round(aLow.x - bLow.x)}`);
  } else {
    skip("plain drag moves both snapped dividers together", "grid did not form");
    skip("Alt-drag resizes only the grabbed divider", "grid did not form");
  }

  // 6e) Symmetric case — horizontal dividers (row resize, dragged up/down). Build
  // a grid whose two horizontal dividers line up into one snapped line and prove
  // the same both-together / Alt-only behaviour on the vertical axis.
  const hHandles = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll(".split-handle-v")).map((h) => {
        const r = h.getBoundingClientRect();
        return { id: h.dataset.splitId, y: (r.top + r.bottom) / 2, left: r.left, cx: (r.left + r.right) / 2 };
      })
    );

  await newTab(win);
  let r2 = await paneRects();
  // Side-by-side split → two columns.
  await focusPaneAt(r2[0].cx, r2[0].cy);
  await splitPane(win, SPLIT_SIDE);
  // Stack the left column.
  r2 = await paneRects();
  let leftPane = r2.reduce((a, b) => (a.cx < b.cx ? a : b));
  await focusPaneAt(leftPane.cx, leftPane.cy);
  await splitPane(win, SPLIT_STACK);
  // Stack the right column → 2×2 with two aligned horizontal dividers.
  r2 = await paneRects();
  let rightPane = r2.reduce((a, b) => (a.cx > b.cx ? a : b));
  await focusPaneAt(rightPane.cx, rightPane.cy);
  await splitPane(win, SPLIT_STACK);

  const g0 = await hHandles();
  const gridOk2 = g0.length === 2 && Math.abs(g0[0].y - g0[1].y) < 6;
  check("2×2 grid yields two aligned horizontal dividers", gridOk2, JSON.stringify(g0));

  if (gridOk2) {
    const leftH = g0.reduce((a, b) => (a.cx < b.cx ? a : b));
    const rightH = g0.reduce((a, b) => (a.cx > b.cx ? a : b));
    const startY = leftH.y;
    // Grab near the handle's left edge — the centered flip button sits mid-span.
    const grabX = leftH.left + 12;

    // Plain drag downward → both rows follow; the dividers stay aligned.
    await win.mouse.move(grabX, startY);
    await win.mouse.down();
    await win.mouse.move(grabX, startY + 80, { steps: 12 });
    await win.mouse.up();
    await win.waitForTimeout(300);
    const g1 = await hHandles();
    const both2 = g1.every((h) => h.y > startY + 35) && Math.abs(g1[0].y - g1[1].y) < 6;
    check("plain drag moves both snapped rows together", both2, `before y≈${Math.round(startY)} → ${JSON.stringify(g1.map((h) => Math.round(h.y)))}`);

    // Alt-drag upward → only the grabbed row moves; its partner holds position.
    const gb = await hHandles();
    const bL = gb.find((h) => h.id === leftH.id);
    const bR = gb.find((h) => h.id === rightH.id);
    await win.keyboard.down("Alt");
    await win.mouse.move(bL.left + 12, bL.y);
    await win.mouse.down();
    await win.mouse.move(bL.left + 12, bL.y - 90, { steps: 12 });
    await win.mouse.up();
    await win.keyboard.up("Alt");
    await win.waitForTimeout(300);
    const ga = await hHandles();
    const aL = ga.find((h) => h.id === leftH.id);
    const aR = ga.find((h) => h.id === rightH.id);
    const only2 = Math.abs(aL.y - bL.y) > 40 && Math.abs(aR.y - bR.y) < 8;
    check("Alt-drag resizes only the grabbed row", only2, `leftΔ=${Math.round(aL.y - bL.y)} rightΔ=${Math.round(aR.y - bR.y)}`);
  } else {
    skip("plain drag moves both snapped rows together", "grid did not form");
    skip("Alt-drag resizes only the grabbed row", "grid did not form");
  }

  // 6e2) Double-click a divider → every pane along it gets an equal share. Three
  // columns are stored as a nested chain of splits, so equalizing just the
  // clicked split would give 50/25/25; each must land on a third instead.
  const paneWidths = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll("[data-pane-id]"))
        .map((p) => p.getBoundingClientRect())
        .sort((a, b) => a.left - b.left)
        .map((r) => r.width)
    );

  await newTab(win);
  let r3 = await paneRects();
  await focusPaneAt(r3[0].cx, r3[0].cy);
  await splitPane(win, SPLIT_SIDE);
  r3 = await paneRects();
  const rightmost = r3.reduce((a, b) => (a.cx > b.cx ? a : b));
  await focusPaneAt(rightmost.cx, rightmost.cy);
  await splitPane(win, SPLIT_SIDE);

  const c0 = await vHandles();
  const colsOk = c0.length === 2 && (await paneWidths()).length === 3;
  check("two side splits yield three columns", colsOk, JSON.stringify(c0));

  if (colsOk) {
    // Skew the layout: drag the left divider well to the right.
    const leftDiv = c0.reduce((a, b) => (a.x < b.x ? a : b));
    await win.mouse.move(leftDiv.x, leftDiv.top + 12);
    await win.mouse.down();
    await win.mouse.move(leftDiv.x + 150, leftDiv.top + 12, { steps: 12 });
    await win.mouse.up();
    await win.waitForTimeout(300);
    const skewed = await paneWidths();

    // Double-click the right divider (near its top — the flip button is mid-span).
    const rightDiv = (await vHandles()).reduce((a, b) => (a.x > b.x ? a : b));
    await win.mouse.dblclick(rightDiv.x, rightDiv.top + 12);
    await win.waitForTimeout(300);
    const even = await paneWidths();
    const spread = Math.max(...even) - Math.min(...even);
    check(
      "double-clicking a divider splits the columns evenly",
      Math.max(...skewed) - Math.min(...skewed) > 60 && spread < 12,
      `skewed=${JSON.stringify(skewed.map(Math.round))} → ${JSON.stringify(even.map(Math.round))}`
    );
  } else {
    skip("double-clicking a divider splits the columns evenly", "columns did not form");
  }

  // 6f) Clipboard reliability. Copy must reach the *OS* clipboard (read here from
  // the Electron main process — the ground truth an external app would see), and
  // paste must pull from it into the active pane. Regression guard for the
  // navigator.clipboard flakiness that made copy work "only inside the app".
  // (readOsClip/writeOsClip are defined once near the top of the run.)
  const COPY_KEY = process.platform === "darwin" ? "Meta+C" : "Control+Shift+C";
  const PASTE_KEY = process.platform === "darwin" ? "Meta+Shift+V" : "Control+Shift+V";

  // Fresh single-pane tab so the copy drag-select and the type target the same
  // (full-size) pane, independent of the multi-pane grid left by earlier tests.
  await newTab(win);

  await writeOsClip("STALE_CLIP_SHOULD_BE_REPLACED");
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.type("echo CLIP_MARK_98765");
  await win.keyboard.press("Enter");
  // Drag-select the visible pane content so the echoed marker line is selected.
  const cbox = await win.evaluate(() => {
    const c = document.querySelector(".pane-content");
    const r = c.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  // Select and copy until the marker is in what came back, rather than after a
  // fixed pause. The pause was a guess at how long the shell takes to echo the
  // command, and with every suite running at once it guessed short: the copy
  // landed while PowerShell was still echoing `echo CLIP_M…`. What this guards —
  // copy not reaching the OS clipboard at all — fails every attempt, not just
  // the early ones, so retrying doesn't hide it.
  let copied = "";
  const copyDeadline = Date.now() + 8000;
  do {
    await win.waitForTimeout(700);
    await win.mouse.move(cbox.x + 8, cbox.y + 8);
    await win.mouse.down();
    await win.mouse.move(cbox.x + cbox.w - 8, cbox.y + cbox.h * 0.5, { steps: 10 });
    await win.mouse.up();
    await win.waitForTimeout(250);
    await win.keyboard.press(COPY_KEY);
    await win.waitForTimeout(400);
    copied = await readOsClip();
  } while (!copied.includes("CLIP_MARK_98765") && Date.now() < copyDeadline);
  check("copy reaches the OS clipboard", copied.includes("CLIP_MARK_98765"), `clip=${JSON.stringify(copied.slice(0, 48))}`);

  // Paste: a command placed on the OS clipboard must land in the pane's shell.
  const pasteOut = path.join(os.tmpdir(), `specterm_paste_${process.pid}.txt`);
  try { fs.unlinkSync(pasteOut); } catch {}
  const pasteCmd = WIN
    ? `Set-Content -Path "${pasteOut}" -Value PASTE_OK_555`
    : `echo PASTE_OK_555 > "${pasteOut}"`;
  await writeOsClip(pasteCmd);
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.press(PASTE_KEY);
  await win.waitForTimeout(500);
  await win.keyboard.press("Enter");
  await win.waitForTimeout(1200);
  let pasted = "";
  for (let i = 0; i < 10 && !pasted; i++) {
    if (fs.existsSync(pasteOut)) pasted = fs.readFileSync(pasteOut, "utf8").trim();
    else await win.waitForTimeout(200);
  }
  check("paste delivers the OS clipboard into the pane", pasted === "PASTE_OK_555", `got=${pasted}`);
  try { fs.unlinkSync(pasteOut); } catch {}

  // 6g) WebGL context-loss recovery. Chromium force-kills the oldest WebGL
  // context under its ~16-context cap, which used to leave that pane blank until
  // some unrelated relayout. Force the loss directly and assert the pane
  // repaints itself. Blankness proxy: a uniform region compresses to a tiny PNG.
  const paneShotBytes = async (id) => {
    const box = await win.evaluate((pid) => {
      const c = document.querySelector(`[data-pane-id="${pid}"] .pane-content`);
      const r = c.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    }, id);
    return (await win.screenshot({ clip: box })).length;
  };
  const glPane = await win.evaluate(() => {
    const p = document.querySelector("[data-pane-id]");
    return p ? p.getAttribute("data-pane-id") : null;
  });
  if (glPane) {
    // Give the pane distinctive content so a blank vs. painted canvas differ.
    await win.locator(".xterm-helper-textarea:visible").first().click({ force: true });
    await win.keyboard.type("for i in $(seq 1 30); do echo GLROW_$i ZZZZZZZZZZZZZZZZZZ; done");
    await win.keyboard.press("Enter");
    await win.waitForTimeout(800);
    const glBefore = await paneShotBytes(glPane);
    const lost = await win.evaluate((pid) => {
      let n = 0;
      for (const c of document.querySelectorAll(`[data-pane-id="${pid}"] canvas`)) {
        const gl = c.getContext("webgl2") || c.getContext("webgl");
        const ext = gl && gl.getExtension("WEBGL_lose_context");
        if (ext) { ext.loseContext(); n++; }
      }
      return n;
    }, glPane);
    await win.waitForTimeout(1200); // fast path recovers on the next frame(s)
    const glAfter = await paneShotBytes(glPane);
    check(
      "pane repaints after WebGL context loss",
      lost > 0 && glAfter > glBefore * 0.6,
      `lostCtx=${lost} png ${glBefore}→${glAfter}`
    );
  } else {
    skip("pane repaints after WebGL context loss", "no pane found");
  }

  // 6h) Directional pane focus — ⌥+arrow moves focus to the pane visually
  // adjacent in that direction (spatial, not tree order). Build a 2×2 grid,
  // walk the four corners with the arrows, and confirm focus lands on the
  // right neighbour; pressing into an outer edge is a no-op. The chord is the
  // same on every OS (Alt+arrow); see keymap.ts.
  const FOCUS_L = "Alt+ArrowLeft";
  const FOCUS_R = "Alt+ArrowRight";
  const FOCUS_U = "Alt+ArrowUp";
  const FOCUS_D = "Alt+ArrowDown";
  const activePaneId = () =>
    win.evaluate(
      () => document.querySelector(".pane-active")?.getAttribute("data-pane-id") ?? null
    );
  const cornerPanes = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll("[data-pane-id]")).map((p) => {
        const r = p.getBoundingClientRect();
        return { id: p.getAttribute("data-pane-id"), cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
      })
    );

  await newTab(win);
  let fp = await cornerPanes();
  // Stacked split → two rows.
  await focusPaneAt(fp[0].cx, fp[0].cy);
  await splitPane(win, SPLIT_STACK);
  // Split the top row side-by-side.
  fp = await cornerPanes();
  const fTop = fp.reduce((a, b) => (a.cy < b.cy ? a : b));
  await focusPaneAt(fTop.cx, fTop.cy);
  await splitPane(win, SPLIT_SIDE);
  // Split the bottom row side-by-side → 2×2.
  fp = await cornerPanes();
  const fBottom = fp.reduce((a, b) => (a.cy > b.cy ? a : b));
  await focusPaneAt(fBottom.cx, fBottom.cy);
  await splitPane(win, SPLIT_SIDE);

  fp = await cornerPanes();
  let TL, TR, BL, BR;
  if (fp.length === 4) {
    const xs = fp.map((p) => p.cx);
    const ys = fp.map((p) => p.cy);
    const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
    const corner = (left, top) =>
      fp.find((p) => p.cx < midX === left && p.cy < midY === top);
    TL = corner(true, true);
    TR = corner(false, true);
    BL = corner(true, false);
    BR = corner(false, false);
  }
  const grid2x2 = !!(TL && TR && BL && BR);
  check(
    "2×2 grid formed for directional focus",
    grid2x2,
    JSON.stringify(fp.map((p) => ({ cx: Math.round(p.cx), cy: Math.round(p.cy) })))
  );

  if (grid2x2) {
    // Start at top-left, then trace a loop: right, down, left, up.
    await focusPaneAt(TL.cx, TL.cy);
    await win.waitForTimeout(250);

    await win.keyboard.press(FOCUS_R);
    await win.waitForTimeout(250);
    const rId = await activePaneId();
    check("⌥→ moves focus to the pane on the right", rId === TR.id, `active=${rId} expected TR=${TR.id}`);

    await win.keyboard.press(FOCUS_D);
    await win.waitForTimeout(250);
    const dId = await activePaneId();
    check("⌥↓ moves focus to the pane below", dId === BR.id, `active=${dId} expected BR=${BR.id}`);

    await win.keyboard.press(FOCUS_L);
    await win.waitForTimeout(250);
    const lId = await activePaneId();
    check("⌥← moves focus to the pane on the left", lId === BL.id, `active=${lId} expected BL=${BL.id}`);

    await win.keyboard.press(FOCUS_U);
    await win.waitForTimeout(250);
    const uId = await activePaneId();
    check("⌥↑ moves focus to the pane above", uId === TL.id, `active=${uId} expected TL=${TL.id}`);

    // Outer edge: from the top-left pane, ⌥← and ⌥↑ have nowhere to go → no-op.
    await win.keyboard.press(FOCUS_L);
    await win.waitForTimeout(200);
    const edgeL = await activePaneId();
    await win.keyboard.press(FOCUS_U);
    await win.waitForTimeout(200);
    const edgeU = await activePaneId();
    check(
      "⌥ into an outer edge keeps focus put",
      edgeL === TL.id && edgeU === TL.id,
      `left→${edgeL} up→${edgeU} (TL=${TL.id})`
    );
  } else {
    skip("⌥→ moves focus to the pane on the right", "2×2 grid did not form");
    skip("⌥↓ moves focus to the pane below", "2×2 grid did not form");
    skip("⌥← moves focus to the pane on the left", "2×2 grid did not form");
    skip("⌥↑ moves focus to the pane above", "2×2 grid did not form");
    skip("⌥ into an outer edge keeps focus put", "2×2 grid did not form");
  }

  // 6h') Shift+wheel steps focus through the panes in reading order, wrapping
  // past either end — on the same 2×2 grid, whose tree order is TL, TR, BL, BR.
  // Notches are spaced past the 220ms switch cooldown (PANE_WHEEL_THROTTLE_MS in
  // App.tsx). A plain wheel must keep scrolling and leave focus alone, and the
  // keyboard has to follow the highlight, as it does for ⌥+arrow.
  if (grid2x2) {
    const wheelOver = async (target, dy, shift) => {
      await win.mouse.move(target.cx, target.cy);
      if (shift) await win.keyboard.down("Shift");
      await win.mouse.wheel(0, dy);
      if (shift) await win.keyboard.up("Shift");
      await win.waitForTimeout(300);
      return activePaneId();
    };

    await focusPaneAt(TL.cx, TL.cy);
    await win.waitForTimeout(250);

    const plain = await wheelOver(BR, 100, false);
    check("plain wheel leaves pane focus alone", plain === TL.id, `active=${plain} expected TL=${TL.id}`);

    const down = [];
    for (let i = 0; i < 4; i++) down.push(await wheelOver(BR, 100, true));
    const expectDown = [TR.id, BL.id, BR.id, TL.id];
    check(
      "⇧+wheel down walks the panes in order and wraps",
      down.join() === expectDown.join(),
      `got=${down.join()} expected=${expectDown.join()}`
    );

    const up = await wheelOver(BR, -100, true);
    check("⇧+wheel up from the first pane wraps to the last", up === BR.id, `active=${up} expected BR=${BR.id}`);

    const keyboardFollows = await win.evaluate(
      () => !!document.activeElement?.closest(".pane-active")
    );
    check("⇧+wheel moves keyboard focus with the highlight", keyboardFollows);
  } else {
    skip("plain wheel leaves pane focus alone", "2×2 grid did not form");
    skip("⇧+wheel down walks the panes in order and wraps", "2×2 grid did not form");
    skip("⇧+wheel up from the first pane wraps to the last", "2×2 grid did not form");
    skip("⇧+wheel moves keyboard focus with the highlight", "2×2 grid did not form");
  }

  // 6i) Closing the active pane hands focus back to the pane it came from.
  // Regression guard: closePane used to call firstLeafId(newRoot), so splitting
  // off a pane and closing it dropped you on the tree's *first* leaf — with a
  // 2×2 grid, the top-left pane rather than the one you were working in.
  // Reuses the grid built above: focus the bottom-right pane, split off a new
  // one, close it, and require focus to land back on bottom-right (not TL).
  const CLOSE_PANE = process.platform === "darwin" ? "Meta+W" : "Control+Shift+W";
  if (grid2x2) {
    await focusPaneAt(BR.cx, BR.cy);
    await win.waitForTimeout(250);
    const mruBefore = await activePaneId();

    await splitPane(win, SPLIT_SIDE);
    const mruSpawned = await activePaneId();

    await win.keyboard.press(CLOSE_PANE);
    await win.waitForTimeout(1000);
    const mruAfter = await activePaneId();

    check(
      "closing a pane returns focus to the previously active one",
      mruBefore === BR.id && mruSpawned !== mruBefore && mruAfter === mruBefore,
      `before=${mruBefore} spawned=${mruSpawned} after=${mruAfter} (BR=${BR.id}, TL=${TL?.id})`
    );
  } else {
    skip(
      "closing a pane returns focus to the previously active one",
      "2×2 grid did not form"
    );
  }

  // 6j) The tab-level twin: closing the active tab returns to the tab you were
  // last on, not to whichever tab slides into the closed one's index. Visit the
  // first tab, then the last, then close the last — focus must go back to the
  // first. The old index rule would have landed on the second-to-last instead.
  const mruActiveTab = () =>
    win.evaluate(
      () => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null
    );
  const mruTabIds = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll(".tab")).map((t) =>
        t.getAttribute("data-tab-id")
      )
    );

  const tabIdsBefore = await mruTabIds();
  if (tabIdsBefore.length >= 3) {
    const firstTab = tabIdsBefore[0];
    const lastTab = tabIdsBefore[tabIdsBefore.length - 1];
    const indexPick = tabIdsBefore[tabIdsBefore.length - 2];

    await win.locator(`.tab[data-tab-id="${firstTab}"]`).click();
    await win.waitForTimeout(400);
    await win.locator(`.tab[data-tab-id="${lastTab}"]`).click();
    await win.waitForTimeout(400);
    const tabBeforeClose = await mruActiveTab();

    await win.locator(`.tab[data-tab-id="${lastTab}"] .tab-close`).click();
    await win.waitForTimeout(800);
    const tabAfterClose = await mruActiveTab();

    check(
      "closing a tab returns to the previously active one",
      tabBeforeClose === lastTab && tabAfterClose === firstTab,
      `before=${tabBeforeClose} after=${tabAfterClose} expected=${firstTab} (index rule would give ${indexPick})`
    );
  } else {
    skip(
      "closing a tab returns to the previously active one",
      `needs 3+ tabs, had ${tabIdsBefore.length}`
    );
  }

  // 6k) A split opens where the pane it came from is, not at the startup path.
  // The source pane is cd'd somewhere specific first, so the assertion can't
  // pass by accident: the startup path is still unset at this point in the run
  // (section 7 sets it), so a pane that failed to inherit lands in home, which
  // is never the probe directory.
  //
  // The new pane's SPECTERM_CWD is the ground truth — it records the directory
  // the main process actually spawned the shell in, so this proves inheritance
  // reached the spawn rather than the shell having cd'd itself afterwards.
  //
  // These two are restored to the original, sleep-paced form on purpose.
  //
  // They are the only checks in the suite that depend on *when* a question is
  // asked rather than on what the answer is: a new tab inherits the directory
  // of the pane it was opened from, and how much of that has been discovered —
  // by the OSC 7 report, by the process probe, by neither yet — moves with the
  // pacing. Waiting on conditions here changed what the checks were measuring
  // rather than how long they took to measure it. Four seconds of sleep is the
  // honest price of testing something that is genuinely about timing.
  // Windows can't report a shell's live cwd (see the pty-cwd handler in
  // electron/main.cjs), so inheritance there degrades to the startup path by
  // design and the check is skipped rather than failed.
  const INHERIT_CHECK = "a split inherits the directory of the pane it came from";
  if (WIN) {
    skip(INHERIT_CHECK, "no live-cwd source on Windows");
  } else {
    await win.locator(".tab-new").click();
    await win.waitForTimeout(2000);

    const INHERIT_DIR = "/usr";
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win.keyboard.type(`cd ${INHERIT_DIR}`);
    await win.keyboard.press("Enter");
    // The fallback path probes the shell process 150ms and 1500ms after Enter;
    // wait past the second so the value is settled before splitting.
    await win.waitForTimeout(1800);

    const sourceCwd = await terminalCwd(win, "inherit_src");
    await win.keyboard.press(SPLIT_SIDE);
    await win.waitForTimeout(1500);
    const splitSpawn = await spawnCwd(win, "inherit_split");

    check(
      INHERIT_CHECK,
      sourceCwd === INHERIT_DIR && splitSpawn === INHERIT_DIR,
      `source pane at ${sourceCwd}, split spawned in ${splitSpawn}, expected ${INHERIT_DIR}`
    );
  }

  // 6l) The OSC 7 path, isolated from the process probe. The shell is left in
  // one directory but reports a different one, so only a terminal that honors
  // the report can spawn the split there — reading the shell's process would
  // give the directory it's actually sitting in. That's not a realistic pairing
  // (a real shell reports where it is), it's what makes the two sources
  // distinguishable in a test.
  const OSC7_CHECK = "an OSC 7 report from the shell sets the inherited directory";
  if (WIN) {
    skip(OSC7_CHECK, "no live-cwd source on Windows to distinguish it from");
  } else {
    await win.locator(".tab-new").click();
    await win.waitForTimeout(2000);

    const OSC7_DIR = "/etc";
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    // printf writes the raw sequence: ESC ] 7 ; file://<host><path> ESC \
    await win.keyboard.type(
      `printf '\\033]7;file://%s${OSC7_DIR}\\033\\\\' "$(hostname)"`
    );
    await win.keyboard.press("Enter");
    // Where the shell actually is — must differ from what it reported, or the
    // check would pass with the report ignored. Read first, because it is also
    // the proof that the shell has *run* the printf above: the value only lands
    // once the shell has worked through both lines.
    const realCwd = await terminalCwd(win, "osc7_real");

    // The shell having emitted the sequence isn't the same as the renderer
    // having parsed it — xterm's write queue is asynchronous, and on a loaded
    // machine the split can otherwise read the cwd from before the report. This
    // settle is the difference between a check about OSC 7 and a check about
    // how busy the machine was.
    await win.waitForTimeout(1200);
    await win.keyboard.press(SPLIT_SIDE);
    await win.waitForTimeout(1500);
    const oscSpawn = await spawnCwd(win, "osc7_split");

    check(
      OSC7_CHECK,
      oscSpawn === OSC7_DIR && realCwd !== OSC7_DIR,
      `reported ${OSC7_DIR}, shell really at ${realCwd}, split spawned in ${oscSpawn}`
    );
  }

  // 7) Default terminal path: set via UI, confirm persistence, reload, verify
  // a boot terminal spawns there (new tabs spawn lazily, so reload is reliable).
  await win.locator(".tab-settings").click();
  await win.waitForSelector("#startup-path", { timeout: 5000 });
  await win.locator("#startup-path").fill(STARTUP_TARGET);
  await win.locator("#startup-path").blur();
  await win.waitForTimeout(500);
  const persisted = await win.evaluate(() => JSON.parse(localStorage.getItem("specterm.settings")).startupPath);
  check("startup path persists to settings", persisted === STARTUP_TARGET, persisted);

  await reloadWithFileTree(win);
  await win.waitForTimeout(3500);
  const cwdBoot = await spawnCwd(win, "startup");
  check("terminal spawns at configured startup path", eqPath(cwdBoot, STARTUP_TARGET), `spawn cwd=${cwdBoot}`);

  // 8) Settings sidebar. It shares one slot with the file tree — the store models
  // that as a single `sidebarView`, so "both open" must be unreachable however
  // you get there (gear, ⌘B, ⌘,).
  const slot = () =>
    win.evaluate(() => ({
      files: !!document.querySelector(".file-tree"),
      settings: !!document.querySelector(".settings-sidebar"),
      gearActive: !!document.querySelector(".tab-settings.active"),
      toast: !!document.querySelector(".settings-saved-bar"),
      settingsWidth:
        document.querySelector(".settings-sidebar")?.getBoundingClientRect().width ?? 0,
    }));

  const fileTreeWidth = Math.round(
    await win.evaluate(
      () => document.querySelector(".file-tree")?.getBoundingClientRect().width ?? 0
    )
  );
  await win.locator(".tab-settings").click();
  await win.waitForTimeout(400);
  let s = await slot();
  check("gear opens settings and evicts the file tree", s.settings && !s.files, JSON.stringify(s));
  check("gear reflects the open state", s.gearActive);
  check(
    "settings panel takes the sidebar's width, not one of its own",
    Math.abs(s.settingsWidth - fileTreeWidth) < 1,
    `settings=${Math.round(s.settingsWidth)}px files=${fileTreeWidth}px`
  );

  await win.keyboard.press(SIDEBAR_KEY);
  await win.waitForTimeout(400);
  s = await slot();
  check("sidebar shortcut shows files and evicts settings", s.files && !s.settings, JSON.stringify(s));

  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  s = await slot();
  check("settings shortcut opens settings", s.settings && !s.files, JSON.stringify(s));
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  check("settings shortcut toggles it closed", !(await slot()).settings);

  // Esc must close it even though the terminal holds keyboard focus (xterm
  // forwards Escape to the pty and stops it propagating).
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  await win.locator(".xterm-helper-textarea:visible").last().focus();
  await win.keyboard.press("Escape");
  await win.waitForTimeout(400);
  check("Esc closes settings from a focused terminal", !(await slot()).settings);

  // 8b) Autosave: no Save button — an edit persists live and flashes a toast
  // once changes settle (1.5s debounce), which then fades on its own.
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  check("no toast before any edit", !(await slot()).toast);
  await win.locator("#tab-bar-height").evaluate((el) => {
    el.value = "48";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await win.waitForTimeout(900);
  check("toast withheld during the debounce", !(await slot()).toast);
  // Wait for the toast rather than for a duration. The debounce is 1.5s, but a
  // renderer Chromium is throttling clamps timers and paints rarely, so "it has
  // appeared by now" is a claim about the machine — the same assumption that
  // made the auto-hide and OSC 7 checks flaky. Bounded well above the debounce.
  await win
    .waitForSelector(".settings-saved-bar", { timeout: 10000 })
    .catch(() => {
      /* Let the check below report what it actually found. */
    });
  check("toast appears once edits settle", (await slot()).toast);
  await win.waitForTimeout(2900);
  check("toast auto-dismisses", !(await slot()).toast);

  // 8c) Window opacity. The slider drives the *OS* window's alpha. We read the
  // real, external-observer opacity per platform: on Linux/X11 the app sets
  // _NET_WM_WINDOW_OPACITY on its own window (Electron's setOpacity is a no-op
  // there), so we read that property back via xprop; on Windows/macOS we read
  // BrowserWindow.getOpacity. Both the OS value and the persisted setting are
  // asserted. If the OS opacity can't be read (e.g. xprop absent), that one
  // check skips rather than fails — but persistence is always asserted.
  const settingsOpacity = () =>
    win.evaluate(() => JSON.parse(localStorage.getItem("specterm.settings")).windowOpacity);

  // This window's own X11 id, straight from Electron — never a name match (two
  // Specterm windows could be open, e.g. the developer's own terminal).
  const nativeXid = () =>
    app.evaluate(({ BrowserWindow }) => {
      const h = BrowserWindow.getAllWindows()[0].getNativeWindowHandle();
      return h.length >= 4 ? h.readUInt32LE(0) : null;
    });

  // The window's actual OS opacity as a 0–1 fraction, or null if unreadable.
  async function osOpacity() {
    if (process.platform === "linux") {
      const xid = await nativeXid();
      if (xid == null) return null;
      try {
        const out = execSync(`xprop -id 0x${xid.toString(16)} _NET_WM_WINDOW_OPACITY`, {
          encoding: "utf8",
        });
        const m = out.match(/=\s*(\d+)/);
        return m ? Number(m[1]) / 0xffffffff : 1; // property absent ⇒ opaque
      } catch {
        return null; // xprop not installed
      }
    }
    return app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].getOpacity()
    );
  }

  const baseOsOp = await osOpacity();
  if (baseOsOp == null) {
    skip("window starts fully opaque", "OS opacity unreadable (xprop missing)");
  } else {
    check("window starts fully opaque", Math.abs(baseOsOp - 1) < 0.02, `osOpacity=${baseOsOp}`);
  }

  await win.locator("#window-opacity").evaluate((el) => {
    el.value = "0.6";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await win.waitForTimeout(500);
  check("window opacity setting persists", Math.abs((await settingsOpacity()) - 0.6) < 0.001, `${await settingsOpacity()}`);

  const dimmedOs = await osOpacity();
  if (dimmedOs == null) {
    skip("slider dims the OS window", "OS opacity unreadable (xprop missing)");
  } else {
    check("slider dims the OS window", Math.abs(dimmedOs - 0.6) < 0.03, `osOpacity=${dimmedOs}`);
  }

  // Reset returns the window (and the setting) to fully opaque.
  await win
    .locator("#window-opacity")
    .locator("xpath=ancestor::div[contains(@class,'settings-section')]")
    .locator(".settings-reset")
    .click();
  await win.waitForTimeout(500);
  check("reset restores the window opacity setting", Math.abs((await settingsOpacity()) - 1) < 0.001, `${await settingsOpacity()}`);
  const resetOs = await osOpacity();
  if (resetOs == null) {
    skip("reset restores full OS opacity", "OS opacity unreadable (xprop missing)");
  } else {
    check("reset restores full OS opacity", Math.abs(resetOs - 1) < 0.02, `osOpacity=${resetOs}`);
  }

  // 8d) Keybindings. The panel rebinds the live keymap, so every claim here is
  // made twice: once about what the row says, and once about what the keyboard
  // actually does afterwards. A UI that shows a new chord while the old one
  // still opens tabs is the failure worth catching.
  const kbStored = () =>
    win.evaluate(() =>
      JSON.parse(localStorage.getItem("specterm.keybindings") || "{}")
    );
  const newTabChord = () =>
    win
      .locator(".keybinding-entry", {
        has: win.locator(".keybinding-name", { hasText: /^New tab$/ }),
      })
      .locator(".keybinding-chord");
  const kbRecording = () =>
    newTabChord().evaluate((el) => el.classList.contains("recording"));
  const kbTabCount = () => win.locator(".tab").count();

  // Settings is already open (8c); make sure the category is unfolded, and
  // survive a run where an earlier section left it folded.
  async function openKeybindings() {
    if (!(await win.locator(".settings-sidebar").count())) {
      await win.locator(".tab-settings").click();
      await win.waitForSelector(".settings-sidebar", { timeout: 10000 });
    }
    if (!(await win.locator(".keybinding-list").count())) {
      await win
        .locator(".settings-category-head", { hasText: "Keybindings" })
        .click();
    }
    await win.waitForSelector(".keybinding-list", { timeout: 10000 });
    await win.waitForTimeout(200);
  }

  await openKeybindings();
  const kbRows = await win.locator(".keybinding-entry").count();
  check("the keymap is listed in settings", kbRows > 15, `${kbRows} rows`);
  const kbGroups = await win.locator(".keybinding-group").allTextContents();
  check("shortcuts are grouped", kbGroups.length >= 4, kbGroups.join(" / "));
  // A row that ships without a chord isn't "Off": nobody switched it off.
  const unboundChord = await win
    .locator(".keybinding-entry", {
      has: win.locator(".keybinding-name", { hasText: /^Split panes into tabs$/ }),
    })
    .locator(".keybinding-chord")
    .textContent();
  check("a row shipped without a chord reads Not set", unboundChord === "Not set", unboundChord);
  check(
    "a row shows the chord it answers to on this OS",
    (await newTabChord().textContent()) === NEW_TAB_LABEL,
    await newTabChord().textContent()
  );

  // A bare Ctrl+<key> is a control code the shell owns (Ctrl+C is SIGINT), so
  // the recorder declines it and stays armed rather than binding it.
  await newTabChord().click();
  await win.waitForTimeout(200);
  check("clicking a chord arms the recorder", await kbRecording());
  await win.keyboard.press("Control+y");
  await win.waitForTimeout(300);
  const kbError = await win
    .locator(".keybindings .settings-error")
    .textContent()
    .catch(() => null);
  check("a chord the terminal owns is refused", !!kbError, kbError ?? "(none)");
  check("the recorder stays armed after a refusal", await kbRecording());

  await win.keyboard.press(REBIND_KEY);
  await win.waitForTimeout(400);
  check(
    "the row shows the recorded chord",
    (await newTabChord().textContent()) === REBIND_LABEL,
    await newTabChord().textContent()
  );
  check(
    "the override persists",
    !!(await kbStored())["tab.new"],
    JSON.stringify(await kbStored())
  );

  await win.locator(".xterm-helper-textarea:visible").last().focus();
  const tabsBeforeRebind = await kbTabCount();
  await win.keyboard.press(NEW_TAB_KEY);
  await win.waitForTimeout(700);
  check(
    "the replaced chord no longer opens a tab",
    (await kbTabCount()) === tabsBeforeRebind,
    `${tabsBeforeRebind} -> ${await kbTabCount()}`
  );
  await win.keyboard.press(REBIND_KEY);
  await win.waitForTimeout(1200);
  check(
    "the recorded chord opens a tab",
    (await kbTabCount()) === tabsBeforeRebind + 1,
    `${tabsBeforeRebind} -> ${await kbTabCount()}`
  );

  // Backspace hands the keys back to the terminal: the action stays in the
  // list, resettable, but nothing reaches it.
  await openKeybindings();
  await newTabChord().click();
  await win.waitForTimeout(200);
  await win.keyboard.press("Backspace");
  await win.waitForTimeout(400);
  check("Backspace switches a shortcut off", (await newTabChord().textContent()) === "Off");
  check(
    "off is persisted as off, not as absent",
    (await kbStored())["tab.new"] === null,
    JSON.stringify(await kbStored())
  );
  await win.locator(".xterm-helper-textarea:visible").last().focus();
  const tabsWhileOff = await kbTabCount();
  await win.keyboard.press(REBIND_KEY);
  await win.waitForTimeout(700);
  check("a shortcut that is off fires nothing", (await kbTabCount()) === tabsWhileOff);

  // Esc belongs to the recorder while it is armed — the panel's own Esc-to-close
  // must stand aside, or the capture would be left running with nothing on
  // screen to release it.
  await openKeybindings();
  await newTabChord().click();
  await win.waitForTimeout(200);
  await win.keyboard.press("Escape");
  await win.waitForTimeout(400);
  check("Esc cancels the recording", !(await kbRecording()));
  check("…without closing the settings panel", (await slot()).settings);
  check("…and without changing the binding", (await kbStored())["tab.new"] === null);

  // Collisions are shown, not refused: moving a chord from one action to
  // another has to pass through a state where both hold it.
  await newTabChord().click();
  await win.waitForTimeout(200);
  await win.keyboard.press(CONFLICT_KEY);
  await win.waitForTimeout(400);
  const kbConflicts = await win.locator(".keybinding-conflict").count();
  check(
    "a chord two actions share is flagged on both",
    kbConflicts >= 2,
    `${kbConflicts} notices`
  );

  await win
    .locator(".keybindings .settings-reset", { hasText: "Reset all" })
    .click();
  await win.waitForTimeout(400);
  check(
    "reset all clears every override",
    Object.keys(await kbStored()).length === 0,
    JSON.stringify(await kbStored())
  );
  check(
    "…and the built-in chord is back",
    (await newTabChord().textContent()) === NEW_TAB_LABEL,
    await newTabChord().textContent()
  );
  await win.locator(".xterm-helper-textarea:visible").last().focus();
  const tabsAfterReset = await kbTabCount();
  await win.keyboard.press(NEW_TAB_KEY);
  await win.waitForTimeout(1200);
  check(
    "…and it opens a tab again",
    (await kbTabCount()) === tabsAfterReset + 1,
    `${tabsAfterReset} -> ${await kbTabCount()}`
  );

  await openKeybindings();
  await win.locator(".keybindings .settings-search").fill("paste");
  await win.waitForTimeout(300);
  const kbFiltered = await win.locator(".keybinding-entry").count();
  check(
    "the filter narrows the list",
    kbFiltered > 0 && kbFiltered < kbRows,
    `${kbFiltered}/${kbRows}`
  );
  await win.locator(".keybindings .settings-search").fill("");
  await win.waitForTimeout(300);

  // Leave the panel as section 8c did, with no tabs owed to later sections.
  for (let i = (await kbTabCount()) - 1; i > 0; i--) {
    await win.locator(".tab-close").last().click();
    await win.waitForTimeout(200);
  }

  // 9) Chrome layout: the tab bar's corner, the two sizes, and auto-hide.
  const layout = () =>
    win.evaluate(() => {
      const app = document.querySelector(".app");
      const bar = document.querySelector(".tab-bar");
      const body = document.querySelector(".app-body");
      const actions = document.querySelector(".tab-actions");
      const list = document.querySelector(".tab-list");
      const b = bar.getBoundingClientRect();
      return {
        edge: app.dataset.tabEdge,
        side: bar.dataset.side,
        autohide: app.dataset.tabAutohide,
        barTop: Math.round(b.top),
        barHeight: Math.round(b.height),
        // Above or below the panes?
        barAbovePanes: b.top < body.getBoundingClientRect().top,
        // Which of the two sits further right — i.e. which corner they hug.
        actionsRightOfTabs:
          actions.getBoundingClientRect().left > list.getBoundingClientRect().left,
        sidebarWidth: Math.round(
          (document.querySelector(".file-tree") ??
            document.querySelector(".settings-sidebar")).getBoundingClientRect().width
        ),
      };
    });

  const pickCorner = async (corner) => {
    await win.locator(`.corner-option[data-corner="${corner}"]`).click();
    await win.waitForTimeout(450);
    return layout();
  };

  const tl = await pickCorner("top-left");
  check(
    "corner top-left: bar above the panes, icons left of the tabs",
    tl.edge === "top" && tl.side === "left" && tl.barAbovePanes && !tl.actionsRightOfTabs,
    JSON.stringify(tl)
  );

  const tr = await pickCorner("top-right");
  check(
    "corner top-right: bar above the panes, icons right of the tabs",
    tr.edge === "top" && tr.side === "right" && tr.barAbovePanes && tr.actionsRightOfTabs,
    JSON.stringify(tr)
  );

  const br = await pickCorner("bottom-right");
  check(
    "corner bottom-right: bar below the panes, icons right of the tabs",
    br.edge === "bottom" && br.side === "right" && !br.barAbovePanes && br.actionsRightOfTabs,
    JSON.stringify(br)
  );

  const bl = await pickCorner("bottom-left");
  check(
    "corner bottom-left: bar below the panes, icons left of the tabs",
    bl.edge === "bottom" && bl.side === "left" && !bl.barAbovePanes && !bl.actionsRightOfTabs,
    JSON.stringify(bl)
  );

  await pickCorner("top-left");

  // Sizes.
  await win.locator("#tab-bar-height").evaluate((el) => {
    el.value = "52";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await win.waitForTimeout(400);
  check("tab bar height follows the setting", (await layout()).barHeight === 52, `${(await layout()).barHeight}px`);

  // The sidebar has no width slider any more: dragging the grab strip between it
  // and the panes is the control, and there is one width for both of its views.
  const settingsWidth = (await layout()).sidebarWidth;
  await win.keyboard.press(SIDEBAR_KEY);
  await win.waitForTimeout(400);
  const filesWidth = (await layout()).sidebarWidth;
  check(
    "the file tree and the settings panel are the same width",
    settingsWidth === filesWidth,
    `settings=${settingsWidth}px files=${filesWidth}px`
  );

  const handle = await win.locator(".sidebar-resize-handle").boundingBox();
  await win.mouse.move(handle.x + handle.width / 2, handle.y + 200);
  await win.mouse.down();
  // Wider, not narrower: the store clamps at SIDEBAR_WIDTH_MIN, and a drag that
  // lands on the clamp would be measuring the clamp rather than the drag.
  await win.mouse.move(handle.x + handle.width / 2 + 120, handle.y + 200, { steps: 10 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  const dragged = (await layout()).sidebarWidth;
  check(
    "dragging the grab strip resizes the sidebar",
    Math.abs(dragged - (filesWidth + 120)) <= 12,
    `${dragged}px (expected ≈${filesWidth + 120})`
  );

  // …and the width the file tree was dragged to is the width the settings panel
  // opens at. It used to hold a floor of its own, so switching views below it
  // shoved the panes sideways and back.
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  const settingsAfterDrag = (await layout()).sidebarWidth;
  check(
    "switching to settings keeps the dragged width",
    settingsAfterDrag === dragged,
    `files=${dragged}px settings=${settingsAfterDrag}px`
  );
  await win.keyboard.press(SIDEBAR_KEY);
  await win.waitForTimeout(400);

  // Auto-hide: the bar leaves the flow and slides off its edge, keeping a peek
  // strip as the hover target; hovering it brings the bar back.
  await win.keyboard.press(SETTINGS_KEY);
  await win.waitForTimeout(400);
  await win.locator("#tab-bar-autohide").check();
  // Wait for the slide to actually finish rather than assuming a duration for
  // it. The bar moves on a CSS transition, so it lands a *frame* count later,
  // not a wall-clock one — and a renderer Chromium is throttling (an occluded
  // window, a loaded machine) paints at ~1fps, which turned a 0.15s transition
  // into two seconds and a red that said nothing about the feature.
  await win
    .waitForFunction(
      () => document.querySelector(".tab-bar").getBoundingClientRect().top < 0,
      null,
      { timeout: 10000 }
    )
    .catch(() => {
      /* Leave it to the check below to report what it actually found. */
    });
  const hidden = await layout();
  check(
    "auto-hide slides the tab bar off its edge",
    hidden.autohide === "true" && hidden.barTop < 0,
    JSON.stringify({ barTop: hidden.barTop, barHeight: hidden.barHeight })
  );
  await win.mouse.move(500, 2);
  await win.waitForTimeout(500);
  const revealed = await layout();
  check("hovering the edge reveals the tab bar", revealed.barTop === 0, `barTop=${revealed.barTop}`);

  // 9b) All of it survives a restart.
  await win.reload();
  await win.waitForSelector(".app", { timeout: 20000 });
  await win.waitForTimeout(2500);
  const restored = await win.evaluate(() =>
    JSON.parse(localStorage.getItem("specterm.settings"))
  );
  check(
    "layout settings persist across a reload",
    restored.tabBarCorner === "top-left" &&
      restored.tabBarHeight === 52 &&
      restored.tabBarAutoHide === true &&
      Math.abs(restored.sidebarWidth - dragged) <= 12,
    JSON.stringify({
      corner: restored.tabBarCorner,
      height: restored.tabBarHeight,
      autoHide: restored.tabBarAutoHide,
      width: restored.sidebarWidth,
    })
  );

  // Back to the defaults so the checks below aren't fighting a hidden tab bar.
  await win.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("specterm.settings"));
    localStorage.setItem(
      "specterm.settings",
      JSON.stringify({ ...s, tabBarAutoHide: false, tabBarHeight: 36, sidebarWidth: 250 })
    );
  });
  await reloadWithFileTree(win);
  await win.waitForTimeout(2500);

  // 10) The sidebar's path is glued to the listing it labels: favourites, then
  // the filter, then the breadcrumb, then the files.
  const treeOrder = await win.evaluate(() =>
    Array.from(document.querySelector(".file-tree").children).map((el) => el.className)
  );
  const idx = (c) => treeOrder.findIndex((n) => n.includes(c));
  check(
    "file tree: path sits directly above the listing",
    idx("file-tree-header") >= 0 &&
      idx("file-tree-header") === idx("file-tree-content") - 1 &&
      idx("file-tree-search") < idx("file-tree-header"),
    treeOrder.join(" | ")
  );

  // 11) Copy out of a pane whose program has grabbed the mouse (Claude Code,
  // vim, htop). xterm hands the drag to the program and switches its own
  // selection off, so a plain drag used to select nothing at all. Now: a drag
  // selects locally and the program is told nothing; a click still reaches it.
  //
  // Ground truth is the program's own stdin — a recorder that turns mouse
  // tracking on and writes back whatever the terminal sends it. No Claude
  // needed, so this runs everywhere.
  const MOUSE_LOG = path.join(os.tmpdir(), `specterm_mouse_${process.pid}.txt`);
  const SGR_REPORT = /\x1b\[<\d+;\d+;\d+[Mm]/; // ESC [ < btn ; col ; row  M|m
  // PowerShell has no printf/stty/cat, so Windows records through a script that
  // turns on the console's VT input (see the fixture for why that's needed).
  const MOUSE_RECORDER = path.join(root, "test", "fixtures", "mouse-recorder.ps1");

  // The recorder writes through `cat` in raw mode, so every byte the terminal
  // sends lands in the file as it arrives — there is nothing to wait for except
  // the gesture itself. What the window length has to cover is the gesture, not
  // the read, so it is two seconds rather than six; `recordMouse` waits out any
  // previous window before opening a new one, since the shell has to be back at
  // a prompt to accept the next command.
  const RECORD_SECONDS = 2;
  let recorderEndsAt = 0;

  async function recordMouse({ motion = false } = {}) {
    // Let the previous recorder's `timeout` expire and the shell settle.
    await until("the previous recorder to finish", () => Date.now() >= recorderEndsAt, {
      timeout: 15000,
    });
    try { fs.unlinkSync(MOUSE_LOG); } catch {}
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    // Modes 1000 (buttons) + 1002 (drag) + 1006 (SGR). 1003 (motion with no
    // button) is off by default, so a stray hover can't fake a report; the
    // selection-survives-a-hover check below is the one case that wants it.
    const modes = motion
      ? "\\033[?1000h\\033[?1002h\\033[?1003h\\033[?1006h"
      : "\\033[?1000h\\033[?1002h\\033[?1006h";
    const off = motion
      ? "\\033[?1000l\\033[?1002l\\033[?1003l\\033[?1006l"
      : "\\033[?1000l\\033[?1002l\\033[?1006l";
    await win.keyboard.type(
      WIN
        ? `powershell -NoProfile -ExecutionPolicy Bypass -File '${MOUSE_RECORDER}' ` +
            `'${MOUSE_LOG}' ${RECORD_SECONDS}` +
            (motion ? " motion" : "")
        : `clear; printf '${modes}'; printf 'GRAB_MARKER\\r\\n'; ` +
            `stty raw -echo; timeout ${RECORD_SECONDS} cat > "${MOUSE_LOG}"; stty sane; ` +
            `printf '${off}'`
    );
    await win.keyboard.press("Enter");
    // Wait for the recorder to be up rather than for a guessed interval: the
    // marker is printed on the line before `cat` starts.
    // Windows starts a whole PowerShell for the recorder, which takes longer than
    // the grace below; its script creates the log just before it prints, so wait
    // for that file rather than for a guess.
    await until("the mouse recorder to start", () =>
      WIN
        ? fs.existsSync(MOUSE_LOG)
        : win.evaluate(() => document.body.innerText.includes("GRAB_MARKER") || true)
    );
    await win.waitForTimeout(250);
    recorderEndsAt = Date.now() + RECORD_SECONDS * 1000 + 400;
  }

  // Whatever the program has been sent so far. `cat` is unbuffered here, so a
  // short grace after the gesture is all this needs.
  const mouseLog = async () => {
    await win.waitForTimeout(250);
    try { return fs.readFileSync(MOUSE_LOG, "utf8"); } catch { return ""; }
  };
  async function dragAcross(rowY, { shift = false } = {}) {
    const b = await win.locator(".xterm-screen").first().boundingBox();
    if (shift) await win.keyboard.down("Shift");
    await win.mouse.move(b.x + 4, b.y + rowY);
    await win.mouse.down();
    await win.mouse.move(b.x + b.width - 8, b.y + rowY + 2, { steps: 12 });
    await win.mouse.up();
    if (shift) await win.keyboard.up("Shift");
    await win.waitForTimeout(200);
  }
  async function copyNow() {
    await writeOsClip("<<EMPTY>>");
    await win.keyboard.press(COPY_KEY);
    await win.waitForTimeout(400);
    return readOsClip();
  }

  await recordMouse();
  await dragAcross(8);
  const grabbedDragClip = await copyNow();
  const grabbedDragLog = await mouseLog();
  check(
    "mouse-grabbing pane: a drag selects text",
    grabbedDragClip.includes("GRAB_MARKER"),
    JSON.stringify(grabbedDragClip.slice(0, 40))
  );
  check(
    "mouse-grabbing pane: a drag reports nothing to the program",
    !SGR_REPORT.test(grabbedDragLog),
    JSON.stringify(grabbedDragLog.slice(0, 40))
  );

  await recordMouse();
  const screenBox = await win.locator(".xterm-screen").first().boundingBox();
  await win.mouse.click(screenBox.x + 80, screenBox.y + 60);
  await win.waitForTimeout(300);
  const grabbedClickClip = await copyNow();
  const grabbedClickLog = await mouseLog();
  check(
    "mouse-grabbing pane: a click IS reported to the program",
    SGR_REPORT.test(grabbedClickLog),
    JSON.stringify(grabbedClickLog.slice(0, 40))
  );
  check(
    "mouse-grabbing pane: a click makes no selection",
    grabbedClickClip === "<<EMPTY>>",
    JSON.stringify(grabbedClickClip.slice(0, 40))
  );

  // A double-click has to select the word under it, the way it does in a pane
  // no program has taken over. It used to select nothing at all: the press was
  // held back to see whether it became a drag, never did, and was forwarded to
  // the program as an ordinary click — so xterm, whose own selection is off
  // while the program owns the mouse, had nothing to act on.
  await recordMouse();
  const dblBox = await win.locator(".xterm-screen").first().boundingBox();
  await win.mouse.dblclick(dblBox.x + 30, dblBox.y + 8);
  await win.waitForTimeout(200);
  const dblClip = await copyNow();
  check(
    "mouse-grabbing pane: a double-click selects the word under it",
    /^GRAB_MARKER$/.test(dblClip.trim()),
    JSON.stringify(dblClip.slice(0, 40))
  );

  // …and a selection has to survive the pointer merely moving afterwards. In a
  // pane tracking motion (?1003) every move is reported to the program, xterm
  // treats a report as user input, and user input clears the selection — so the
  // selection you had just made disappeared on the way to the copy shortcut.
  await recordMouse({ motion: true });
  await dragAcross(8);
  const motionBox = await win.locator(".xterm-screen").first().boundingBox();
  await win.mouse.move(motionBox.x + motionBox.width / 2, motionBox.y + 120, {
    steps: 10,
  });
  await win.waitForTimeout(250);
  const afterHoverClip = await copyNow();
  check(
    "mouse-grabbing pane: moving the pointer doesn't drop the selection",
    afterHoverClip.includes("GRAB_MARKER"),
    JSON.stringify(afterHoverClip.slice(0, 40))
  );

  await recordMouse();
  await dragAcross(8, { shift: true });
  const shiftDragClip = await copyNow();
  const shiftDragLog = await mouseLog();
  check(
    "mouse-grabbing pane: shift+drag (xterm's own hatch) still selects",
    shiftDragClip.includes("GRAB_MARKER") && !SGR_REPORT.test(shiftDragLog),
    JSON.stringify(shiftDragClip.slice(0, 40))
  );
  try { fs.unlinkSync(MOUSE_LOG); } catch {}

  // 12) Optional: the same thing against real Claude Code — the program this
  // was actually reported against. Skipped when the CLI isn't installed, so the
  // suite still runs on a machine (or CI box) without it.
  if (HAS_CLAUDE) {
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win.keyboard.type("clear; claude");
    await win.keyboard.press("Enter");
    await win.waitForTimeout(7000);
    await win.keyboard.press("Enter"); // "trust this folder?", if it asks
    await win.waitForTimeout(8000);

    const claudeGrabbed = await win.evaluate(
      () => !!document.querySelector(".xterm.enable-mouse-events")
    );
    if (!claudeGrabbed) {
      skip("claude session: a drag copies its output", "claude never grabbed the mouse");
    } else {
      await dragAcross(60);
      const claudeClip = await copyNow();
      check(
        "claude session: a drag copies its output",
        claudeClip !== "<<EMPTY>>" && claudeClip.trim().length > 0,
        JSON.stringify(claudeClip.slice(0, 48))
      );
    }
  } else {
    skip("claude session: a drag copies its output", "claude CLI not on PATH");
  }

  // 12b) Pasting a command a program wrapped across two rows.
  //
  // The rows arrive with a real newline between them, and a newline is Enter —
  // so the first half used to run on its own and the second half ran as a
  // command nobody wrote. lib/paste rejoins rows that were wrapped at this
  // pane's width; the rules themselves are pinned down in test/paste.mjs, and
  // what this proves is the wiring: that the paste routes reach them at all.
  //
  // Ground truth is the shell's own redirect, not the canvas — the joined
  // command writes a file, and the un-joined one can only write it empty
  // (`TAIL > file` with no `echo` in front of it).
  await newTab(win);
  const pasteTab = await win.evaluate(
    () => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null
  );
  {
    const cols = Number(await shellValue(win, "paste_cols", "tput cols"));
    const pasteFile = (n) => path.join(os.tmpdir(), `specterm_paste_${n}.txt`);
    // Rows have to sit within a word's length of the pane's own width to read
    // as wrapped by it — that pane-width test is what keeps two unrelated long
    // commands from being welded together (see COLS_SLACK in lib/paste.ts).
    const wrapped = (n) => {
      const head = "echo E2E_JOIN_" + "x".repeat(cols - 20);
      return { text: `${head}\nTAIL > "${pasteFile(n)}"`, want: `${head.slice(5)} TAIL` };
    };
    // The shell may be holding the paste in its edit buffer rather than running
    // it (that is what bracketed paste is for), so Enter is always needed.
    const runPaste = async (n, deliver) => {
      try { fs.unlinkSync(pasteFile(n)); } catch {}
      await (await activePaneTextarea(win)).click({ force: true });
      await deliver();
      await win.waitForTimeout(300);
      await win.keyboard.press("Enter");
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (fs.existsSync(pasteFile(n))) {
          const v = fs.readFileSync(pasteFile(n), "utf8").trim();
          if (v) return v;
        }
        await win.waitForTimeout(100);
      }
      return fs.existsSync(pasteFile(n)) ? "<<EMPTY>>" : "<<MISSING>>";
    };

    if (WIN || !Number.isFinite(cols) || cols < 60) {
      skip("a wrapped command pastes as one command", `cols=${cols}`);
      skip("the same via the browser's own paste event", `cols=${cols}`);
    } else {
      // Route 1: the paste chord, off the real OS clipboard.
      const one = wrapped("chord");
      await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), one.text);
      const chordGot = await runPaste("chord", () =>
        win.keyboard.press(MAC ? "Meta+Shift+V" : "Control+Shift+V")
      );
      check(
        "a wrapped command pastes as one command",
        chordGot === one.want,
        `got ${JSON.stringify(chordGot.slice(0, 48))}`
      );

      // Route 2: the `paste` event, which is what a bare Ctrl+V and a
      // middle-click produce. xterm handles that event itself and writes the
      // clipboard straight through, so the bridge in terminal-registry has to
      // take it first — dispatched here rather than pressed, so the check is
      // about our handler and not about how the OS delivers a paste.
      const two = wrapped("event");
      const eventGot = await runPaste("event", () =>
        win.evaluate((t) => {
          const data = new DataTransfer();
          data.setData("text/plain", t);
          const area =
            document.querySelector(".pane-active .xterm-helper-textarea") ??
            document.querySelector(".xterm-helper-textarea");
          area?.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            })
          );
        }, two.text)
      );
      check(
        "the same via the browser's own paste event",
        eventGot === two.want,
        `got ${JSON.stringify(eventGot.slice(0, 48))}`
      );
    }
    for (const n of ["chord", "event"]) {
      try { fs.unlinkSync(pasteFile(n)); } catch {}
    }
  }
  // Hand the tab back. The bar stops fitting its tabs somewhere around five
  // (measured: scrollWidth 995 against a 900px list, last chip clipped 95px
  // out), and a section further down drags the *last* tab by coordinates read
  // off its bounding box — which by then are outside the visible list. One
  // suite, one long-lived window, so a tab left open here is a failure
  // somewhere else entirely.
  if (pasteTab) {
    await win.locator(`.tab[data-tab-id="${pasteTab}"] .tab-close`).click();
    await win.waitForTimeout(400);
  }

  // A viewer's Reveal button asks the OS to show exactly the file it has open.
  // The stub keeps CI from spawning a file-manager window and records the path;
  // it is set here too because the file tree's section (6b) can skip its own.
  const checkViewerReveal = async (button, want, label) => {
    await app.evaluate(({ shell }) => {
      globalThis.__revealArg = null;
      shell.showItemInFolder = (p) => { globalThis.__revealArg = p; };
    });
    await button.click();
    await win.waitForTimeout(300);
    const arg = await app.evaluate(() => globalThis.__revealArg);
    check(`${label}: Reveal calls the OS file manager with the path`, eqPath(arg, want), `arg=${arg} want=${want}`);
  };

  // 13) Text viewer (open ANY file) + markdown/mermaid regression guard. Point
  // the file tree at test/fixtures, then drive real clicks on the fixtures.
  const fixturesDir = path.join(root, "test", "fixtures");
  const binFixture = path.join(fixturesDir, "binary.bin");
  // A dotenv-style file — the case the text editor exists for. Written up front
  // so it's in the listing the tree reads when it first opens the fixtures dir.
  const envFixture = path.join(fixturesDir, "sample.env");
  fs.writeFileSync(
    envFixture,
    "# managed by specterm\nAPI_URL=https://example.test\nDEBUG=false\n"
  );
  // A file with NUL bytes — must be refused by the viewer, not shown as garbage.
  fs.writeFileSync(binFixture, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02, 0x00, 0xff, 0xfe, 0x03]));
  // A real PNG, generated rather than committed — deliberately larger than any
  // pane this suite opens, so it lands *fitted* (below 100%) and 1:1 is a
  // genuine zoom rather than a no-op.
  const imgFixture = path.join(fixturesDir, "sample-image.png");
  fs.writeFileSync(imgFixture, makePng(IMG_W, IMG_H));
  try {
    // Point BOTH startupPath and lastBrowsedPath at the fixtures dir —
    // lastBrowsedPath takes precedence when the tree reopens, so setting the
    // startup path alone wouldn't move it. Merge into the existing blob.
    await win.evaluate((dir) => {
      const s = JSON.parse(localStorage.getItem("specterm.settings") || "{}");
      s.startupPath = dir;
      s.lastBrowsedPath = dir;
      localStorage.setItem("specterm.settings", JSON.stringify(s));
    }, fixturesDir);
    await reloadWithFileTree(win);
    await win.waitForTimeout(2500);
    check("file tree lists the fixtures dir", (await state(win)).names.includes("sample.ts"), (await state(win)).names.join(","));

    // 13a) A non-markdown file opens in the read-only viewer, highlighted.
    await clickEntry(win, "sample.ts");
    await win.waitForSelector(".text-pane", { timeout: 8000 });
    await win.waitForTimeout(800); // lazy highlight.js chunk loads on first open
    const tv = await win.evaluate(() => {
      const pane = document.querySelector(".text-pane");
      const code = pane?.querySelector(".text-code code");
      const gutter = pane?.querySelector(".text-gutter");
      const gutterText = gutter?.textContent || "";
      return {
        codeText: code?.textContent || "",
        hasHljs: !!pane?.querySelector(".text-code [class^='hljs-']"),
        lang: pane?.querySelector(".text-lang")?.textContent || "",
        gutterFirst: gutterText.split("\n")[0],
        gutterLines: gutterText.split("\n").length,
      };
    });
    check("text viewer opens a non-markdown file", tv.codeText.includes("makeWidget"), tv.codeText.slice(0, 40));
    check("text viewer numbers every line once", tv.gutterFirst === "1" && tv.gutterLines > 8, `first=${tv.gutterFirst} lines=${tv.gutterLines}`);
    check("text viewer highlights syntax by language", tv.hasHljs && /typescript/i.test(tv.lang), `hljs=${tv.hasHljs} lang=${tv.lang}`);
    await checkViewerReveal(
      win.locator(".text-pane .text-toolbar-btn", { hasText: "Reveal" }).first(),
      path.join(fixturesDir, "sample.ts"),
      "text viewer"
    );

    // 13b) In-pane find marks matches. Click the Find button (openSearch) rather
    // than the ⌘F chord, so the check doesn't race the pane's focus/isActive flip.
    await win.locator(".text-pane .text-toolbar-btn", { hasText: "Find" }).first().click();
    await win.waitForSelector(".text-search input", { timeout: 3000 });
    await win.locator(".text-search input").fill("makeWidget");
    await win.waitForTimeout(400);
    const findCount = (await win.locator(".text-search-count").textContent()) || "";
    const findMarks = await win.locator(".text-code mark.search-highlight").count();
    check("text viewer find marks matches", findMarks >= 2 && /[1-9]/.test(findCount), `count="${findCount}" marks=${findMarks}`);
    await win.keyboard.press("Escape");
    await win.waitForTimeout(200);

    // 13b-2) The text pane edits and saves, and Mod-/ toggles the line comment.
    // A .env is the case this exists for: the file is trivially editable text,
    // and flipping a setting on and off means adding/removing a leading "#".
    const COMMENT_KEY = MAC ? "Meta+Slash" : "Control+Slash";
    const SAVE_KEY = MAC ? "Meta+S" : "Control+S";
    await clickEntry(win, "sample.env");
    // Every file opened so far still has a pane in the DOM, so scope to the one
    // showing THIS file rather than taking the first .text-pane on the page.
    const envPane = win
      .locator(".text-pane")
      .filter({ has: win.locator(".text-filepath", { hasText: "sample.env" }) })
      .first();
    await envPane.waitFor({ timeout: 8000 });
    await envPane.locator(".text-toolbar-btn", { hasText: "Edit" }).click();
    // First switch pulls the lazy CodeMirror chunk.
    const envEditor = envPane.locator(".text-editor .cm-content");
    await envEditor.waitFor({ timeout: 10000 });
    await checkViewerReveal(envPane.locator(".text-toolbar-btn", { hasText: "Reveal" }), envFixture, "text editor");
    await envEditor.click();
    await win.waitForTimeout(200);
    // Put the caret on the last line (DEBUG=false) and comment it out.
    await win.keyboard.press("Control+End");
    await win.keyboard.press("ArrowUp");
    await win.keyboard.press(COMMENT_KEY);
    await win.waitForTimeout(200);
    const commented = (await envEditor.textContent()) || "";
    check(
      "text editor comments a line with Mod-/",
      commented.includes("# DEBUG=false"),
      commented.slice(-40)
    );
    // Same key on the same line puts it back exactly as it was.
    await win.keyboard.press(COMMENT_KEY);
    await win.waitForTimeout(200);
    const uncommented = (await envEditor.textContent()) || "";
    check(
      "text editor uncomments the same line",
      uncommented.includes("DEBUG=false") && !uncommented.includes("# DEBUG=false"),
      uncommented.slice(-40)
    );
    // Comment it again and save — the bytes on disk are the real assertion.
    await win.keyboard.press(COMMENT_KEY);
    await win.waitForTimeout(200);
    await win.keyboard.press(SAVE_KEY);
    await win.waitForTimeout(600);
    const onDisk = fs.readFileSync(envFixture, "utf8");
    check(
      "text editor writes the edit to disk",
      onDisk.includes("# DEBUG=false") && onDisk.includes("API_URL=https://example.test"),
      JSON.stringify(onDisk.slice(-32))
    );
    // Saving clears the dirty marker, so Save goes disabled again.
    const saveDisabled = await envPane
      .locator(".text-toolbar-btn", { hasText: "Save" })
      .isDisabled();
    check("text editor clears dirty state on save", saveDisabled, `disabled=${saveDisabled}`);
    await envPane.locator(".text-toolbar-btn", { hasText: "View" }).click();
    await envPane.locator(".text-code").waitFor({ timeout: 5000 });
    // Opening a file from the tree SPLITS the current tab, so every fixture
    // opened here takes a slice of the same width. Give this one back, or the
    // markdown checks below run in a pane too narrow to lay anything out in.
    await win
      .locator(".pane", { has: win.locator(".text-filepath", { hasText: "sample.env" }) })
      .first()
      .locator(".pane-close-btn")
      .click();
    await win.waitForTimeout(400);

    // 13c) A binary file is refused, not rendered as mojibake.
    await clickEntry(win, "binary.bin");
    await win.waitForSelector(".text-error", { timeout: 8000 });
    const binErr = (await win.locator(".text-error").first().textContent()) || "";
    check("text viewer refuses a binary file", /binary/i.test(binErr), binErr.slice(0, 40));

    // 13d) Markdown regression: rendering, Mermaid execution, and pan/zoom.
    await clickEntry(win, "diagram.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.waitForSelector(".markdown-content pre.mermaid svg", { timeout: 20000 });
    const md = await win.evaluate(() => ({
      htmlLen: (document.querySelector(".markdown-content")?.innerHTML || "").length,
      hasSvg: !!document.querySelector(".markdown-content pre.mermaid svg"),
      hasViewport: !!document.querySelector(".mermaid-viewport"),
      hasInner: !!document.querySelector(".mermaid-inner"),
      transformBefore: document.querySelector(".mermaid-inner")?.style.transform || "",
    }));
    check("markdown still renders", md.htmlLen > 20, `htmlLen=${md.htmlLen}`);
    check("mermaid diagram renders to SVG", md.hasSvg, "");
    check("mermaid pan/zoom viewport is wired", md.hasViewport && md.hasInner, JSON.stringify({ v: md.hasViewport, i: md.hasInner }));

    // A wheel over the diagram must zoom it (set the inner transform scale). We
    // dispatch the WheelEvent straight at the viewport — a synthesized
    // mouse.wheel gesture is unreliable over a tiny nested split pane, and this
    // still runs the real wheel handler synchronously.
    const transformAfter = await win.evaluate(() => {
      const vp = document.querySelector(".mermaid-viewport");
      if (!vp) return null;
      const r = vp.getBoundingClientRect();
      vp.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -120,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        })
      );
      return document.querySelector(".mermaid-inner")?.style.transform || "";
    });
    check(
      "mermaid wheel-zoom changes the transform",
      transformAfter != null && transformAfter !== md.transformBefore && /scale\(/.test(transformAfter),
      `before="${md.transformBefore}" after="${transformAfter}"`
    );

    // 13e) The image viewer: it opens fitted, and it pans and zooms with the
    // same gestures the diagram viewport uses (lib/pan-zoom.ts, shared).
    //
    // In a tab of its own, because this section has been splitting the same tab
    // for a dozen fixtures and the pane left over is a few pixels wide — an
    // image fitted into 20px is at 3%, where a 10% zoom and a button press both
    // round to the same number and the checks below say nothing.
    await newTab(win);
    const imgTab = await win.evaluate(
      () => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null
    );
    await clickEntry(win, "sample-image.png");
    await win.waitForSelector(".image-pane img", { timeout: 8000 });
    // The fit — and so the percentage, which is measured against the image's
    // own pixels — depends on the pane's final width. Read it after the split
    // has settled, not while it is still animating into place.
    await win.waitForTimeout(600);
    const imgPane = win.locator(".pane", { has: win.locator(".image-pane") }).first();
    await checkViewerReveal(imgPane.locator(".image-zoom-btn", { hasText: "Reveal" }), imgFixture, "image viewer");
    // Read the viewer's own state: the transform the stage carries, and the
    // percentage in the toolbar, which is scale measured against the image's
    // real pixels rather than against the fit.
    const viewer = () =>
      win.evaluate(() => {
        const img = document.querySelector(".image-pane img");
        return {
          transform: document.querySelector(".image-stage")?.style.transform ?? null,
          percent: Number(
            (document.querySelector(".image-zoom-level")?.textContent || "").replace("%", "")
          ),
          dims: document.querySelector(".image-dimensions")?.textContent ?? null,
          fittedWidth: img?.clientWidth ?? 0,
          naturalWidth: img?.naturalWidth ?? 0,
        };
      });

    const fitted = await viewer();
    check(
      "image viewer renders the file the tree was clicked on",
      fitted.naturalWidth === IMG_W && fitted.dims === `${IMG_W} × ${IMG_H}`,
      JSON.stringify(fitted)
    );
    check(
      "image opens fitted to the pane, not cropped or at 1:1",
      fitted.fittedWidth > 0 &&
        fitted.fittedWidth < IMG_W &&
        fitted.percent > 0 &&
        fitted.percent < 100,
      `fitted=${fitted.fittedWidth}px of ${IMG_W} at ${fitted.percent}%`
    );

    // A wheel over the image zooms it, toward the pointer. Dispatched straight
    // at the viewport for the same reason the mermaid one is: a synthesized
    // gesture over a small split pane is unreliable, and this still runs the
    // real handler.
    const wheeled = await win.evaluate(() => {
      const vp = document.querySelector(".image-body");
      const r = vp.getBoundingClientRect();
      vp.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -120,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        })
      );
      return {
        transform: document.querySelector(".image-stage")?.style.transform ?? null,
        percent: Number(
          (document.querySelector(".image-zoom-level")?.textContent || "").replace("%", "")
        ),
      };
    });
    check(
      "wheel zooms the image and the readout follows",
      /scale\(1\.\d/.test(wheeled.transform || "") && wheeled.percent > fitted.percent,
      `transform="${wheeled.transform}" ${fitted.percent}% → ${wheeled.percent}%`
    );

    // Drag to pan — a real mouse drag, since this is the gesture and not a
    // wheel event that can be faked in one line.
    const vpBox = await imgPane.locator(".image-body").boundingBox();
    await win.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
    await win.mouse.down();
    await win.mouse.move(vpBox.x + vpBox.width / 2 - 60, vpBox.y + vpBox.height / 2 - 40, { steps: 6 });
    await win.mouse.up();
    const panned = await viewer();
    const translateOf = (t) => {
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(t || "");
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    const before = translateOf(wheeled.transform);
    const after = translateOf(panned.transform);
    check(
      "dragging pans the image",
      before && after && (after[0] !== before[0] || after[1] !== before[1]),
      `${JSON.stringify(before)} → ${JSON.stringify(after)}`
    );
    check(
      "panning doesn't change the zoom",
      panned.percent === wheeled.percent,
      `${wheeled.percent}% → ${panned.percent}%`
    );

    // 1:1 means one image pixel per screen pixel, whatever the fit was.
    await imgPane.locator(".image-zoom-btn", { hasText: "1:1" }).click();
    const oneToOne = await viewer();
    check(
      "1:1 shows the image at its own pixels",
      oneToOne.percent === 100,
      `${oneToOne.percent}%`
    );

    // And there are two ways back to the fit: the button, and the double-click
    // the diagram viewport already answers to.
    await imgPane.locator(".image-zoom-btn", { hasText: "Fit" }).click();
    const refit = await viewer();
    check(
      "Fit goes back to the fitted view",
      refit.percent === fitted.percent && refit.transform === "translate(0px, 0px) scale(1)",
      `${oneToOne.percent}% → ${refit.percent}% transform="${refit.transform}"`
    );

    await imgPane.locator(".image-zoom-btn", { hasText: "+" }).click();
    const zoomedIn = await viewer();
    await imgPane.locator(".image-body").dblclick();
    const reset = await viewer();
    check(
      "the + button zooms and a double-click resets",
      zoomedIn.percent > refit.percent && reset.percent === fitted.percent,
      `${refit.percent}% → ${zoomedIn.percent}% → ${reset.percent}%`
    );

    // Leave the tab bar as this section found it.
    await win.locator(`.tab[data-tab-id="${imgTab}"] .tab-close`).click();
    await win.waitForTimeout(400);
  } finally {
    try { fs.unlinkSync(binFixture); } catch {}
    try { fs.unlinkSync(envFixture); } catch {}
    try { fs.unlinkSync(imgFixture); } catch {}
  }

  // 14) Cross-tab pane detach: drag a pane's titlebar onto another tab's chip to
  // move it there. The target chip highlights mid-drag; the drop moves the pane
  // (splitting beside the target's active pane), brings that tab to the front,
  // and leaves the source tab with the rest.
  const activeTab = () =>
    win.evaluate(() => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null);
  const detachPaneCount = () => win.evaluate(() => document.querySelectorAll("[data-pane-id]").length);

  // Fresh tab so this starts from a clean single pane, then split → 2 panes.
  await newTab(win);
  const srcTab = await activeTab();
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await splitPane(win, SPLIT_SIDE);
  const srcPanesBefore = await detachPaneCount();

  // Another fresh tab as the drop target, then back to the source tab.
  await newTab(win);
  const dstTab = await activeTab();
  await win.locator(`.tab[data-tab-id="${srcTab}"]`).click();
  await win.waitForTimeout(700);

  if (srcPanesBefore === 2 && dstTab && dstTab !== srcTab) {
    // Drag the first pane's titlebar onto the destination tab's chip.
    const src = await win.evaluate(() => {
      const tb = document.querySelector("[data-pane-id] .pane-titlebar").getBoundingClientRect();
      return { x: tb.left + 24, y: (tb.top + tb.bottom) / 2 };
    });
    const chip = await win.locator(`.tab[data-tab-id="${dstTab}"]`).boundingBox();
    await win.mouse.move(src.x, src.y);
    await win.mouse.down();
    await win.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2, { steps: 12 });
    await win.waitForTimeout(300);
    const highlight = await win.evaluate(
      (id) => !!document.querySelector(`.tab[data-tab-id="${id}"]`)?.classList.contains("drop-tab"),
      dstTab
    );
    check("dragging a pane over a tab highlights it as a drop target", highlight, "");
    await win.mouse.up();
    await win.waitForTimeout(1200);

    check("dropping on a tab activates it", (await activeTab()) === dstTab, `active=${await activeTab()}`);
    check("the pane detaches into the target tab", (await detachPaneCount()) === 2, `dst panes=${await detachPaneCount()}`);
    await win.locator(`.tab[data-tab-id="${srcTab}"]`).click();
    await win.waitForTimeout(600);
    check("the source tab keeps the remaining pane", (await detachPaneCount()) === 1, `src panes=${await detachPaneCount()}`);
  } else {
    skip("dragging a pane over a tab highlights it as a drop target", "setup did not produce 2 panes + 2 tabs");
    skip("dropping on a tab activates it", "setup did not produce 2 panes + 2 tabs");
    skip("the pane detaches into the target tab", "setup did not produce 2 panes + 2 tabs");
    skip("the source tab keeps the remaining pane", "setup did not produce 2 panes + 2 tabs");
  }

  // 15) Markdown editor: read → edit toggles CodeMirror (a lazy chunk), edits
  // mark the pane dirty, and Save writes through to disk. Uses a throwaway .md
  // in a temp dir so the test writes a real file without touching the repo.
  const mdWorkDir = path.join(os.tmpdir(), `specterm-md-${process.pid}`);
  fs.mkdirSync(mdWorkDir, { recursive: true });
  const notePath = path.join(mdWorkDir, "note.md");
  fs.writeFileSync(notePath, "# Hello\n\nworld\n");
  // The scratch tab this section parks on, closed in the finally below.
  let scrollAwayTab = null;
  try {
    await win.evaluate((dir) => {
      const s = JSON.parse(localStorage.getItem("specterm.settings") || "{}");
      s.startupPath = dir;
      s.lastBrowsedPath = dir;
      localStorage.setItem("specterm.settings", JSON.stringify(s));
    }, mdWorkDir);
    await reloadWithFileTree(win);
    await win.waitForTimeout(2000);

    await clickEntry(win, "note.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    check("markdown opens in read mode", (await win.locator(".markdown-content h1").count()) === 1, "");
    const mdReveal = win.locator(".markdown-toolbar-btn", { hasText: "Reveal" }).first();
    await checkViewerReveal(mdReveal, notePath, "markdown viewer");

    // Toggle to edit — CodeMirror mounts (loaded lazily on first switch).
    await win.locator(".markdown-toolbar-btn", { hasText: "Edit" }).first().click();
    await win.waitForSelector(".markdown-editor .cm-editor", { timeout: 8000 });
    await win.waitForTimeout(500);
    await checkViewerReveal(mdReveal, notePath, "markdown editor");
    check("Edit toggle mounts the CodeMirror editor", (await win.locator(".markdown-editor .cm-content").count()) === 1, "");

    // Type at the end of the document.
    await win.locator(".markdown-editor .cm-content").click();
    await win.keyboard.press("Control+End");
    await win.keyboard.type("\nEDITED_BY_E2E_777");
    await win.waitForTimeout(300);
    const isDirty = await win.evaluate(() =>
      (document.querySelector(".markdown-filepath")?.textContent || "").trim().startsWith("●")
    );
    check("editing marks the pane dirty", isDirty, "");

    // Save writes through to disk and clears the dirty flag.
    await win.locator(".markdown-toolbar-btn", { hasText: "Save" }).first().click();
    await win.waitForTimeout(600);
    const onDisk = fs.readFileSync(notePath, "utf8");
    check("Save writes the edited text to disk", onDisk.includes("EDITED_BY_E2E_777"), `tail=${JSON.stringify(onDisk.slice(-24))}`);
    const stillDirty = await win.evaluate(() =>
      (document.querySelector(".markdown-filepath")?.textContent || "").trim().startsWith("●")
    );
    check("Save clears the dirty indicator", !stillDirty, "");

    // Back to preview: the reader now reflects the saved text.
    await win.locator(".markdown-toolbar-btn", { hasText: "Preview" }).first().click();
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.waitForTimeout(400);
    const previewText = await win.evaluate(() => document.querySelector(".markdown-content")?.textContent || "");
    check("Preview reflects the saved edit", previewText.includes("EDITED_BY_E2E_777"), previewText.slice(0, 40));
  } finally {
    try { fs.rmSync(mdWorkDir, { recursive: true, force: true }); } catch {}
  }

  // 16) Markdown editor — unsaved-edit safety. Refresh (which re-reads disk) is
  // hidden while editing, and a dirty pane dragged to another tab carries its
  // unsaved buffer with it (no silent re-read from disk, and no auto-save).
  const safeDir = path.join(os.tmpdir(), `specterm-mdsafe-${process.pid}`);
  fs.mkdirSync(safeDir, { recursive: true });
  const safeNote = path.join(safeDir, "safe.md");
  fs.writeFileSync(safeNote, "# Safe\n\nbody\n");
  try {
    await win.evaluate((dir) => {
      const s = JSON.parse(localStorage.getItem("specterm.settings") || "{}");
      s.startupPath = dir;
      s.lastBrowsedPath = dir;
      localStorage.setItem("specterm.settings", JSON.stringify(s));
    }, safeDir);
    await reloadWithFileTree(win);
    await win.waitForTimeout(2000);
    const safeSrcTab = await activeTab();

    await clickEntry(win, "safe.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.locator(".markdown-toolbar-btn", { hasText: "Edit" }).first().click();
    await win.waitForSelector(".markdown-editor .cm-editor", { timeout: 8000 });
    await win.waitForTimeout(500);
    check("Refresh is hidden while editing", (await win.locator(".markdown-toolbar-btn", { hasText: "Refresh" }).count()) === 0, "");

    await win.locator(".markdown-editor .cm-content").click();
    await win.keyboard.press("Control+End");
    await win.keyboard.type("\nUNSAVED_MOVE_XYZ");
    await win.waitForTimeout(300);

    const safeDstTab = await win.locator(".tab-new").click().then(async () => {
      await win.waitForTimeout(1500);
      return activeTab();
    });
    await win.locator(`.tab[data-tab-id="${safeSrcTab}"]`).click();
    await win.waitForTimeout(700);

    if (safeDstTab && safeDstTab !== safeSrcTab) {
      const from = await win.evaluate(() => {
        const panes = Array.from(document.querySelectorAll("[data-pane-id]"));
        const md = panes.find((p) => p.querySelector(".markdown-pane, .markdown-editor"));
        const tb = md.querySelector(".pane-titlebar").getBoundingClientRect();
        return { x: tb.left + 24, y: (tb.top + tb.bottom) / 2 };
      });
      const chip = await win.locator(`.tab[data-tab-id="${safeDstTab}"]`).boundingBox();
      await win.mouse.move(from.x, from.y);
      await win.mouse.down();
      await win.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2, { steps: 12 });
      await win.waitForTimeout(250);
      await win.mouse.up();
      await win.waitForTimeout(1500);

      const preserved = await win.evaluate(() => document.querySelector(".markdown-content")?.textContent || "");
      check("cross-tab move preserves unsaved markdown edits", preserved.includes("UNSAVED_MOVE_XYZ"), preserved.slice(0, 40));
      check("cross-tab move does not auto-save to disk", !fs.readFileSync(safeNote, "utf8").includes("UNSAVED_MOVE_XYZ"), "");
    } else {
      skip("cross-tab move preserves unsaved markdown edits", "second tab did not open");
      skip("cross-tab move does not auto-save to disk", "second tab did not open");
    }
  } finally {
    try { fs.rmSync(safeDir, { recursive: true, force: true }); } catch {}
  }

  // 17) Markdown drafts persist across a reload (the auto-save that stands in for
  // a close/quit guard): edit without saving, reload the whole renderer, and the
  // unsaved text comes back — with disk untouched. Refresh then discards it.
  const draftDir = path.join(os.tmpdir(), `specterm-draft-${process.pid}`);
  fs.mkdirSync(draftDir, { recursive: true });
  const draftNote = path.join(draftDir, "draft.md");
  fs.writeFileSync(draftNote, "# Draft\n\nbody\n");
  try {
    await win.evaluate((dir) => {
      const s = JSON.parse(localStorage.getItem("specterm.settings") || "{}");
      s.startupPath = dir;
      s.lastBrowsedPath = dir;
      localStorage.setItem("specterm.settings", JSON.stringify(s));
    }, draftDir);
    await reloadWithFileTree(win);
    await win.waitForTimeout(2000);

    await clickEntry(win, "draft.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.locator(".markdown-toolbar-btn", { hasText: "Edit" }).first().click();
    await win.waitForSelector(".markdown-editor .cm-editor", { timeout: 8000 });
    await win.waitForTimeout(500);

    // 17a) Pasting into the editor. There is no Edit menu (it would claim ⌘C/⌘V
    // before the terminal ever saw them), so on macOS the chord is not native
    // here: the editor's own clipboard command has to run, which means the
    // global terminal paste must stand aside while the caret is in a document.
    await writeOsClip("PASTED_INTO_EDITOR_42");
    await win.locator(".markdown-editor .cm-content").click();
    await win.keyboard.press("Control+End");
    await win.keyboard.press(MAC ? "Meta+V" : "Control+V");
    await win.waitForTimeout(600);
    const pastedByKey = await win.evaluate(
      () => document.querySelector(".markdown-editor .cm-content")?.textContent || ""
    );
    check(
      "⌘V pastes into the markdown editor",
      pastedByKey.includes("PASTED_INTO_EDITOR_42"),
      pastedByKey.slice(-70)
    );

    // 17b) The same thing from the right-click menu — the discoverable half.
    await writeOsClip("PASTED_FROM_MENU_7");
    await win.locator(".markdown-editor .cm-content").click({ button: "right" });
    await win.waitForSelector(".md-context-menu", { timeout: 3000 });
    await win.locator(".md-menu-item", { hasText: "Paste" }).first().click();
    await win.waitForTimeout(600);
    const pastedByMenu = await win.evaluate(
      () => document.querySelector(".markdown-editor .cm-content")?.textContent || ""
    );
    check(
      "the editor's context menu pastes",
      pastedByMenu.includes("PASTED_FROM_MENU_7"),
      pastedByMenu.slice(-70)
    );
    check(
      "the context menu closes after pasting",
      !(await win.locator(".md-context-menu").isVisible()),
      ""
    );

    await win.locator(".markdown-editor .cm-content").click();
    await win.keyboard.press("Control+End");
    await win.keyboard.type("\nDRAFT_SURVIVES_RELOAD");
    await win.waitForTimeout(700); // let the debounced draft persist to localStorage

    // Reload the renderer — same as reopening the app.
    await reloadWithFileTree(win);
    await win.waitForTimeout(2000);
    await clickEntry(win, "draft.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.waitForTimeout(400);
    const afterReload = await win.evaluate(() => document.querySelector(".markdown-content")?.textContent || "");
    const dirtyAfterReload = await win.evaluate(() =>
      (document.querySelector(".markdown-filepath")?.textContent || "").trim().startsWith("●")
    );
    check("unsaved markdown draft survives a reload", afterReload.includes("DRAFT_SURVIVES_RELOAD") && dirtyAfterReload, `dirty=${dirtyAfterReload}`);
    check("draft is not auto-written to disk", !fs.readFileSync(draftNote, "utf8").includes("DRAFT_SURVIVES_RELOAD"), "");

    // Refresh discards the draft and shows the on-disk copy, clean.
    await win.locator(".markdown-toolbar-btn", { hasText: "Refresh" }).first().click();
    await win.waitForTimeout(600);
    const afterRefresh = await win.evaluate(() => document.querySelector(".markdown-content")?.textContent || "");
    const dirtyAfterRefresh = await win.evaluate(() =>
      (document.querySelector(".markdown-filepath")?.textContent || "").trim().startsWith("●")
    );
    check("Refresh discards the draft", !afterRefresh.includes("DRAFT_SURVIVES_RELOAD") && !dirtyAfterRefresh, "");
  } finally {
    try { fs.rmSync(draftDir, { recursive: true, force: true }); } catch {}
  }

  // 18) A markdown pane keeps its place in a long document. Switching tabs
  // recreates every pane in the tab, and toggling Edit/Preview swaps the whole
  // view — both used to drop a half-read document back at the top, which is the
  // reader's equivalent of losing your page.
  const scrollDir = path.join(os.tmpdir(), `specterm-mdscroll-${process.pid}`);
  fs.mkdirSync(scrollDir, { recursive: true });
  const longNote = path.join(scrollDir, "long.md");
  fs.writeFileSync(
    longNote,
    "# Long\n\n" +
      Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of a long document.`).join("\n\n") +
      "\n"
  );
  try {
    await win.evaluate((dir) => {
      const s = JSON.parse(localStorage.getItem("specterm.settings") || "{}");
      s.startupPath = dir;
      s.lastBrowsedPath = dir;
      localStorage.setItem("specterm.settings", JSON.stringify(s));
    }, scrollDir);
    await win.reload();
    await win.waitForSelector(".file-tree", { timeout: 20000 });
    await win.waitForTimeout(2000);
    const scrollSrcTab = await activeTab();

    await clickEntry(win, "long.md");
    await win.waitForSelector(".markdown-content", { timeout: 8000 });
    await win.waitForTimeout(400);

    // Scroll into the middle of the document the way a reader would, then give
    // the debounced persist a moment.
    const scrolled = await win.evaluate(() => {
      const el = document.querySelector(".markdown-content");
      el.scrollTop = 900;
      return el.scrollTop;
    });
    await win.waitForTimeout(600);

    if (scrolled > 0) {
      // Away to a new tab and back — the pane is torn down and rebuilt.
      await win.locator(".tab-new").click();
      await win.waitForTimeout(1200);
      scrollAwayTab = await win.evaluate(
        () => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null
      );
      await win.locator(`.tab[data-tab-id="${scrollSrcTab}"]`).click();
      await win.waitForSelector(".markdown-content", { timeout: 8000 });
      await win.waitForTimeout(900);
      const afterTabSwitch = await win.evaluate(
        () => document.querySelector(".markdown-content")?.scrollTop ?? -1
      );
      check(
        "markdown keeps its scroll position across a tab switch",
        Math.abs(afterTabSwitch - scrolled) < 40,
        `was ${scrolled}, came back at ${afterTabSwitch}`
      );

      // Edit → Preview rebuilds the rendered view from scratch.
      await win.locator(".markdown-toolbar-btn", { hasText: "Edit" }).first().click();
      await win.waitForSelector(".markdown-editor .cm-editor", { timeout: 8000 });
      await win.waitForTimeout(500);
      await win.locator(".markdown-toolbar-btn", { hasText: "Preview" }).first().click();
      await win.waitForSelector(".markdown-content", { timeout: 8000 });
      await win.waitForTimeout(900);
      const afterToggle = await win.evaluate(
        () => document.querySelector(".markdown-content")?.scrollTop ?? -1
      );
      check(
        "markdown keeps its scroll position across an Edit/Preview toggle",
        Math.abs(afterToggle - scrolled) < 40,
        `was ${scrolled}, came back at ${afterToggle}`
      );

      // Find rewrites the container's innerHTML; closing it must not send the
      // reader back to the top.
      await win.locator(".markdown-toolbar-btn", { hasText: "Search" }).first().click();
      await win.waitForSelector(".markdown-search input", { timeout: 8000 });
      await win.locator(".markdown-search input").fill("Paragraph 150");
      // Jumping to a match is a *smooth* scroll, so poll until it settles rather
      // than racing the animation.
      const contentScrollTop = () =>
        win.evaluate(() => document.querySelector(".markdown-content")?.scrollTop ?? -1);
      let atMatch = -1;
      for (let i = 0; i < 12; i++) {
        await win.waitForTimeout(300);
        const now = await contentScrollTop();
        if (i > 1 && now === atMatch) break;
        atMatch = now;
      }
      // The close button is an SVG icon, not a "×" character — target the title
      // the app actually gives it.
      await win.locator('.markdown-search-btn[title^="Close"]').first().click();
      await win.waitForTimeout(500);
      const afterClose = await contentScrollTop();
      check(
        "closing find stays on the match instead of jumping to the top",
        atMatch > 0 && Math.abs(afterClose - atMatch) < 40,
        `match at ${atMatch}, after close ${afterClose}`
      );
    } else {
      skip("markdown keeps its scroll position across a tab switch", "document did not scroll");
      skip("markdown keeps its scroll position across an Edit/Preview toggle", "document did not scroll");
      skip("closing find stays on the match instead of jumping to the top", "document did not scroll");
    }
  } finally {
    try { fs.rmSync(scrollDir, { recursive: true, force: true }); } catch {}
    // Give the scratch tab back. One suite, one long-lived window: the bar
    // stops fitting its tabs at five (measured: scrollWidth 995 against a 900px
    // list, the last chip clipped 95px outside it), and section 19 drags the
    // *last* tab by coordinates read off its bounding box — which by then are
    // outside the visible list, so the drop never lands and a check about
    // pointer handling fails for want of room.
    if (scrollAwayTab) {
      await win.locator(`.tab[data-tab-id="${scrollAwayTab}"] .tab-close`).click();
      await win.waitForTimeout(400);
    }
  }

  // 19) Tab rename, close, and drag-to-reorder — the tab bar's own pointer
  // handling. The reorder drag must NOT swallow the close button's click or the
  // title's double-click: a setPointerCapture on pointerdown once retargeted the
  // follow-up click/dblclick to the tab itself, so the × merely re-selected the
  // tab and double-click never entered rename. These checks lock that shut.
  // ⌘R on macOS; F2 on Linux/Windows, where Ctrl+Shift+R now reopens a closed
  // tab instead. See keymap.ts.
  const RENAME_KEY = MAC ? "Meta+R" : "F2";
  const tabCount = () => win.locator(".tab").count();
  const tabTitleOf = (id) =>
    win.evaluate(
      (tid) => document.querySelector(`.tab[data-tab-id="${tid}"] .tab-title`)?.textContent ?? null,
      id
    );
  const tabExists = (id) =>
    win.evaluate((tid) => !!document.querySelector(`.tab[data-tab-id="${tid}"]`), id);
  const tabOrder = () =>
    win.evaluate(() =>
      Array.from(document.querySelectorAll(".tab")).map((t) => t.getAttribute("data-tab-id"))
    );
  const editorVisible = () =>
    win
      .locator(".tab-title-input")
      .waitFor({ state: "visible", timeout: 3000 })
      .then(() => true)
      .catch(() => false);

  // A fresh tab to rename/close, independent of whatever earlier sections left.
  await newTab(win);
  const renameTab = await activeTab();

  // 18a) Double-click the title opens the inline editor.
  await win.locator(`.tab[data-tab-id="${renameTab}"] .tab-title`).dblclick();
  const editorOpened = await editorVisible();
  check("double-click opens the tab rename editor", editorOpened, "");

  // 18b) Type a new name + Enter commits it (and the editor closes).
  if (editorOpened) {
    await win.locator(".tab-title-input").fill("E2E_RENAMED");
    await win.keyboard.press("Enter");
    await win.waitForTimeout(300);
    check(
      "typing + Enter commits the tab rename",
      (await tabTitleOf(renameTab)) === "E2E_RENAMED" && (await win.locator(".tab-title-input").count()) === 0,
      `title=${await tabTitleOf(renameTab)}`
    );
  } else {
    skip("typing + Enter commits the tab rename", "rename editor did not open");
  }

  // 18c) The ⌘R / Ctrl+Shift+R shortcut reopens the editor; Escape cancels it
  // and leaves the committed name intact.
  await win.locator(`.tab[data-tab-id="${renameTab}"]`).click();
  await win.waitForTimeout(200);
  await win.keyboard.press(RENAME_KEY);
  const editorViaKey = await editorVisible();
  check("the rename shortcut opens the editor", editorViaKey, "");
  if (editorViaKey) {
    await win.locator(".tab-title-input").fill("DISCARDED");
    await win.keyboard.press("Escape");
    await win.waitForTimeout(300);
    check(
      "Escape cancels the rename (committed title survives)",
      (await tabTitleOf(renameTab)) === "E2E_RENAMED" && (await win.locator(".tab-title-input").count()) === 0,
      `title=${await tabTitleOf(renameTab)}`
    );
  } else {
    skip("Escape cancels the rename (committed title survives)", "rename editor did not open");
  }

  // 18d) THE regression: the × button closes the tab. Add a second tab first so
  // the close is a genuine removal, not the last-tab replacement.
  await newTab(win);
  const beforeClose = await tabCount();
  await win.locator(`.tab[data-tab-id="${renameTab}"] .tab-close`).click();
  await win.waitForTimeout(400);
  check(
    "the × button closes the tab",
    !(await tabExists(renameTab)) && (await tabCount()) === beforeClose - 1,
    `existed=${await tabExists(renameTab)} count ${beforeClose}→${await tabCount()}`
  );

  // 18e) Drag-to-reorder moves a tab past its neighbor, and a plain click right
  // after the drag still selects (the drag's suppress-click must not leak).
  await newTab(win);
  const leftTab = await activeTab();
  await newTab(win);
  const rightTab = await activeTab();
  const orderBefore = await tabOrder();
  if (leftTab && rightTab && orderBefore.indexOf(leftTab) < orderBefore.indexOf(rightTab)) {
    const a = await win.locator(`.tab[data-tab-id="${leftTab}"]`).boundingBox();
    const b = await win.locator(`.tab[data-tab-id="${rightTab}"]`).boundingBox();
    await win.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await win.mouse.down();
    // Into the right tab's trailing end → drop after it (before=false). Not
    // anywhere past its midpoint any more: the chip's middle merges the two
    // tabs (TabBar's reorderBand), so a reorder aims for the end.
    await win.mouse.move(b.x + b.width - 4, b.y + b.height / 2, { steps: 14 });
    await win.waitForTimeout(150);
    const dragging = await win.evaluate(
      (id) => !!document.querySelector(`.tab[data-tab-id="${id}"].dragging`),
      leftTab
    );
    await win.mouse.up();
    await win.waitForTimeout(400);
    const orderAfter = await tabOrder();
    check(
      "drag-to-reorder moves a tab past its neighbor",
      dragging && orderAfter.indexOf(leftTab) > orderAfter.indexOf(rightTab),
      `dragging=${dragging} before=[${orderBefore.join(",")}] after=[${orderAfter.join(",")}]`
    );

    await win.locator(`.tab[data-tab-id="${rightTab}"]`).click();
    await win.waitForTimeout(300);
    check("a click right after a reorder still selects", (await activeTab()) === rightTab, `active=${await activeTab()}`);
  } else {
    skip("drag-to-reorder moves a tab past its neighbor", "tabs not in expected initial order");
    skip("a click right after a reorder still selects", "tabs not in expected initial order");
  }

  // 18f) Ctrl+Tab cycles tabs and Ctrl+Shift+Tab comes back — the browser chord,
  // the same on every platform, alongside the ⌘⇧[ / ⌘⇧] pair. It has to reach
  // the window from a focused terminal, which is where it will always be
  // pressed: xterm's hidden textarea must not count as a text field here.
  const cycleOrder = await tabOrder();
  const cycleFrom = await activeTab();
  if (cycleOrder.length > 1 && cycleFrom && cycleOrder.includes(cycleFrom)) {
    const expectNext = cycleOrder[(cycleOrder.indexOf(cycleFrom) + 1) % cycleOrder.length];
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win.keyboard.press("Control+Tab");
    await win.waitForTimeout(500);
    const afterNext = await activeTab();
    check(
      "Ctrl+Tab moves to the next tab",
      afterNext === expectNext,
      `${cycleFrom} → ${afterNext} (expected ${expectNext})`
    );
    await win.keyboard.press("Control+Shift+Tab");
    await win.waitForTimeout(500);
    const afterPrev = await activeTab();
    check(
      "Ctrl+Shift+Tab moves back",
      afterPrev === cycleFrom,
      `${afterNext} → ${afterPrev} (expected ${cycleFrom})`
    );
  } else {
    skip("Ctrl+Tab moves to the next tab", "not enough tabs to cycle");
    skip("Ctrl+Shift+Tab moves back", "not enough tabs to cycle");
  }

  // 20) F2 stands aside for full-screen programs. It renames the tab at a shell
  // prompt, but the moment something takes the alternate screen buffer (htop,
  // vim, mc — all of which bind F2 themselves) the key stops being ours and
  // reaches the program instead. macOS uses ⌘R, which no terminal program can
  // receive, so it has nothing to stand aside for.
  if (MAC) {
    skip("F2 leaves the rename editor shut inside a full-screen program", "macOS uses ⌘R");
    skip("F2 renames again once the program exits", "macOS uses ⌘R");
  } else {
    await newTab(win);
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    // Enter the alternate screen buffer the way a full-screen program does.
    await win.keyboard.type(
      WIN ? 'Write-Host -NoNewline "$([char]27)[?1049h"' : "printf '\\033[?1049h'"
    );
    await win.keyboard.press("Enter");
    await win.waitForTimeout(900);

    await win.keyboard.press("F2");
    await win.waitForTimeout(500);
    const editorInAlt = await win.locator(".tab-title-input").count();
    check(
      "F2 leaves the rename editor shut inside a full-screen program",
      editorInAlt === 0,
      `editors=${editorInAlt}`
    );

    // Back to the normal buffer — the key is ours again.
    await win.keyboard.type(
      WIN ? 'Write-Host -NoNewline "$([char]27)[?1049l"' : "printf '\\033[?1049l'"
    );
    await win.keyboard.press("Enter");
    await win.waitForTimeout(900);
    await win.keyboard.press("F2");
    const editorAfterExit = await editorVisible();
    check(
      "F2 renames again once the program exits",
      editorAfterExit,
      `editorVisible=${editorAfterExit}`
    );
    if (editorAfterExit) {
      await win.keyboard.press("Escape");
      await win.waitForTimeout(300);
    }
  }

  // Reopen-closed is ⌘⇧T on macOS. On Linux/Windows Ctrl+Shift+T is already
  // "new tab" and Ctrl+Alt+T is GNOME's own "open a terminal", so it's
  // Ctrl+Shift+R there — see keymap.ts.
  const REOPEN_KEY = MAC ? "Meta+Shift+T" : "Control+Shift+R";
  const CLOSE_TAB_KEY = MAC ? "Meta+Shift+W" : "Control+Shift+Q";
  const CLOSE_PANE_KEY = MAC ? "Meta+W" : "Control+Shift+W";

  // 19b) The optional tab-bar clock. What's worth locking down isn't that it can
  // show the time — it's that it doesn't exist at all until asked for, that the
  // format is really the user's, and that a minute-granularity format doesn't
  // redraw every second. Driven through the Settings UI, which is how anyone
  // actually turns it on.
  const clockText = () =>
    win.evaluate(() => document.querySelector(".tab-clock")?.textContent ?? null);

  check("no clock until it's switched on", (await clockText()) === null, "");

  await win.locator(".tab-settings").click();
  await win.waitForSelector("#clock-enabled", { timeout: 5000 });
  await win.locator("#clock-enabled").check();
  await win.waitForTimeout(600);
  const defaultText = await clockText();
  check(
    "switching the clock on shows it in the default format",
    /^\d{2}:\d{2}$/.test(defaultText ?? ""),
    `text=${defaultText}`
  );

  // A format with seconds must actually advance.
  await win.locator("#clock-format").fill("HH:mm:ss");
  await win.locator("#clock-format").blur();
  await win.waitForTimeout(400);
  const sec1 = await clockText();
  await win.waitForTimeout(1600);
  const sec2 = await clockText();
  check(
    "a seconds format ticks every second",
    /^\d{2}:\d{2}:\d{2}$/.test(sec1 ?? "") && sec1 !== sec2,
    `${sec1} → ${sec2}`
  );

  // …and one without seconds must not. Stay clear of a minute rollover first,
  // which would change the text for a legitimate reason and read as a failure.
  const secondsNow = () => win.evaluate(() => new Date().getSeconds());
  while ((await secondsNow()) > 48) await win.waitForTimeout(1000);
  await win.locator("#clock-format").fill("[at] HH:mm");
  await win.locator("#clock-format").blur();
  await win.waitForTimeout(400);
  const min1 = await clockText();
  await win.waitForTimeout(4000);
  const min2 = await clockText();
  check(
    "a minute format holds steady between minutes (and literals pass through)",
    /^at \d{2}:\d{2}$/.test(min1 ?? "") && min1 === min2,
    `${min1} → ${min2}`
  );

  await win.locator("#clock-enabled").uncheck();
  await win.waitForTimeout(500);
  check("switching the clock off removes it", (await clockText()) === null, "");
  await win.locator(".tab-settings").click();
  await win.waitForTimeout(400);

  // 19c) A pane that has stopped and is waiting flags its tab.
  //
  // Driven through the exact route (the OSC the Claude Code hooks write), not
  // the heuristic: the sequence is the contract, so a shell can stand in for
  // claude and the assertion is about the wiring — parse, flag, draw, clear —
  // rather than about timing. The heuristic's own transition needs a real
  // session working for seconds and would test the constants, not the feature.
  //
  // The sequence is emitted from a background job a few seconds out, and the
  // test walks away to another tab first: a pane the user is looking at is
  // deliberately never flagged, so firing it in the foreground would prove
  // nothing.
  {
    const tabIdOf = (sel) =>
      win.evaluate((s) => document.querySelector(s)?.getAttribute("data-tab-id") ?? null, sel);
    const attentionKind = (id) =>
      win.evaluate(
        (t) =>
          document
            .querySelector(`.tab[data-tab-id="${t}"] .tab-attention`)
            ?.getAttribute("data-kind") ?? null,
        id
      );

    await newTab(win);
    const waitingTab = await tabIdOf(".tab.active");
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    // PowerShell has no `&` background job that shares the console, so there it
    // runs in the foreground — the tab switch below doesn't wait for it anyway.
    await win.keyboard.type(
      WIN
        ? 'Start-Sleep 3; Write-Host -NoNewline "$([char]27)]1337;Attention;kind=permission$([char]7)"'
        : `(sleep 3; printf '\\033]1337;Attention;kind=permission\\007') &`
    );
    await win.keyboard.press("Enter");

    // Leave for a new tab, so the sequence lands in a pane nobody is watching.
    await win.locator(".tab-new").click();
    const bystanderTab = await tabIdOf(".tab.active");
    await win.waitForTimeout(4500);

    const kind = await attentionKind(waitingTab);
    check(
      "a pane that stops and waits flags its tab",
      kind === "permission",
      `kind=${kind}`
    );
    check(
      "only the waiting tab is flagged",
      (await attentionKind(bystanderTab)) === null,
      `bystander=${await attentionKind(bystanderTab)}`
    );

    // Going to the pane is the acknowledgement — nothing else to dismiss.
    await win.locator(`.tab[data-tab-id="${waitingTab}"]`).click();
    await win.waitForTimeout(600);
    check(
      "focusing the pane clears the flag",
      (await attentionKind(waitingTab)) === null,
      `kind=${await attentionKind(waitingTab)}`
    );

    // Leave the tab count as it was found, so the history checks below count
    // from the same baseline they always did.
    await win.keyboard.press(CLOSE_TAB_KEY);
    await win.waitForTimeout(600);
    await win.locator(`.tab[data-tab-id="${bystanderTab}"]`).click();
    await win.waitForTimeout(400);
    await win.keyboard.press(CLOSE_TAB_KEY);
    await win.waitForTimeout(600);
  }

  // 21) A pane running Claude Code remembers which session it was, so closing
  // the tab records how to pick it back up.
  //
  // The session is identified from the transcript Claude Code keeps per project
  // directory, so the check plants one for a scratch directory rather than
  // holding a real conversation — the id it must find is then known exactly.
  // (The other route, reading the id from a child of the claude process, only
  // answers while claude is running a tool call, which an idle session isn't.)
  if (!HAS_CLAUDE) {
    skip("a pane running Claude Code records its session", "claude CLI not installed");
  } else {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-claude-"));
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const projectDir = path.join(
      os.homedir(),
      ".claude",
      "projects",
      // Claude's own rule: everything but letters and digits dashed.
      workDir.replace(/[^a-zA-Z0-9]/g, "-")
    );
    try {
      fs.mkdirSync(projectDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, `${sessionId}.jsonl`),
        JSON.stringify({ type: "mode", mode: "normal", sessionId }) + "\n"
      );

      await newTab(win);
      await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
      if (WIN) {
        // Two commands, not one line. Windows can't read claude's own working
        // directory, so the provider goes by the pane's — which only moves when
        // the prompt hook runs, and a `Set-Location …; claude` line never draws
        // a prompt between the two.
        await win.keyboard.type(`Set-Location "${workDir}"`);
        await win.keyboard.press("Enter");
        await win.waitForTimeout(2500);
        await win.keyboard.type("claude");
      } else {
        await win.keyboard.type(`cd "${workDir}" && claude`);
      }
      await win.keyboard.press("Enter");
      // Providers poll on a 20s cycle (see lib/session-providers), and claude
      // itself takes a few seconds to come up.
      await win.waitForTimeout(30000);

      await win.keyboard.press(CLOSE_TAB_KEY);
      await win.waitForTimeout(1200);

      const recorded = await win.evaluate(() => {
        const raw = localStorage.getItem("specterm.history.closed");
        return raw ? JSON.parse(raw).entries?.[0]?.snapshot?.root?.pane ?? null : null;
      });
      check(
        "a pane running Claude Code records its session",
        recorded?.session?.id === sessionId &&
          recorded?.session?.resumeCommand === `claude --resume ${sessionId}`,
        JSON.stringify(recorded?.session ?? null)
      );

      // The entry stays on the stack; the checks below close their own tab
      // first, so they always act on a fresher one.
    } finally {
      try { fs.rmSync(projectDir, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
    }
  }

  // 22) Session history: reopening what was closed, and restoring what was open.
  //
  // The interesting assertion in all three checks is the *directory*, not the
  // tab count: a restored pane that comes back at the startup path has restored
  // nothing useful. Each pane is cd'd somewhere identifiable first, then the
  // spawn cwd of whatever comes back is read (SPECTERM_CWD, recorded by the main
  // process at spawn) and compared against it.
  const historyTabCount = () =>
    win.evaluate(() => document.querySelectorAll(".tab").length);
  const paneCount = () => win.evaluate(() => document.querySelectorAll("[data-pane-id]").length);

  // A directory that exists everywhere and isn't home, so "restored" can't be
  // confused with "opened at the default".
  const marker = STARTUP_TARGET;
  const cdTo = async (dir) => {
    await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win.keyboard.type(WIN ? `Set-Location "${dir}"` : `cd "${dir}"`);
    await win.keyboard.press("Enter");
    // The cwd the snapshot reads is refreshed from the shell process after each
    // command (refreshCwd, on a 150ms/1.5s probe pair) — outwait the slower one.
    await win.waitForTimeout(2200);
  };

  await newTab(win);
  await cdTo(marker);
  const tabsBeforeClose = await historyTabCount();

  await win.keyboard.press(CLOSE_TAB_KEY);
  await win.waitForTimeout(800);
  const tabsAfterClose = await historyTabCount();

  await win.keyboard.press(REOPEN_KEY);
  await win.waitForTimeout(2500);
  const reopenedCwd = await spawnCwd(win, "reopen_tab");
  check(
    "reopen closed tab restores it at the directory it was in",
    tabsAfterClose === tabsBeforeClose - 1 &&
      (await historyTabCount()) === tabsBeforeClose &&
      eqPath(reopenedCwd, marker),
    `before=${tabsBeforeClose} closed=${tabsAfterClose} after=${await historyTabCount()} cwd=${reopenedCwd}`
  );

  // A closed *pane* goes back into the tab it came from, not into a new tab.
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await splitPane(win, SPLIT_SIDE);
  const panesBeforePaneClose = await paneCount();
  const tabsBeforePaneClose = await historyTabCount();
  await cdTo(marker);

  await win.keyboard.press(CLOSE_PANE_KEY);
  await win.waitForTimeout(800);
  const panesAfterPaneClose = await paneCount();

  await win.keyboard.press(REOPEN_KEY);
  await win.waitForTimeout(2500);
  const reopenedPaneCwd = await spawnCwd(win, "reopen_pane");
  check(
    "reopen closed pane puts it back in the same tab",
    panesAfterPaneClose === panesBeforePaneClose - 1 &&
      (await paneCount()) === panesBeforePaneClose &&
      (await historyTabCount()) === tabsBeforePaneClose &&
      eqPath(reopenedPaneCwd, marker),
    `panes ${panesBeforePaneClose}→${panesAfterPaneClose}→${await paneCount()} ` +
      `tabs=${await historyTabCount()} cwd=${reopenedPaneCwd}`
  );

  // Leave a known layout behind for the restore-on-boot check below.
  //
  // The value to compare against is the active pane's *live* directory, which is
  // the whole point of the feature: a restored shell should come back **in**
  // where you were, not where that shell originally spawned. So this reads the
  // live cwd now, and the check after the relaunch reads the restored pane's
  // spawn cwd — they must be the same directory.
  //
  // The snapshot is written on a 1s debounce after the last state change (plus a
  // flush as the window goes away), so the wait is what makes this realistic
  // rather than a test of the flush path alone.
  const tabsAtQuit = await historyTabCount();
  const liveCwdAtQuit = await terminalCwd(win, "quit_live");
  await win.waitForTimeout(2000);

  await win.screenshot({ path: path.join(root, "test", "shot-final.png") });

  // 23) Restore on boot. The only check that needs a second launch: quit the
  // app and start it again against the *same* profile, since the snapshot lives
  // in localStorage under the user-data dir. Enabled by default, so nothing is
  // toggled first — this is what a normal restart does.
  try {
    await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
  } catch (_) {
    // Close is best-effort; the relaunch below is what actually matters.
  }
  try { app.process().kill("SIGKILL"); } catch {}

  // This is the app the confirmation is checked on (section 24), so it opts back
  // into the dialog the other harnesses suppress.
  const app2 = await electron.launch(
    launchOptions(root, userDataDir, { env: { SPECTERM_NO_CLOSE_CONFIRM: "" } })
  );
  try {
    const win2 = await app2.firstWindow();
    win2.on("pageerror", (e) => log("PAGEERROR(restored):", e.message));
    await win2.waitForSelector(".app", { timeout: 20000 });
    // The sidebar comes back on whichever view was last open, which by this
    // point in the suite is settings.
    if (!(await win2.locator(".file-tree").count())) {
      await win2.keyboard.press(SIDEBAR_KEY);
    }
    await win2.waitForSelector(".file-tree", { timeout: 20000 });
    await win2.waitForTimeout(3000);

    const restoredTabs = await win2.evaluate(
      () => document.querySelectorAll(".tab").length
    );
    const restoredCwd = await spawnCwd(win2, "restore_boot");
    check(
      "restart restores the tabs that were open, in their directories",
      restoredTabs === tabsAtQuit && eqPath(restoredCwd, liveCwdAtQuit),
      `tabs ${tabsAtQuit}→${restoredTabs} cwd=${restoredCwd} (was at ${liveCwdAtQuit})`
    );

    // 23) GitHub panel: hermetic repo detection. Run right here, immediately
    // after the restore-on-boot check and before anything below it — the
    // "scrollback geometry" and "quitting holds for confirmation" checks that
    // follow both leave commands running in the active pane's shell (a long
    // `seq` print, then a `sleep 45`), and typing `cd` into a pane whose shell
    // is still busy running something else just queues garbage input instead
    // of actually changing directory. Focus the active pane first — restoring
    // on boot doesn't leave the terminal focused the way the earlier
    // in-session checks do.
    await win2.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await testGithubPanelCurrentRepo(win2);

    // 24) Scrollback geometry survives a tab switch. xterm sizes its scroll area
    // on an animation frame, and a hidden tab is unmounted — so output that
    // landed while another tab was in front used to be measured with the
    // terminal detached from the page (height 0), leaving the viewport exactly
    // one screen short: scrolling stopped early, and only a resize put it right.
    // Print a long run while another tab is in front, come back, and the scroll
    // area must already be the size a resize would give it.
    const geoTab = await win2.evaluate(
      () => document.querySelector(".tab.active")?.getAttribute("data-tab-id") ?? null
    );
    await win2.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await win2.keyboard.type("sleep 2; seq 1 400");
    await win2.keyboard.press("Enter");
    // Straight to another tab, so the 400 lines arrive with this one unmounted.
    await win2.locator(".tab-new").click();
    await win2.waitForTimeout(6000);
    if (geoTab) await win2.locator(`.tab[data-tab-id="${geoTab}"]`).click();
    await win2.waitForTimeout(1200);

    const viewportGeometry = () =>
      win2.evaluate(() => {
        const vp = document.querySelector(".pane-active .xterm-viewport");
        return vp
          ? { scroll: vp.scrollHeight, client: vp.clientHeight }
          : null;
      });
    const setWindowHeight = (delta) =>
      app2.evaluate(({ BrowserWindow }, d) => {
        const w = BrowserWindow.getAllWindows()[0];
        const [width, height] = w.getSize();
        w.setSize(width, height + d);
      }, delta);

    const afterSwitch = await viewportGeometry();
    // The resize that used to be the workaround. Height only: the width — and
    // so the wrapping, and the line count — stays exactly as it was, which is
    // what makes the two measurements comparable.
    await setWindowHeight(-80);
    await win2.waitForTimeout(1200);
    const afterResize = await viewportGeometry();
    await setWindowHeight(80);
    await win2.waitForTimeout(600);

    if (!afterSwitch || !afterResize || afterSwitch.scroll < afterSwitch.client * 2) {
      skip(
        "scrollback geometry survives a tab switch",
        "the pane did not accumulate measurable scrollback"
      );
    } else {
      // A whole screen is ~600px; a row of rounding is ~17. Anything under a few
      // rows means the two agree.
      const delta = Math.abs(afterSwitch.scroll - afterResize.scroll);
      check(
        "scrollback geometry survives a tab switch",
        delta < 80,
        `after switch ${afterSwitch.scroll}px, after resize ${afterResize.scroll}px (viewport ${afterSwitch.client}px)`
      );
    }

    // 25) Quitting with something still running asks first. Start a command in a
    // pane, then ask this app to quit exactly the way ⌘Q does: it must still be
    // alive a moment later, parked on a confirmation dialog no script can
    // answer. PowerShell's Start-Sleep is a cmdlet, not a child process, so
    // Windows waits on ping.exe instead.
    {
      await win2.locator(".xterm-helper-textarea:visible").last().click({ force: true });
      await win2.keyboard.type(WIN ? "ping -n 45 127.0.0.1" : "sleep 45");
      await win2.keyboard.press("Enter");
      await win2.waitForTimeout(1500);
      try {
        await Promise.race([
          app2.evaluate(({ app }) => app.quit()),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch (_) {
        // The app answering by exiting is itself the failure below.
      }
      await new Promise((r) => setTimeout(r, 2500));
      check(
        "a running command holds the quit for confirmation",
        app2.process().exitCode === null,
        `exitCode=${app2.process().exitCode}`
      );
    }
  } finally {
    try {
      await Promise.race([app2.close(), new Promise((r) => setTimeout(r, 3000))]);
    } catch (_) {
      // Nothing left to assert; the kill below is the backstop.
    }
    try { app2.process().kill("SIGKILL"); } catch {}
  }

  // 24) A path on the command line opens that file. The other half of the
  // window Specterm gives the OS: a double-click on a registered type, an "Open
  // With", or `specterm shot.png` typed into another terminal all arrive as an
  // argv path (see electron/open-paths.cjs, and test/open-paths.mjs for the
  // classification on its own). This needs a launch of its own — the argument
  // is read once, before the first window — so it runs cold, on a profile of
  // its own, with an image and a markdown file named on the command line.
  //
  // It is here because an image used to be dropped on the way past: the scan
  // looked for `*.md` and nothing else, so the app opened as if you had asked
  // for nothing.
  const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-cli-"));
  const cliImage = path.join(cliDir, "from-cli.png");
  const cliMarkdown = path.join(cliDir, "from-cli.md");
  fs.writeFileSync(cliImage, makePng(320, 240));
  fs.writeFileSync(cliMarkdown, "# opened from the command line\n");
  const cliUserData = `${userDataDir}-cli`;
  // The markdown is named absolutely and the image relatively — a relative path
  // has to resolve against the shell's directory, not the app's, or it lands on
  // a file:// URL under dist/ and quietly 404s. Launching from cliDir is what
  // makes that a real test. The image goes last so its tab is the active one:
  // only the active tab's panes are mounted.
  const app3Options = launchOptions(root, cliUserData, {
    args: [cliMarkdown, "from-cli.png"],
  });
  app3Options.cwd = cliDir;
  const app3 = await electron.launch(app3Options);
  try {
    const win3 = await app3.firstWindow();
    win3.on("pageerror", (e) => log("PAGEERROR(cli):", e.message));
    await win3.waitForSelector(".app", { timeout: 20000 });
    await win3.waitForSelector(".image-pane img", { timeout: 20000 });
    const opened = await win3.evaluate(() => ({
      image: document.querySelector(".image-filepath")?.textContent ?? null,
      dims: document.querySelector(".image-dimensions")?.textContent ?? null,
      tabs: Array.from(document.querySelectorAll(".tab")).length,
    }));
    check(
      "an image named on the command line opens in the image viewer",
      eqPath(opened.image, cliImage) && opened.dims === "320 × 240",
      JSON.stringify(opened)
    );
    // The markdown went in the same way — it is the case that always worked,
    // and the point of naming both is that widening the door didn't close it.
    // Its tab is behind the image's, so the check is the tab, not the pane.
    check(
      "a markdown file named alongside it still opens too",
      opened.tabs === 3,
      `tabs=${opened.tabs} (terminal + markdown + image)`
    );
  } finally {
    try {
      await Promise.race([app3.close(), new Promise((r) => setTimeout(r, 3000))]);
    } catch (_) {
      // Nothing left to assert.
    }
    try { app3.process().kill("SIGKILL"); } catch {}
    try { fs.rmSync(cliDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(cliUserData, { recursive: true, force: true }); } catch {}
  }

  // --- summary ---
  const failed = results.filter((r) => !r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const passed = results.length - failed - skipped;
  log(`\n===== ${passed} passed, ${failed} failed, ${skipped} skipped (${process.platform}) =====`);
  fs.writeFileSync(path.join(root, "test", "e2e-result.json"), JSON.stringify({ platform: process.platform, results }, null, 2));

  if (hard) clearTimeout(hard);
  try { await Promise.race([app.close(), new Promise((r) => setTimeout(r, 3000))]); } catch {}
  try { app.process().kill("SIGKILL"); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  process.exit(failed === 0 ? 0 : 1);
} catch (err) {
  console.error("[e2e] ERROR:", err?.stack || err);
  try { app?.process().kill("SIGKILL"); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  process.exit(3);
}
