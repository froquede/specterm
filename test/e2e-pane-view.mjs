// Pane view: focus (zoom), collapse and hide. Drives the built app, takes a
// screenshot of each state into SHOTS_DIR, and checks the one thing a
// screenshot can't show: a folded terminal keeps its pty size.
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import http from "node:http";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shots = process.env.SHOTS_DIR || os.tmpdir();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-paneview-"));
const sizeFile = path.join(os.tmpdir(), `specterm_paneview_${process.pid}.txt`);
const results = [];
const check = (name, pass, detail = "") => {
  results.push(pass);
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The loop rewrites the file every 200ms; a read can land between truncate and
// write, so take the first non-empty answer.
const readSize = async () => {
  for (let i = 0; i < 10; i++) {
    const v = fs.existsSync(sizeFile) ? fs.readFileSync(sizeFile, "utf8").trim() : "";
    if (v) return v;
    await sleep(50);
  }
  return "";
};

const app = await electron.launch(launchOptions(root, userDataDir));
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 760 }).catch(() => {});
await win.waitForSelector(".pane .xterm-helper-textarea", { timeout: 20000 });
await sleep(1500);

const panes = () => win.$$eval("[data-pane-id]", (els) => els.map((e) => e.getAttribute("data-pane-id")));
const typeIn = async (paneId, text) => {
  await win.click(`[data-pane-id="${paneId}"] .pane-content`, { force: true });
  await win.keyboard.type(text);
  await win.keyboard.press("Enter");
};
const shot = (name) => win.screenshot({ path: path.join(shots, `${name}.png`) });
const isFolded = (paneId) => win.$eval(`[data-pane-id="${paneId}"]`, (e) => e.classList.contains("pane-collapsed"));
const btn = (paneId, label) => `[data-pane-id="${paneId}"] button[aria-label="${label}"]`;

// Three panes: A | (B / C).
const [a] = await panes();
await win.keyboard.press("Control+Shift+Enter");
await sleep(800);
await win.keyboard.press("Control+Shift+s");
await sleep(1200);
const [, b, c] = await panes();
check("three panes", (await panes()).length === 3);

// Pane A reports its pty size on a loop, so a resize shows up in the file.
await typeIn(a, `while true; do stty size > ${sizeFile}; sleep 0.2; done &`);
await typeIn(a, "clear; echo pane A; ls /usr");
await typeIn(b, "echo pane B; echo secret-token=abc123");
await typeIn(c, "echo pane C");
await sleep(800);
const before = await readSize();

await win.hover(`[data-pane-id="${b}"] .pane-titlebar`);
await sleep(200);
await shot("1-buttons");

// Collapse A (side by side → a vertical strip).
await win.click(btn(a, "Collapse pane"));
await sleep(900);
const during = await readSize();
check("collapsed pane keeps its pty size", during === before, `${before} → ${during}`);
const aWidth = await win.$eval(`[data-pane-id="${a}"]`, (e) => e.getBoundingClientRect().width);
check("collapsed side-by-side pane is a strip", aWidth < 40, `width=${aWidth}`);
await shot("2-collapsed-side");

// Collapse C too (stacked → a bar at the bottom).
await win.click(btn(c, "Collapse pane"));
await sleep(500);
const cHeight = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect().height);
check("collapsed stacked pane is a bar", cHeight < 40, `height=${cHeight}`);
await shot("3-collapsed-both");

// Click the strips to bring them back.
await win.click(`[data-pane-id="${a}"] .pane-titlebar`);
await win.click(`[data-pane-id="${c}"] .pane-titlebar`);
await sleep(600);
const aBack = await win.$eval(`[data-pane-id="${a}"]`, (e) => e.getBoundingClientRect().width);
check("click on the strip expands it", aBack > 200, `width=${aBack}`);
const after = await readSize();
check("expanded pane is back at its size", after === before, `${before} → ${after}`);

// The collapse chord twice in a row takes the fold back; after a pause it
// folds the pane focus was handed to instead.
const active = () => win.$eval(".pane-active", (e) => e.getAttribute("data-pane-id"));
await win.click(`[data-pane-id="${a}"] .pane-content`, { force: true });
await win.keyboard.press("Control+Alt+m");
await sleep(150);
const handed = await active();
check("collapse chord hands focus on at once", handed !== a && (await isFolded(a)), `active=${handed}`);
await win.keyboard.press("Control+Alt+m");
await sleep(300);
check("second press undoes the fold", !(await isFolded(a)) && !(await isFolded(handed)) && (await active()) === a);
await win.keyboard.press("Control+Alt+m");
await sleep(1800);
const next = await active();
await win.keyboard.press("Control+Alt+m");
await sleep(300);
check("after a pause it folds the next pane", (await isFolded(a)) && (await isFolded(next)));
await win.click(`[data-pane-id="${a}"] .pane-titlebar`);
await win.click(`[data-pane-id="${next}"] .pane-titlebar`);
await sleep(400);

// Hide B.
await win.click(btn(b, "Hide pane content"));
await sleep(300);
check("hidden pane shows a cover", !!(await win.$(`[data-pane-id="${b}"] .pane-privacy-cover`)));
await shot("4-hidden");

// Focus C: it takes the workspace.
await win.click(btn(c, "Focus pane"));
await sleep(600);
const ws = await win.$eval("[data-split-root]", (e) => e.getBoundingClientRect());
const cz = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect());
check("focused pane fills the workspace", cz.width > ws.width - 10 && cz.height > ws.height - 10, `${cz.width}x${cz.height} of ${ws.width}x${ws.height}`);
await sleep(400);
check("panes behind the focused one keep their pty size", (await readSize()) === before);
await shot("5-focused");

// Keyboard: restore with the same chord.
await win.keyboard.press("Control+Alt+Enter");
await sleep(600);
const cBack = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect());
check("chord restores the layout", cBack.width < ws.width - 100, `width=${cBack.width}`);

// Double-click on the bar does the same, and the second one puts the pane back
// at exactly the size it had.
const bar = (paneId) => `[data-pane-id="${paneId}"] .pane-title`;
await win.dblclick(bar(c));
await sleep(600);
const cDbl = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect());
check("double-click on the bar focuses the pane", cDbl.width > ws.width - 10 && cDbl.height > ws.height - 10, `${cDbl.width}x${cDbl.height}`);
await shot("5b-dblclick-focused");
await win.dblclick(bar(c));
await sleep(600);
const cDblBack = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect());
check(
  "second double-click restores the same size",
  Math.abs(cDblBack.width - cBack.width) < 1 && Math.abs(cDblBack.height - cBack.height) < 1,
  `${cBack.width}x${cBack.height} → ${cDblBack.width}x${cDblBack.height}`
);
// A quick double press on a view button is two presses of that button, not a
// bar double-click on top of them. (Hide, because it stays put: the focus
// button moves with the pane, so a second press lands somewhere else.)
await win.dblclick(btn(c, "Hide pane content"));
await sleep(600);
const cBtn = await win.$eval(`[data-pane-id="${c}"]`, (e) => e.getBoundingClientRect());
check(
  "double press on a bar button doesn't focus the pane",
  Math.abs(cBtn.width - cBack.width) < 1 && !(await win.$(`[data-pane-id="${c}"] .pane-privacy-cover`)),
  `width=${cBtn.width}`
);

// Hidden content leaves layout too, and the shell keeps its size meanwhile.
await win.click(btn(b, "Show pane content"));
await win.click(btn(a, "Hide pane content"));
await sleep(900);
check("hidden pane keeps its pty size", (await readSize()) === before);
const tabTitle = () => win.$eval(".tab.active", (e) => e.textContent.trim());
check("the tab doesn't give a hidden pane's title away", (await tabTitle()) === "Hidden", await tabTitle());
await win.click(`[data-pane-id="${a}"] .pane-privacy-cover`);
await sleep(300);
await shot("7-revealed");
check("and gets it back when shown", (await tabTitle()) !== "Hidden", await tabTitle());
check("a click on the cover shows the pane", !(await win.$(`[data-pane-id="${a}"] .pane-privacy-cover`)));

// Both panes of one split folded: that split becomes one strip of its parent,
// and its panes stand on their side with it.
await win.click(btn(b, "Collapse pane"));
await win.click(btn(c, "Collapse pane"));
await sleep(500);
const bBox = await win.$eval(`[data-pane-id="${b}"]`, (e) => ({ w: e.getBoundingClientRect().width, side: e.classList.contains("pane-collapsed-h") }));
await shot("8-split-folded");
check("a fully folded split is one strip", bBox.w < 40 && bBox.side, JSON.stringify(bBox));

// Moving focus onto a folded pane opens it.
await win.click(`[data-pane-id="${a}"] .pane-content`, { force: true });
await win.keyboard.press("Alt+ArrowRight");
await sleep(400);
const arrivedAt = await active();
check("⌥+arrow onto a folded pane opens it", arrivedAt !== a && !(await isFolded(arrivedAt)), `active=${arrivedAt}`);
for (const id of [b, c]) if (await isFolded(id)) await win.click(`[data-pane-id="${id}"] .pane-titlebar`);
await sleep(300);

// The last open pane in a tab doesn't fold.
await win.click(btn(b, "Collapse pane"));
await win.click(btn(c, "Collapse pane"));
await sleep(300);
await win.click(`[data-pane-id="${a}"] .pane-content`, { force: true });
await win.keyboard.press("Control+Alt+m");
await sleep(400);
check("the last open pane won't fold", !(await isFolded(a)) && (await active()) === a);

await typeIn(a, "kill %1");

// A browser pane's page sits in a layer above the panes: hiding the pane must
// hide the page, not just paint a cover under it.
const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<title>Private</title><body style='background:#fde'><h1>private page</h1></body>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
await win.keyboard.press(process.platform === "darwin" ? "Meta+Shift+B" : "Control+Alt+B");
await win.waitForSelector(".pane-browser .browser-address", { timeout: 10000 });
await win.fill(".pane-browser .browser-address", `http://127.0.0.1:${server.address().port}/`);
await win.press(".pane-browser .browser-address", "Enter");
const visiblePages = () =>
  win.$$eval(".browser-view", (els) => els.filter((w) => w.style.visibility === "visible").length);
let shown = 0;
for (let i = 0; i < 100 && shown !== 1; i++) { await sleep(100); shown = await visiblePages(); }
check("browser page is on screen", shown === 1);
const browserId = await win.$eval(".pane-browser", (e) => e.getAttribute("data-pane-id"));
await win.click(btn(browserId, "Hide pane content"));
await sleep(600);
check("hiding a browser pane hides its page", (await visiblePages()) === 0);
await shot("6-browser-hidden");
await win.click(btn(browserId, "Show pane content"));
await sleep(600);
check("showing it brings the page back", (await visiblePages()) === 1);
server.close();

// --- Tab and pane menus --------------------------------------------------
// Right-click a pane's title bar or a tab chip for the moves that used to be
// drag-only. Identity across a move is checked the way the window suite does
// it: the pane's shell writes its PID to a file before and after, and a
// rebuilt terminal would report a new one.
const pidFile = path.join(os.tmpdir(), `specterm_paneview_pid_${process.pid}.txt`);
const shellPid = async (paneId) => {
  try { fs.unlinkSync(pidFile); } catch {}
  await typeIn(paneId, `printf "%s" "$$" > ${pidFile}`);
  for (let i = 0; i < 40; i++) {
    const v = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8").trim() : "";
    if (v) return v;
    await sleep(100);
  }
  return "";
};
// Panes of the tab on screen. Not `panes()`: a browser page lives in a layer
// outside the pane tree and carries its pane's id too.
const tabPanes = () => win.$$eval(".pane[data-pane-id]", (els) => els.map((e) => e.getAttribute("data-pane-id")));
const tabs = () => win.$$eval(".tab[data-tab-id]", (els) => els.map((e) => e.getAttribute("data-tab-id")));
const activeTab = () => win.$eval(".tab.active", (e) => e.getAttribute("data-tab-id"));
const menuOpen = async () => !!(await win.$(".context-menu"));
const rect = (paneId) => win.$eval(`[data-pane-id="${paneId}"]`, (e) => e.getBoundingClientRect().toJSON());
const menuItem = (action) => `.context-menu-item[data-action="${action}"]`;
const openPaneMenu = async (paneId) => {
  await win.click(`[data-pane-id="${paneId}"] .pane-title`, { button: "right" });
  await sleep(200);
};
const openTabMenu = async (tabId) => {
  await win.click(`.tab[data-tab-id="${tabId}"]`, { button: "right" });
  await sleep(200);
};

// A fresh tab, split side by side: p1 | p2.
// Back to the first tab first: the browser tab's page holds the keyboard, and
// shortcuts typed into it never reach the app.
const homeTab = (await tabs())[0];
await win.click(`.tab[data-tab-id="${homeTab}"]`);
await sleep(400);
await win.click(`[data-pane-id="${a}"] .pane-content`, { force: true });
await win.keyboard.press("Control+Shift+T");
await sleep(1500);
const srcTab = await activeTab();
const [p1] = await tabPanes();
await win.click(`[data-pane-id="${p1}"] .pane-content`, { force: true });
await win.keyboard.press("Control+Shift+Enter");
await sleep(1200);
const p2 = (await tabPanes()).find((id) => id !== p1);
const p2Pid = await shellPid(p2);

await openPaneMenu(p2);
check("right-click on a pane title bar opens its menu", await menuOpen());
check(
  "the pane menu shows the items it is meant to",
  (await win.$$eval(".context-menu-item", (els) => els.map((e) => e.getAttribute("data-action")))).join(",") ===
    "move-to-tab,move-to-new-tab,new-window,focus,collapse,hide,ask-claude-pane,close"
);
const zoomChord = await win.$eval(`${menuItem("focus")} .context-menu-shortcut`, (e) => e.textContent).catch(() => "");
check("a menu item prints the shortcut its action has", zoomChord === "Ctrl+Alt+Enter", zoomChord);
await shot("9-pane-menu");
await win.keyboard.press("Escape");
await sleep(200);
check("Escape closes the menu", !(await menuOpen()));
await openPaneMenu(p2);
await win.mouse.click(5, 300);
await sleep(200);
check("a click elsewhere closes the menu", !(await menuOpen()));

// Move to tab… from the keyboard: the first item, then the picker.
await openPaneMenu(p2);
await win.keyboard.press("ArrowDown");
await win.keyboard.press("Enter");
await sleep(300);
check("Move to tab… opens the tab picker", !!(await win.$(".picker")));
const options = await win.$$eval(".picker-item", (els) => els.map((e) => e.getAttribute("data-option")));
check(
  "the picker lists every other tab",
  options.length === (await tabs()).length - 1 && !options.includes(srcTab),
  options.join(",")
);
await win.keyboard.type("zzz-no-such-tab");
await sleep(150);
check("typing filters the picker", (await win.$$(".picker-item")).length === 0 && !!(await win.$(".picker-empty")));
await win.fill(".picker-input", "");
await sleep(150);
await shot("10-picker");
// The first option is the home tab (options follow the strip's order).
await win.keyboard.press("Enter");
await sleep(1200);
check("the pane lands in the picked tab, which comes to the front", (await activeTab()) === homeTab);
check("the moved pane is in the picked tab", (await tabPanes()).includes(p2));
check("the moved pane kept its shell", (await shellPid(p2)) === p2Pid, p2Pid);
await win.click(`.tab[data-tab-id="${srcTab}"]`);
await sleep(600);
check("the source tab keeps the rest", (await tabPanes()).join(",") === p1);

// A single-pane tab can't be split into tabs.
await openTabMenu(srcTab);
check("Split panes into tabs is off for a single-pane tab", await win.$eval(menuItem("split-into-tabs"), (e) => e.disabled));
await win.keyboard.press("Escape");
await sleep(200);

// Merge keeps the source's layout: p1 over p3, folded in beside the home tab.
await win.keyboard.press("Control+Shift+s");
await sleep(1200);
const p3 = (await tabPanes()).find((id) => id !== p1);
const p1Pid = await shellPid(p1);
const share = async () => {
  const [top, bottom] = [await rect(p1), await rect(p3)];
  return top.height / (top.height + bottom.height);
};
const shareBefore = await share();
await openTabMenu(srcTab);
await win.click(menuItem("merge-into"));
await sleep(300);
await win.click(`.picker-item[data-option="${homeTab}"]`);
await sleep(1500);
const tabsAfterMerge = await tabs();
check("merging removes the source tab", !tabsAfterMerge.includes(srcTab), tabsAfterMerge.join(","));
check("the target tab comes to the front", (await activeTab()) === homeTab);
const merged = await tabPanes();
check("the target tab holds both merged panes", merged.includes(p1) && merged.includes(p3), merged.join(","));
const r1 = await rect(p1);
const r3 = await rect(p3);
const ra = await rect(a);
check(
  "the merged panes keep their stacked layout",
  Math.abs(r1.left - r3.left) < 2 && Math.abs(r1.width - r3.width) < 2 && r3.top > r1.top &&
    Math.abs((await share()) - shareBefore) < 0.02,
  `share ${shareBefore.toFixed(3)} → ${(await share()).toFixed(3)}`
);
check("the merged block sits beside the target's panes", r1.left > ra.left + ra.width - 2, `p1.left=${r1.left} a.right=${ra.left + ra.width}`);
check("a merged pane kept its shell", (await shellPid(p1)) === p1Pid, p1Pid);
await shot("11-merged");

// Split panes into tabs: one tab per pane, in place, same terminals.
const homePanes = await tabPanes();
const tabsBeforeSplit = await tabs();
const focusedBefore = await active();
await openTabMenu(homeTab);
await win.click(menuItem("split-into-tabs"));
await sleep(1500);
const tabsAfterSplit = await tabs();
check(
  "Split panes into tabs makes one tab per pane",
  tabsAfterSplit.length === tabsBeforeSplit.length - 1 + homePanes.length,
  `${tabsBeforeSplit.length} → ${tabsAfterSplit.length} (panes=${homePanes.length})`
);
check(
  "the focused pane's tab is the active one, holding just that pane",
  (await tabPanes()).join(",") === focusedBefore,
  `${(await tabPanes()).join(",")} vs ${focusedBefore}`
);
let seen = [];
for (const t of tabsAfterSplit.slice(0, homePanes.length)) {
  await win.click(`.tab[data-tab-id="${t}"]`);
  await sleep(250);
  seen.push(...(await tabPanes()));
}
check("every pane got a tab of its own, in reading order, in place", seen.join(",") === homePanes.join(","), `${seen.join(",")} vs ${homePanes.join(",")}`);
const p2Tab = tabsAfterSplit[seen.indexOf(p2)];
await win.click(`.tab[data-tab-id="${p2Tab}"]`);
await sleep(400);
check("a pane split into its own tab kept its shell", (await shellPid(p2)) === p2Pid);

// Close other tabs, then bring them all back with the reopen shortcut.
const beforeClose = await tabs();
const keepIdx = 1;
const keep = beforeClose[keepIdx];
await openTabMenu(keep);
await win.click(menuItem("close-others"));
await sleep(1000);
check("Close other tabs leaves just the one", (await tabs()).join(",") === keep, (await tabs()).join(","));
for (let i = 0; i < beforeClose.length - 1; i++) {
  await win.keyboard.press("Control+Shift+R");
  await sleep(500);
}
await sleep(800);
const reopened = await tabs();
check(
  "reopen brings every closed tab back, the kept one in its slot",
  reopened.length === beforeClose.length && reopened[keepIdx] === keep,
  `${beforeClose.length} → ${reopened.length}, kept at ${reopened.indexOf(keep)}`
);

// Close tabs to the right of the first.
await openTabMenu(reopened[0]);
await win.click(menuItem("close-right"));
await sleep(1000);
check("Close tabs to the right keeps the tabs up to it", (await tabs()).join(",") === reopened[0], (await tabs()).join(","));

// --- Gestures: merge by chip, hold to open a tab, undo -------------------
// Real pointer drags (Playwright's mouse), since the hold-to-open path depends
// on the dragged pane unmounting mid-gesture with the button still down.
const center = async (sel) => {
  const b = await win.$eval(sel, (e) => e.getBoundingClientRect().toJSON());
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
};
const chip = (tabId) => `.tab[data-tab-id="${tabId}"]`;
const grabPane = async (paneId) => {
  const { x, y } = await center(`[data-pane-id="${paneId}"] .pane-title`);
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x + 20, y + 20, { steps: 4 });
};
const grabTab = async (tabId) => {
  const { x, y } = await center(chip(tabId));
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x + 8, y, { steps: 3 });
};
const toastText = () => win.$eval(".undo-toast-message", (e) => e.textContent).catch(() => "");
const clickUndo = async () => {
  await win.click(".undo-toast-action");
  await sleep(1200);
};
const newTab = async () => {
  await win.keyboard.press("Control+Shift+T");
  await sleep(1500);
  return activeTab();
};
const tabOf = async (paneId) => {
  for (const t of await tabs()) {
    await win.click(chip(t));
    await sleep(200);
    if ((await tabPanes()).includes(paneId)) return t;
  }
  return null;
};

// Two single-pane tabs, X and Y, next to the one left over from above.
const tabX = await newTab();
const [x1] = await tabPanes();
const tabY = await newTab();
const [y1] = await tabPanes();
const y1Pid = await shellPid(y1);
await win.click(chip(tabX));
await sleep(300);
const x1Pid = await shellPid(x1);

// A chip dropped on a chip's end still reorders.
let order = await tabs();
await grabTab(tabX);
{
  const { box } = await center(chip(tabY));
  await win.mouse.move(box.x + box.width - 3, box.y + box.height / 2, { steps: 6 });
  await sleep(150);
  const state = await win.$eval(chip(tabY), (e) => ({
    indicator: !!e.querySelector(".tab-drop-indicator.after"),
    merge: e.classList.contains("drop-tab"),
  }));
  check("a chip over another chip's end shows the reorder line, not the merge", state.indicator && !state.merge, JSON.stringify(state));
}
await win.mouse.up();
await sleep(600);
let strip = await tabs();
check(
  "releasing on a chip's end reorders",
  strip.indexOf(tabX) === strip.indexOf(tabY) + 1 && strip.length === order.length,
  `${order.join(",")} → ${strip.join(",")}`
);

// Released on the middle, it merges.
const orderBeforeMerge = await tabs();
await grabTab(tabX);
{
  const { x, y } = await center(chip(tabY));
  await win.mouse.move(x, y, { steps: 6 });
  await sleep(150);
  const state = await win.$eval(chip(tabY), (e) => ({
    indicator: !!e.querySelector(".tab-drop-indicator"),
    merge: e.classList.contains("drop-tab"),
  }));
  check("a chip over another chip's middle lights it up for a merge", state.merge && !state.indicator, JSON.stringify(state));
  await shot("12-chip-merge-hover");
}
await win.mouse.up();
await sleep(1200);
strip = await tabs();
check("releasing on a chip's middle merges the tabs", !strip.includes(tabX) && (await activeTab()) === tabY, strip.join(","));
check("the merged tab holds both panes", (await tabPanes()).sort().join(",") === [x1, y1].sort().join(","));
check("a chip merge keeps both shells", (await shellPid(x1)) === x1Pid && (await shellPid(y1)) === y1Pid);
check("a merge offers an undo", (await toastText()) === "Tabs merged", await toastText());
await shot("13-undo-toast");
await clickUndo();
strip = await tabs();
check("undo brings the merged tab back in its slot", strip.join(",") === orderBeforeMerge.join(","), `${orderBeforeMerge.join(",")} → ${strip.join(",")}`);
await win.click(chip(tabX));
await sleep(300);
check("undo puts the pane back in its own tab", (await tabPanes()).join(",") === x1);
check("undo after a merge keeps the shell", (await shellPid(x1)) === x1Pid);
await win.click(chip(tabY));
await sleep(300);
check("the target tab is as it was before the merge", (await tabPanes()).join(",") === y1);

// X gets a second pane: x1 | x2.
await win.click(chip(tabX));
await sleep(300);
await win.click(`[data-pane-id="${x1}"] .pane-content`, { force: true });
await win.keyboard.press("Control+Shift+Enter");
await sleep(1200);
const x2 = (await tabPanes()).find((id) => id !== x1);
const x2Pid = await shellPid(x2);

// Quick release on a chip: beside the target's active pane, on the right. The
// hint under the chip says so while it is hovered.
await grabPane(x2);
{
  const { x, y } = await center(chip(tabY));
  await win.mouse.move(x, y, { steps: 5 });
  await sleep(120);
  const hint = await win.$eval(".tab-drop-hint", (e) => e.textContent).catch(() => "");
  check("hovering a chip with a pane says where it goes", hint.startsWith("Goes right of "), hint);
  await shot("14-pane-hint");
}
await win.mouse.up();
await sleep(1200);
check("a quick release lands the pane in that tab", (await activeTab()) === tabY && (await tabPanes()).includes(x2));
{
  const [rx, ry] = [await rect(x2), await rect(y1)];
  check("…to the right of the active pane", rx.left >= ry.left + ry.width - 2, `x2.left=${rx.left} y1.right=${ry.left + ry.width}`);
}
check("a quick release keeps the shell", (await shellPid(x2)) === x2Pid);
check("a move offers an undo naming the tab", (await toastText()).startsWith("Pane moved to "), await toastText());
await clickUndo();
check("undo after a move takes the pane back", (await tabPanes()).join(",") !== "" && (await tabOf(x2)) === tabX);
await win.click(chip(tabX));
await sleep(300);
{
  const [r1, r2] = [await rect(x1), await rect(x2)];
  check("…into the layout it left", r2.left >= r1.left + r1.width - 2 && Math.abs(r1.top - r2.top) < 2, `x1=${JSON.stringify(r1)} x2=${JSON.stringify(r2)}`);
}
check("undo after a move keeps the shell", (await shellPid(x2)) === x2Pid);

// Held on the chip, the tab opens mid-drag and the drop picks the edge.
await grabPane(x2);
{
  const { x, y } = await center(chip(tabY));
  await win.mouse.move(x, y, { steps: 5 });
  await sleep(900);
  check("holding a pane on a chip opens that tab", (await activeTab()) === tabY);
  check("the hint is gone once the tab is open", !(await win.$(".tab-drop-hint")));
  const ry = await rect(y1);
  // Inner top of y1: past the workspace's outer strip, in the top zone.
  await win.mouse.move(ry.left + ry.width / 2, ry.top + ry.height * 0.18, { steps: 8 });
  await sleep(150);
  await shot("15-hold-then-edge");
}
await win.mouse.up();
await sleep(1200);
check("the pane dropped after a hold lands in the opened tab", (await activeTab()) === tabY && (await tabPanes()).includes(x2));
{
  const [rx, ry] = [await rect(x2), await rect(y1)];
  check("…at the edge it was dropped on", rx.top < ry.top && Math.abs(rx.left - ry.left) < 2, `x2=${JSON.stringify(rx)} y1=${JSON.stringify(ry)}`);
}
check("a drop after a hold keeps the shell", (await shellPid(x2)) === x2Pid);
await win.click(chip(tabX));
await sleep(300);
check("the tab it came from keeps the rest", (await tabPanes()).join(",") === x1);

// Escape after a hold goes back to the tab the drag started in, moving nothing.
await grabPane(x1);
{
  const { x, y } = await center(chip(tabY));
  await win.mouse.move(x, y, { steps: 5 });
  await sleep(900);
  check("(hold opened the other tab)", (await activeTab()) === tabY);
  await win.keyboard.press("Escape");
  await sleep(300);
}
await win.mouse.up();
await sleep(600);
check("Escape after a hold returns to the original tab", (await activeTab()) === tabX);
check("…and moves nothing", (await tabPanes()).join(",") === x1 && (await tabs()).includes(tabX));

// Undo once a pane it would move back has been closed: refused, nothing lost.
await win.click(chip(tabY));
await sleep(300);
const yPanesBefore = (await tabPanes()).slice().sort().join(",");
await win.click(chip(tabX));
await sleep(300);
await openPaneMenu(x1);
await win.click(menuItem("move-to-tab"));
await sleep(300);
await win.click(`.picker-item[data-option="${tabY}"]`);
await sleep(1200);
check("(menu move offers an undo)", (await toastText()).startsWith("Pane moved to "), await toastText());
await win.click(btn(x1, "Close pane"));
await sleep(800);
check("undo is disabled once a pane it needs is gone", await win.$eval(".undo-toast-action", (e) => e.disabled).catch(() => false));
const tabsBeforeUndo = (await tabs()).join(",");
await win.click(".undo-toast-action", { force: true }).catch(() => {});
await sleep(800);
check("undo after the pane closed changes nothing", (await tabs()).join(",") === tabsBeforeUndo && (await tabPanes()).slice().sort().join(",") === yPanesBefore, `${(await tabPanes()).join(",")} vs ${yPanesBefore}`);
check("the app still responds after a refused undo", (await shellPid(y1)) === y1Pid);

try { fs.unlinkSync(pidFile); } catch {}

await app.close();
try { fs.unlinkSync(sizeFile); } catch {}
const failed = results.filter((r) => !r).length;
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
