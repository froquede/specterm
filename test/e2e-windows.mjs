// End-to-end assertions for multiple windows and tab/pane tear-off.
//
// The gesture under test is "drag a tab out of the window", which no automation
// API can perform for real: Playwright's mouse is clamped to the window, and the
// drop target is decided by the host from the OS cursor. So the drag itself is
// driven as the synthetic PointerEvent sequence the renderer actually listens
// for (TabBar/Pane attach their move/up handlers to `window`), with the release
// point outside the viewport — the same input the browser would deliver.
//
// What matters is verified without scraping the terminal canvas, exactly as
// test/e2e.mjs does it: the shell writes to a temp file, and a shell that keeps
// its PID across the move is proof the same process came along.
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
const log = (...a) => console.log("[e2e-windows]", ...a);

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass });
  log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const hard = setTimeout(() => {
  console.error("[e2e-windows] HARD TIMEOUT");
  process.exit(2);
}, 300000);
hard.unref();

const NEW_TAB = MAC ? "Meta+T" : "Control+Shift+T";
const NEW_WINDOW = MAC ? "Meta+N" : "Control+Shift+N";
const COPY_KEY = MAC ? "Meta+C" : "Control+Shift+C";
const SETTINGS_KEY = MAC ? "Meta+Comma" : "Control+Shift+Comma";
const SPLIT_SIDE = MAC ? "Meta+Shift+D" : "Control+Shift+Enter";
const CLOSE_PANE = MAC ? "Meta+W" : "Control+Shift+W";
const CLOSE_TAB = MAC ? "Meta+Shift+W" : "Control+Shift+Q";

// Printed into a terminal before it is moved; it may only reappear in the
// destination window if the buffer was serialized and replayed there.
const MARKER = "TEAROFF_MARKER_42";

const userDataDir = path.join(
  os.tmpdir(),
  `specterm-e2e-win-${process.pid}-${Date.now()}`
);
fs.mkdirSync(userDataDir, { recursive: true });

// Have the focused pane's shell write an expression's output to a temp file.
// Same trick as the main suite: renderer- and shell-agnostic, no canvas reads.
async function shellValue(win, marker, expr, timeoutMs = 15000) {
  const outFile = path.join(os.tmpdir(), `specterm_win_${marker}.txt`);
  try {
    fs.unlinkSync(outFile);
  } catch {}
  const cmd = WIN
    ? `${expr} | Out-File -Encoding ascii -FilePath "${outFile}"`
    : `${expr} > "${outFile}"`;
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.type(cmd);
  await win.keyboard.press("Enter");
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(outFile)) {
      const v = fs.readFileSync(outFile, "utf8").trim();
      if (v) return v;
    }
    await win.waitForTimeout(300);
  }
  return null;
}

// The PID of the shell running in the focused pane. Identity across a tear-off
// is the whole point: a rebuilt terminal that spawned a fresh shell would report
// a different number.
const shellPid = (win, marker) =>
  shellValue(win, marker, WIN ? "$PID" : 'printf "%s" "$$"');

const tabIds = (win) =>
  win.evaluate(() =>
    Array.from(document.querySelectorAll("[data-tab-id]")).map((e) =>
      e.getAttribute("data-tab-id")
    )
  );

const paneIds = (win) =>
  win.evaluate(() =>
    Array.from(document.querySelectorAll("[data-pane-id]")).map((e) =>
      e.getAttribute("data-pane-id")
    )
  );

// Read the terminal the only way that doesn't mean scraping a WebGL canvas:
// drag a selection across it and copy, then read the OS clipboard host-side.
async function selectAndCopy(win) {
  await app.evaluate(({ clipboard }) => clipboard.writeText("<<EMPTY>>"));
  const box = await win.locator(".xterm-screen").first().boundingBox();
  await win.mouse.move(box.x + 4, box.y + 4);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width - 8, box.y + box.height - 8, {
    steps: 14,
  });
  await win.mouse.up();
  await win.waitForTimeout(300);
  await win.keyboard.press(COPY_KEY);
  await win.waitForTimeout(500);
  return app.evaluate(({ clipboard }) => clipboard.readText());
}

async function printMarker(win) {
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.type(WIN ? `Write-Output ${MARKER}` : `printf '${MARKER}\\n'`);
  await win.keyboard.press("Enter");
  await win.waitForTimeout(1000);
}

// Drive the drag the renderer listens for, releasing outside the window.
// `selector` picks the grab handle: a tab chip, or a pane's title bar. `via`,
// when given, is passed over on the way out (its centre), for a drag that
// crosses another drop target before it leaves.
const dragOutOfWindow = (win, selector, via = null) =>
  win.evaluate(([sel, viaSel]) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`no element for ${sel}`);
    const box = el.getBoundingClientRect();
    const at = (x, y) => ({
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    const viaEl = viaSel ? document.querySelector(viaSel) : null;
    const v = viaEl?.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent("pointerdown", at(startX, startY)));
    // Past the drag threshold first, still inside — then clear of the window.
    for (const [x, y] of [
      [startX + 20, startY + 20],
      ...(v ? [[v.x + v.width / 2, v.y + v.height / 2]] : []),
      [startX + 60, startY + 200],
      [-140, 320],
    ]) {
      el.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
      window.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
    }
    el.dispatchEvent(new PointerEvent("pointerup", at(-140, 320)));
    window.dispatchEvent(new PointerEvent("pointerup", at(-140, 320)));
  }, [selector, via]);

// Drag `selector`'s grab handle onto `targetSelector` and release there — an
// in-window drop, unlike dragOutOfWindow above. Same synthetic sequence: the
// renderer's handlers live on the grabbed element, so every event goes to it.
const dragOnto = (win, selector, targetSelector) =>
  win.evaluate(([sel, tsel]) => {
    const el = document.querySelector(sel);
    const target = document.querySelector(tsel);
    if (!el) throw new Error(`no element for ${sel}`);
    if (!target) throw new Error(`no element for ${tsel}`);
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const at = (x, y) => ({
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    // The far end of the target, where the bar is empty rather than covered by
    // a tab chip: dropping on a chip is the other gesture entirely.
    const endX = t.x + t.width - 12;
    const endY = t.y + t.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", at(startX, startY)));
    for (const [x, y] of [
      [startX + 20, startY + 20],
      [endX, endY],
      [endX, endY],
    ]) {
      el.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
      window.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
    }
    el.dispatchEvent(new PointerEvent("pointerup", at(endX, endY)));
    window.dispatchEvent(new PointerEvent("pointerup", at(endX, endY)));
  }, [selector, targetSelector]);

// Start a drag and leave it hanging outside the window: no release, so the
// gesture is still in flight when this resolves. Used to observe what the *other*
// window shows while a drag hovers it.
const hoverOutOfWindow = (win, selector) =>
  win.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`no element for ${sel}`);
    const box = el.getBoundingClientRect();
    const at = (x, y) => ({
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", at(startX, startY)));
    for (const [x, y] of [
      [startX + 20, startY + 20],
      [-140, 320],
      [-150, 330],
    ]) {
      el.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
      window.dispatchEvent(new PointerEvent("pointermove", at(x, y)));
    }
  }, selector);

const cancelDrag = (win, selector) =>
  win.evaluate((sel) => {
    const el = document.querySelector(sel);
    const ev = () =>
      new PointerEvent("pointercancel", {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        clientX: -150,
        clientY: 330,
      });
    el?.dispatchEvent(ev());
    window.dispatchEvent(ev());
  }, selector);

const dropOverlay = (win) =>
  win.evaluate(() => !!document.querySelector(".window-drop-overlay"));

let app;
try {
  app = await electron.launch(launchOptions(root, userDataDir));

  const winA = await app.firstWindow();
  await winA.waitForSelector(".file-tree", { timeout: 20000 });
  await winA.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
  await winA.waitForTimeout(1200);

  check(
    "a window opens with exactly one terminal tab",
    (await tabIds(winA)).length === 1,
    `tabs=${(await tabIds(winA)).length}`
  );

  // --- new window ---------------------------------------------------------
  await winA.keyboard.press(NEW_WINDOW);
  await winA.waitForTimeout(2500);
  const afterNew = app.windows();
  check("the new-window shortcut opens a second window", afterNew.length === 2,
    `windows=${afterNew.length}`);

  const winB = afterNew.find((w) => w !== winA);
  await winB.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
  await winB.waitForTimeout(1500);

  // Independent PTY routing: each window drives its own shell. If output were
  // still fanned out to a single window, one of these would come back null.
  const pidA = await shellPid(winA, "a1");
  const pidB = await shellPid(winB, "b1");
  check(
    "each window runs its own shell",
    !!pidA && !!pidB && pidA !== pidB,
    `A=${pidA} B=${pidB}`
  );

  // --- cross-window settings sync -----------------------------------------
  // Each window holds its own copy of the theme, so changing it in one has to
  // reach the others through the host relay rather than waiting for a restart.
  const bgOf = (win) =>
    win.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()
    );
  const bgBefore = await bgOf(winB);

  await winA.keyboard.press(SETTINGS_KEY);
  await winA.waitForSelector("#theme-select", { timeout: 10000 });
  const otherTheme = await winA.evaluate(() => {
    const sel = document.querySelector("#theme-select");
    const opt = Array.from(sel.options).find((o) => o.value !== sel.value);
    return opt ? opt.value : null;
  });
  if (otherTheme) {
    await winA.selectOption("#theme-select", otherTheme);
    await winA.waitForTimeout(1200);
    const bgA = await bgOf(winA);
    const bgAfter = await bgOf(winB);
    check(
      "a theme change in one window reaches the others",
      bgAfter === bgA && bgAfter !== bgBefore,
      `B: ${bgBefore} → ${bgAfter}, A: ${bgA}`
    );
  } else {
    check("a theme change in one window reaches the others", false,
      "no alternative theme to pick");
  }
  await winA.keyboard.press(SETTINGS_KEY);
  await winA.waitForTimeout(600);

  // --- updater replies reach a window that didn't own the launch check -----
  // Only the first window is handed the check claim (windowBootArg in
  // electron/main.cjs), but every window's Settings has the button, and the
  // host broadcasts updater events to all of them. A window that subscribed
  // only when it owned the claim never heard its own answer: the button went
  // to "Checking…" and stayed there for the life of the window. Unpackaged the
  // host replies "dev", which the store reads as "you're current", so the
  // label has to come back on its own.
  await winB.keyboard.press(SETTINGS_KEY);
  await winB.waitForSelector(".updater-button", { timeout: 10000 });
  const updaterText = async () =>
    (await winB.locator(".updater-button .updater-label.base").innerText()).trim();
  await winB.locator(".updater-button").click();
  let settledLabel = null;
  for (let i = 0; i < 40; i++) {
    const label = await updaterText();
    if (!/Checking/i.test(label)) {
      settledLabel = label;
      break;
    }
    await winB.waitForTimeout(250);
  }
  check(
    "a window that didn't own the launch check still hears the updater reply",
    !!settledLabel,
    settledLabel ? `label=${settledLabel}` : "stuck on Checking…"
  );
  await winB.keyboard.press(SETTINGS_KEY);
  await winB.waitForTimeout(600);

  // --- tear a tab off ------------------------------------------------------
  // A second tab, so the move isn't refused as "the window's only tab".
  await winA.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await winA.keyboard.press(NEW_TAB);
  await winA.waitForTimeout(1800);
  const before = await tabIds(winA);
  check("a second tab opens in window A", before.length === 2, `tabs=${before.length}`);

  const movedPid = await shellPid(winA, "moved");
  check("the tab to be moved has a live shell", !!movedPid, `pid=${movedPid}`);

  await printMarker(winA);

  // The cursor really is somewhere over the screen during this run, and the host
  // decides the drop from it. Windows A and B are stacked at the default
  // position, so the release may land on B (adopt) or on empty desktop (new
  // window); both are correct outcomes and both are asserted below.
  // On its way out the chip crosses the other chip's middle, where a release
  // would merge the two: leaving the window has to win over that.
  const activeTabSel = `[data-tab-id="${before[1]}"]`;
  await dragOutOfWindow(winA, activeTabSel, `[data-tab-id="${before[0]}"]`);
  await winA.waitForTimeout(3000);

  const afterTear = app.windows();
  const remaining = await tabIds(winA);
  check(
    "the torn-off tab leaves the source window",
    remaining.length === 1,
    `tabs=${remaining.length}`
  );
  const remainingPanes = await winA.$$eval(".pane[data-pane-id]", (els) => els.length);
  check(
    "crossing another chip's middle on the way out doesn't merge into it",
    remainingPanes === 1,
    `panes=${remainingPanes}`
  );

  // Wherever it landed, find the window now holding it and confirm the shell
  // that came along is the same process.
  const candidates = afterTear.filter((w) => w !== winA);
  let landed = null;
  for (const w of candidates) {
    try {
      await w.waitForSelector(".xterm-helper-textarea", { timeout: 15000 });
      const ids = await tabIds(w);
      // The adopting window gained a tab; a brand-new window has exactly one.
      if (ids.length >= 1) landed = w;
    } catch {
      /* window not ready — try the next */
    }
  }
  check("the tab landed in a window", !!landed, `windows=${afterTear.length}`);

  if (landed) {
    await landed.waitForTimeout(1500);

    // Before typing anything into it: the scrollback the move carried over.
    const replayed = await selectAndCopy(landed);
    check(
      "the moved terminal kept its scrollback",
      replayed.includes(MARKER),
      `marker=${replayed.includes(MARKER)}`
    );

    const adoptedPid = await shellPid(landed, "adopted");
    check(
      "the moved tab kept its shell process (PTY survived the move)",
      !!adoptedPid && adoptedPid === movedPid,
      `before=${movedPid} after=${adoptedPid}`
    );

    // --- tear a single pane off ---------------------------------------------
    // Split, then drag the new pane's title bar out. A pane that leaves becomes
    // a tab wherever it lands.
    await landed.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await landed.keyboard.press(SPLIT_SIDE);
    await landed.waitForTimeout(2000);
    const panesBefore = await paneIds(landed);
    check("the pane splits in two", panesBefore.length === 2,
      `panes=${panesBefore.length}`);

    if (panesBefore.length === 2) {
      const panePid = await shellPid(landed, "pane");
      await dragOutOfWindow(
        landed,
        `[data-pane-id="${panesBefore[1]}"] .pane-titlebar`
      );
      await landed.waitForTimeout(3000);
      const panesAfter = await paneIds(landed);
      check(
        "the torn-off pane leaves the source window",
        panesAfter.length === 1,
        `panes=${panesAfter.length}`
      );

      // Find whichever window now runs that shell.
      let paneLanded = null;
      for (const w of app.windows()) {
        if (w === landed) continue;
        try {
          await w.waitForSelector(".xterm-helper-textarea", { timeout: 10000 });
          if ((await shellPid(w, `pl${app.windows().indexOf(w)}`)) === panePid) {
            paneLanded = w;
            break;
          }
        } catch {
          /* not this one */
        }
      }
      check(
        "the torn-off pane kept its shell process",
        !!paneLanded,
        `pid=${panePid}`
      );
    }
  }

  // --- a pane dropped on the tab bar becomes a tab -------------------------
  // The drop lands on the bar itself, past the last chip. Dropping *on* a chip
  // is the pre-existing move-into-that-tab gesture; this is the one that had no
  // target at all before, forcing "open an empty tab, then drag onto it".
  await winA.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await winA.keyboard.press(SPLIT_SIDE);
  await winA.waitForTimeout(2000);
  const barPanes = await paneIds(winA);
  const barTabsBefore = await tabIds(winA);
  check("the pane splits before the tab-bar drop", barPanes.length === 2,
    `panes=${barPanes.length}`);

  if (barPanes.length === 2) {
    const barPid = await shellPid(winA, "bar");
    await dragOnto(winA, `[data-pane-id="${barPanes[1]}"] .pane-titlebar`, ".tab-bar");
    await winA.waitForTimeout(1500);
    const barTabsAfter = await tabIds(winA);
    const barPanesAfter = await paneIds(winA);
    check(
      "a pane dropped on the tab bar opens as a new tab",
      barTabsAfter.length === barTabsBefore.length + 1,
      `tabs ${barTabsBefore.length} → ${barTabsAfter.length}`
    );
    // The new tab is shown and holds exactly the moved pane, still running the
    // same shell — a tab built around a rebuilt terminal would report another.
    check(
      "the new tab holds just the moved pane",
      barPanesAfter.length === 1 && barPanesAfter[0] === barPanes[1],
      `panes=${barPanesAfter.join(",")}`
    );
    check(
      "the pane kept its shell on the way into the new tab",
      (await shellPid(winA, "bar2")) === barPid,
      `pid=${barPid}`
    );
  }

  // --- merge a window back into another one --------------------------------
  // A torn-off window holds exactly one tab, and that used to be refused as
  // "the window's only tab" — so a window could be created by a drag but never
  // undone by one. Dropping it onto another window is a merge: allowed, and the
  // emptied window closes behind it.
  //
  // The host reads the *real* cursor to decide where a drop landed, and no
  // automation API moves that. So make the answer inevitable: spread window A
  // across the whole work area of whatever display the cursor is on, and any
  // release from another window resolves to A.
  const cursorArea = await app.evaluate(({ screen }) =>
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  );
  const bwA = await app.browserWindow(winA);
  await bwA.evaluate((w, bounds) => w.setBounds(bounds), cursorArea);
  await winA.waitForTimeout(600);

  const tabsInABefore = (await tabIds(winA)).length;
  const winsBefore = new Set(app.windows());
  await winA.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await winA.keyboard.press(NEW_WINDOW);
  await winA.waitForTimeout(2500);
  const solo = app.windows().find((w) => !winsBefore.has(w));
  check("a window opens to be merged back", !!solo);

  if (solo) {
    await solo.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await solo.waitForTimeout(1500);
    const soloTabs = await tabIds(solo);
    const soloPid = await shellPid(solo, "solo");
    check("the window to merge holds a single tab", soloTabs.length === 1,
      `tabs=${soloTabs.length}`);

    // --- the destination window says a drag is over it ---------------------
    // Window A can't feel this drag: every pointer event belongs to the window
    // it started in. The host watches the real cursor and tells A instead — so
    // this asserts the one thing that couldn't be done from the renderer.
    check("no drop overlay before the drag", !(await dropOverlay(winA)));

    await hoverOutOfWindow(solo, `[data-tab-id="${soloTabs[0]}"]`);
    await winA.waitForTimeout(600);
    check(
      "the window under the drag shows it is about to receive the tab",
      await dropOverlay(winA)
    );
    check(
      "the window the drag came from shows no such thing",
      !(await dropOverlay(solo))
    );

    // No pointer has moved since. The host puts the highlight out when the
    // pings stop — that's what saves it from a source window that dies
    // mid-drag — so a drag parked over a window has to keep saying it's there.
    // This waits past that timeout to prove the heartbeat does.
    await winA.waitForTimeout(1500);
    check(
      "a drag held still over the window keeps it lit",
      await dropOverlay(winA)
    );

    await cancelDrag(solo, `[data-tab-id="${soloTabs[0]}"]`);
    // Well inside the idle timeout, so this can only be the drag ending.
    await winA.waitForTimeout(400);
    check("cancelling the drag puts the overlay out", !(await dropOverlay(winA)));

    await dragOutOfWindow(solo, `[data-tab-id="${soloTabs[0]}"]`);
    await winA.waitForTimeout(3000);

    check(
      "a window emptied by the merge closes itself",
      !app.windows().includes(solo),
      `windows=${app.windows().length}`
    );
    check(
      "the merged tab arrives in the window under the cursor",
      (await tabIds(winA)).length === tabsInABefore + 1,
      `tabs ${tabsInABefore} → ${(await tabIds(winA)).length}`
    );
    const mergedPid = await shellPid(winA, "merged");
    check(
      "the merged tab kept its shell process",
      !!mergedPid && mergedPid === soloPid,
      `before=${soloPid} after=${mergedPid}`
    );
  }

  // --- "Move to new window" from the tab menu ------------------------------
  // The same handover as a tear-off, asked for from a menu. Window A still
  // covers the whole work area under the cursor (see the merge above), so a
  // menu move started in any *other* window has A right under the pointer — and
  // must still get a window of its own rather than land in A, because nobody
  // dropped anything there.
  {
    const other = app.windows().find((w) => w !== winA);
    if (!other) {
      check("a second window is there for the menu move", false);
    } else {
      await other.locator(".xterm-helper-textarea:visible").last().click({ force: true });
      await other.keyboard.press(NEW_TAB);
      await other.waitForTimeout(1800);
      const otherTabs = await tabIds(other);
      const menuPid = await shellPid(other, "menu");
      const tabsInA = (await tabIds(winA)).length;
      const winsBeforeMenu = new Set(app.windows());

      await other.locator(`[data-tab-id="${otherTabs.at(-1)}"]`).click({ button: "right" });
      await other.waitForTimeout(300);
      check(
        "right-click on a tab chip opens its menu",
        await other.locator(".context-menu").isVisible()
      );
      await other.locator('.context-menu-item[data-action="new-window"]').click();
      await other.waitForTimeout(3000);

      const fresh = app.windows().find((w) => !winsBeforeMenu.has(w));
      check(
        "Move to new window opens a window for the tab",
        !!fresh && (await tabIds(other)).length === otherTabs.length - 1,
        `new window=${!!fresh} tabs ${otherTabs.length} → ${(await tabIds(other)).length}`
      );
      check(
        "a window under the cursor doesn't take the tab",
        (await tabIds(winA)).length === tabsInA,
        `A tabs ${tabsInA} → ${(await tabIds(winA)).length}`
      );
      if (fresh) {
        await fresh.waitForSelector(".xterm-helper-textarea", { timeout: 15000 });
        await fresh.waitForTimeout(1000);
        check(
          "the tab moved by the menu kept its shell",
          (await shellPid(fresh, "menu2")) === menuPid,
          `pid=${menuPid}`
        );
      }
    }
  }

  // --- closing the last pane closes its window -----------------------------
  // A window down to one tab holding one pane has nothing left to show once that
  // pane goes, so the user's close gestures (⌘W, the tab's X, ⌘⇧W) take the
  // window with it. A window holding more just loses the pane. A shell that
  // exits on its own still leaves a fresh terminal behind: every shell exits on
  // the way out of a Quit, and those exits must not close windows.
  const savedWindows = () => {
    try {
      const file = path.join(userDataDir, "session.json");
      return JSON.parse(fs.readFileSync(file, "utf8")).windows.length;
    } catch {
      return 0;
    }
  };
  const isAlive = (pid) => {
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch {
      return false;
    }
  };
  const focusTerminal = (win) =>
    win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  // The window is gone before the gesture finishes (between a key's down and up,
  // or before the click returns), so Playwright ends it against a closed page.
  // That is the outcome under test, not an error.
  const closingGesture = (gesture) => gesture.catch(() => {});
  const openWindow = async () => {
    const before = new Set(app.windows());
    await focusTerminal(winA);
    await winA.keyboard.press(NEW_WINDOW);
    await winA.waitForTimeout(2500);
    const win = app.windows().find((w) => !before.has(w));
    await win?.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await win?.waitForTimeout(1500);
    return win;
  };

  await winA.waitForTimeout(3000);
  const savedBefore = savedWindows();

  const byShortcut = await openWindow();
  check("a window opens to close with its last pane", !!byShortcut);
  if (byShortcut) {
    const lastPid = await shellPid(byShortcut, "lastpane");
    await focusTerminal(byShortcut);
    await closingGesture(byShortcut.keyboard.press(CLOSE_PANE));
    await winA.waitForTimeout(2500);
    check(
      "closing the only pane of the only tab closes the window",
      !app.windows().includes(byShortcut),
      `windows=${app.windows().length}`
    );
    check(
      "its shell dies instead of waiting in the tray",
      !!lastPid && !isAlive(lastPid),
      `pid=${lastPid}`
    );
  }

  const split = await openWindow();
  if (split) {
    await focusTerminal(split);
    await split.keyboard.press(SPLIT_SIDE);
    await split.waitForTimeout(1500);
    await focusTerminal(split);
    await split.keyboard.press(CLOSE_PANE);
    await split.waitForTimeout(1500);
    check(
      "with two panes, closing one leaves the window open",
      app.windows().includes(split) && (await paneIds(split)).length === 1,
      `panes=${app.windows().includes(split) ? (await paneIds(split)).length : "window gone"}`
    );
    if (app.windows().includes(split)) {
      await closingGesture(split.locator(".tab-close").first().click());
      await winA.waitForTimeout(2500);
      check(
        "the tab's X closes the window once it is down to one pane",
        !app.windows().includes(split),
        `windows=${app.windows().length}`
      );
    }
  }

  const exited = await openWindow();
  if (exited) {
    await focusTerminal(exited);
    await exited.keyboard.type("exit");
    await exited.keyboard.press("Enter");
    await exited.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await winA.waitForTimeout(2500);
    check(
      "a shell exiting on its own leaves the window with a fresh terminal",
      app.windows().includes(exited) && (await tabIds(exited)).length === 1,
      `windows=${app.windows().length}`
    );
    if (app.windows().includes(exited)) {
      await focusTerminal(exited);
      await closingGesture(exited.keyboard.press(CLOSE_TAB));
      await winA.waitForTimeout(2500);
      check(
        "the close-tab shortcut closes the window too",
        !app.windows().includes(exited),
        `windows=${app.windows().length}`
      );
    }
  }

  await winA.waitForTimeout(3000);
  check(
    "windows closed with their last pane stay out of the saved session",
    savedWindows() === savedBefore,
    `saved ${savedBefore} → ${savedWindows()}`
  );

  // --- per-window teardown -------------------------------------------------
  // Closing one window must not take another's terminals down with it.
  const survivor = app.windows().find((w) => w !== winA);
  await winA.close();
  await new Promise((r) => setTimeout(r, 2000));
  if (survivor) {
    const stillAlive = await shellPid(survivor, "survivor");
    check(
      "closing a window leaves the other windows' shells running",
      !!stillAlive,
      `pid=${stillAlive}`
    );
  } else {
    check("closing a window leaves the other windows' shells running", false,
      "no surviving window");
  }
} catch (err) {
  console.error("[e2e-windows] ERROR:", err?.message || err);
  results.push({ name: "suite completed", pass: false });
} finally {
  try {
    await app?.close();
  } catch {}
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}

// --- two or more tabs ask before a close or a quit ---------------------------
// Everything above runs with the confirmation off (see launch.mjs): a native
// dialog is something no script can answer. These launches turn it back on and
// read the answer the only way left: whether the window, or the app, is still
// there a moment after being told to go. A dialog that is up stays up, so each
// held close needs a launch of its own, killed at the end.
async function withConfirmingApp(label, body) {
  const dir = path.join(os.tmpdir(), `specterm-e2e-win-${label}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  let confirming;
  // Held from the start: once the app has quit, Playwright can no longer reach
  // the process through it, and whether it quit is exactly what gets asked.
  let proc;
  try {
    confirming = await electron.launch(
      launchOptions(root, dir, { env: { SPECTERM_NO_CLOSE_CONFIRM: "" } })
    );
    proc = confirming.process();
    const win = await confirming.firstWindow();
    await win.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await win.waitForTimeout(1500);
    await body(confirming, win, proc);
  } catch (err) {
    console.error(`[e2e-windows] ERROR (${label}):`, err?.message || err);
    results.push({ name: `${label} completed`, pass: false });
  } finally {
    try {
      await Promise.race([confirming?.close(), new Promise((r) => setTimeout(r, 3000))]);
    } catch {}
    try {
      proc?.kill("SIGKILL");
    } catch {}
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

const newTab = async (win) => {
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.press(NEW_TAB);
  await win.waitForTimeout(1500);
};

// The window's own close button and Alt+F4 both arrive as a close request.
const requestClose = async (app, win) => {
  const bw = await app.browserWindow(win);
  await bw.evaluate((w) => w.close()).catch(() => {});
  await new Promise((r) => setTimeout(r, 2500));
};

// The way ⌘Q (and the Alt+F4 binding) quit.
const requestQuit = async (app) => {
  await Promise.race([
    app.evaluate(({ app }) => app.quit()).catch(() => {}),
    new Promise((r) => setTimeout(r, 2000)),
  ]);
  await new Promise((r) => setTimeout(r, 2500));
};

await withConfirmingApp("close", async (app, win) => {
  const before = new Set(app.windows());
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.press(NEW_WINDOW);
  await win.waitForTimeout(2500);
  const single = app.windows().find((w) => !before.has(w));
  if (single) {
    await single.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await single.waitForTimeout(1500);
    await requestClose(app, single);
    check(
      "a window with one tab closes without asking",
      !app.windows().includes(single),
      `windows=${app.windows().length}`
    );
  } else {
    check("a window with one tab closes without asking", false, "no second window");
  }

  // One tab split in two counts as much as two tabs. The dialog this leaves up
  // belongs to that window alone, so the next check can still drive the first.
  const beforeSplit = new Set(app.windows());
  await win.locator(".xterm-helper-textarea:visible").last().click({ force: true });
  await win.keyboard.press(NEW_WINDOW);
  await win.waitForTimeout(2500);
  const split = app.windows().find((w) => !beforeSplit.has(w));
  if (split) {
    await split.waitForSelector(".xterm-helper-textarea", { timeout: 20000 });
    await split.waitForTimeout(1500);
    await split.locator(".xterm-helper-textarea:visible").last().click({ force: true });
    await split.keyboard.press(SPLIT_SIDE);
    await split.waitForTimeout(1500);
    await requestClose(app, split);
    check(
      "a window with one tab split in two holds its close for confirmation",
      app.windows().includes(split) && (await paneIds(split)).length === 2,
      `windows=${app.windows().length}`
    );
  } else {
    check("a window with one tab split in two holds its close for confirmation", false,
      "no split window");
  }

  await newTab(win);
  await requestClose(app, win);
  check(
    "a window with two tabs holds its close for confirmation",
    app.windows().includes(win) && (await tabIds(win)).length === 2,
    `windows=${app.windows().length}`
  );
});

await withConfirmingApp("quit-one", async (app, _win, proc) => {
  await requestQuit(app);
  check(
    "quitting with one idle tab doesn't ask",
    proc.exitCode !== null || proc.signalCode !== null,
    `exitCode=${proc.exitCode}`
  );
});

await withConfirmingApp("quit-two", async (app, win, proc) => {
  await newTab(win);
  await requestQuit(app);
  check(
    "quitting with two tabs open holds for confirmation",
    proc.exitCode === null && proc.signalCode === null,
    `exitCode=${proc.exitCode}`
  );
});

const failed = results.filter((r) => !r.pass).length;
log("");
log(`===== ${results.length - failed} passed, ${failed} failed (${process.platform}) =====`);
process.exit(failed ? 1 : 0);
