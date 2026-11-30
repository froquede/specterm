// Click-to-copy for paths and links (src/lib/terminal-links.ts).
//
// The matching is tested on its own in test/path-links.mjs; what needs a real
// app is everything around it — that a hovered span maps back to the right
// cells, that a wrapped path copies whole — whether the terminal wrapped it or
// the program broke the row itself — and above all that a pane whose
// program owns the mouse and redraws in place still answers a click. That last
// pair is why this doesn't ride on xterm's linkifier, so it is the pair worth
// having a suite for.
//
// The clipboard is read from the main process, which is the same clipboard the
// app writes to — no renderer-side stubbing anywhere in here.
//
// Run: node test/e2e-links.mjs   (after `vite build`)
import { _electron as electron } from "playwright";
import { launchOptions } from "./launch.mjs";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "specterm-links-"));
const app = await electron.launch(launchOptions(root, userDataDir));
const win = await app.firstWindow();
await win.waitForSelector(".xterm-screen", { timeout: 30000 });
await new Promise((r) => setTimeout(r, 2500));

const metrics = async () =>
  win.evaluate(() => {
    const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
    const cell = document.querySelector(".xterm-helper-textarea").getBoundingClientRect();
    return { x: screen.x, y: screen.y, cw: cell.width, ch: cell.height };
  });

async function hoverCell(col, row) {
  const m = await metrics();
  await win.mouse.move(m.x + m.cw * (col + 0.5), m.y + m.ch * (row + 0.5));
  await new Promise((r) => setTimeout(r, 400));
}

const hoverTip = () =>
  win.evaluate(() => document.querySelector(".link-hover-tip")?.textContent ?? null);

async function clickCell(col, row) {
  const m = await metrics();
  await win.mouse.move(m.x + m.cw * (col + 0.5), m.y + m.ch * (row + 0.5));
  await new Promise((r) => setTimeout(r, 400));
  await win.mouse.down();
  await win.mouse.up();
  await new Promise((r) => setTimeout(r, 900));
}

async function modifierClickCell(col, row, keys = ["Control"]) {
  const m = await metrics();
  await win.mouse.move(m.x + m.cw * (col + 0.5), m.y + m.ch * (row + 0.5));
  await new Promise((r) => setTimeout(r, 400));
  for (const k of keys) await win.keyboard.down(k);
  await win.mouse.down();
  await win.mouse.up();
  for (const k of [...keys].reverse()) await win.keyboard.up(k);
  await new Promise((r) => setTimeout(r, 600));
}

const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
const started = Date.now();
const elapsed = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6);
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`[links ${elapsed()}s] ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

async function echoLine(text) {
  await win.keyboard.type(`clear; echo ${text}`);
  await win.keyboard.press("Enter");
  await new Promise((r) => setTimeout(r, 1200));
}

await app.evaluate(({ clipboard }) => clipboard.writeText("nothing-yet"));
await win.click(".xterm-screen");

await echoLine("/tmp/spec-link/aaa.txt");
await clickCell(5, 0);
check("path click copies", (await clip()) === "/tmp/spec-link/aaa.txt", await clip());
check("flash shown", (await win.locator(".copy-flash").count()) === 1);

await echoLine("https://example.com/a/b");
await clickCell(5, 0);
check("url click copies", (await clip()) === "https://example.com/a/b", await clip());

await echoLine("available 24/7 today");
await clickCell(11, 0);
check("non-path click copies nothing", (await clip()) === "https://example.com/a/b", await clip());

// Printed with its quotes, the way a shell error quotes a path with a space.
await echoLine(`'"/tmp/spec link/notes.md"'`);
await clickCell(6, 0);
check("quoted path with a space", (await clip()) === "/tmp/spec link/notes.md", await clip());

// A path longer than the pane is wide: it soft-wraps, and clicking either row
// has to copy the whole thing.
const long = "/tmp/" + "dir/".repeat(40) + "end.txt";
await echoLine(long);
await clickCell(10, 0);
check("wrapped path copies whole", (await clip()) === long, (await clip()).slice(0, 40));
await clickCell(3, 1);
check("wrapped path second row", (await clip()) === long, (await clip()).slice(0, 40));

// The same path broken the way Claude Code draws it: the program cuts the row
// at the last column itself and carries on two cells in, so xterm flags
// nothing as wrapped. Either row still has to copy all of it.
await app.evaluate(({ clipboard }) => clipboard.writeText("before-break"));
await win.keyboard.type(
  `clear; c=$(tput cols); p=${long}; printf '* %s\\n  %s\\n' "\${p:0:$((c-2))}" "\${p:$((c-2))}"`
);
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1200));
await clickCell(10, 0);
check("path the program broke copies whole", (await clip()) === long, (await clip()).slice(0, 40));
await clickCell(3, 1);
check("path the program broke, second row", (await clip()) === long, (await clip()).slice(0, 40));

// The case xterm's own linkifier gets wrong, and the reason this doesn't use
// it: the pointer rests on a row with nothing clickable, the program redraws
// that row, and the path drawn there has to become clickable without the
// pointer moving off the row.
await win.keyboard.type("clear; echo available 24/7 today");
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1200));
{
  const m = await metrics();
  await win.mouse.move(m.x + m.cw * 11.5, m.y + m.ch * 0.5);
}
await new Promise((r) => setTimeout(r, 500));
await app.evaluate(({ clipboard }) => clipboard.writeText("before-redraw"));
await win.keyboard.type("clear; echo /tmp/redrawn/here.txt");
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1500));
await win.mouse.down();
await win.mouse.up();
await new Promise((r) => setTimeout(r, 900));
check("row redrawn under a still pointer", (await clip()) === "/tmp/redrawn/here.txt", await clip());


// Ctrl+click opens instead of copying. A path that no longer exists is the one
// case that can be driven here: opening a real file would hand the machine to
// whatever application claims that type, in the middle of a test run.
await echoLine("/tmp/specterm-no-such-dir/nope.txt");
await app.evaluate(({ clipboard }) => clipboard.writeText("untouched"));
await modifierClickCell(6, 0);
check("modifier click doesn't copy", (await clip()) === "untouched", await clip());
const flashText = await win
  .locator(".copy-flash")
  .first()
  .textContent({ timeout: 2000 })
  .catch(() => "");
check(
  "missing file is reported",
  (flashText ?? "").includes("/tmp/specterm-no-such-dir/nope.txt"),
  flashText ?? "(no flash)"
);

// A file Specterm can display opens where you are looking: a pane split off
// this one, in this window — not a tab, not a second copy of the app, and not
// somebody else's editor.
const mdPath = path.join(os.tmpdir(), `specterm-link-${process.pid}.md`);
fs.writeFileSync(mdPath, "# LINKED_MARKDOWN_OK\n\nbody\n");
const panesBefore = await win.evaluate(() => document.querySelectorAll(".pane").length);
const tabsBefore = await win.evaluate(() => document.querySelectorAll(".tab").length);
await echoLine(mdPath);
await modifierClickCell(6, 0);
await win.waitForSelector(".markdown-content", { timeout: 8000 }).catch(() => {});
const opened = await win.evaluate(() => ({
  panes: document.querySelectorAll(".pane").length,
  tabs: document.querySelectorAll(".tab").length,
  windows: 1,
  text: document.querySelector(".markdown-content")?.textContent ?? "",
}));
check("markdown opens in a new pane", opened.panes === panesBefore + 1, `panes ${panesBefore} → ${opened.panes}`);
check("it is that file", opened.text.includes("LINKED_MARKDOWN_OK"), opened.text.slice(0, 40));
check("no new tab was made", opened.tabs === tabsBefore, `tabs ${tabsBefore} → ${opened.tabs}`);
check("no second window", (await app.windows()).length === 1, `windows=${(await app.windows()).length}`);
fs.rmSync(mdPath, { force: true });

// Ctrl+Shift+click shows where a path is instead of opening it. The reveal is
// stubbed in the main process: a real one would open a file manager window in
// the middle of the run.
await app.evaluate(({ shell }) => {
  globalThis.__revealed = [];
  shell.showItemInFolder = (p) => globalThis.__revealed.push(p);
});
const revealPath = path.join(os.tmpdir(), `specterm-reveal-${process.pid}.md`);
fs.writeFileSync(revealPath, "# reveal\n");
const panesBeforeReveal = await win.evaluate(() => document.querySelectorAll(".pane").length);
await echoLine(revealPath);
await app.evaluate(({ clipboard }) => clipboard.writeText("untouched"));
await modifierClickCell(6, 0, ["Control", "Shift"]);
const revealed = await app.evaluate(() => globalThis.__revealed);
check("ctrl+shift click reveals the file", revealed.includes(revealPath), JSON.stringify(revealed));
check(
  "ctrl+shift click opens no pane",
  (await win.evaluate(() => document.querySelectorAll(".pane").length)) === panesBeforeReveal
);
check("ctrl+shift click doesn't copy", (await clip()) === "untouched", await clip());
fs.rmSync(revealPath, { force: true });

// OSC 8 hyperlinks, which is how Claude Code prints its links. xterm's default
// handler for them asked a "potentially dangerous" confirm after the click had
// already been handled; no dialog may appear, and a link whose row shows only a
// label still copies its URL.
let dialogs = 0;
win.on("dialog", (d) => {
  dialogs++;
  void d.dismiss();
});
await app.evaluate(({ clipboard }) => clipboard.writeText("before-osc8"));
await win.keyboard.type(
  `clear; printf '\\033]8;;https://example.com/osc-label\\033\\\\see the docs\\033]8;;\\033\\\\\\n'`
);
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1200));
// Without the confirm, hovering is where a label link says where it goes.
await win.mouse.move(0, 0);
await hoverCell(2, 0);
check("osc8 label hover names its url", (await hoverTip()) === "https://example.com/osc-label", await hoverTip());
await clickCell(2, 0);
check("osc8 label click copies its url", (await clip()) === "https://example.com/osc-label", await clip());

await win.keyboard.type(
  `clear; printf '\\033]8;;https://example.com/osc-same\\033\\\\https://example.com/osc-same\\033]8;;\\033\\\\\\n'`
);
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1200));
await win.mouse.move(0, 0);
await hoverCell(5, 0);
check("osc8 link showing its own url raises no tip", (await hoverTip()) === null, await hoverTip());
await clickCell(5, 0);
check("osc8 url click copies", (await clip()) === "https://example.com/osc-same", await clip());

// A stray `%` in a file:// link is not an escape: the path copies as printed
// instead of the click dying in decodeURIComponent.
await win.keyboard.type(
  `clear; printf '\\033]8;;file:///tmp/100%%\\033\\\\progress\\033]8;;\\033\\\\\\n'`
);
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1200));
await clickCell(2, 0);
check("osc8 file link with a stray % copies its path", (await clip()) === "/tmp/100%", await clip());
check("no confirm dialog for osc8 links", dialogs === 0, `dialogs=${dialogs}`);

// The shapes a TUI draws: a frame rule hard against the path, an agent's file
// mention, and a pane whose program has grabbed the mouse.
await win.keyboard.type(
  `clear; printf '\\342\\224\\202 Read @src/lib/foo.ts:12 \\342\\224\\202\\n'; printf '\\033[?1003h\\033[?1006h'`
);
await win.keyboard.press("Enter");
await new Promise((r) => setTimeout(r, 1500));
await clickCell(10, 0);
check("path in a framed row, mouse grabbed", (await clip()) === "src/lib/foo.ts:12", await clip());


await app.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed in ${elapsed()}s`);
process.exit(results.every(Boolean) ? 0 : 1);
