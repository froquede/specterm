# E2E test suite

Five Playwright-driven end-to-end suites. Each builds the app, launches the
**real** Electron binary, and drives the actual UI (clicks, keyboard, settings),
asserting on observable behavior.

- **`e2e.mjs`** — one long-lived launch. Covers the file sidebar, pane splits and
  drag-and-drop, the clipboard, the settings sidebar (including rebinding a
  shortcut and then pressing the new chord to prove it took), the tab-bar
  layout, and the viewers — text, markdown, and the image pane's zoom and pan.
  It ends with two short extra launches, because both things they check
  happen exactly once per process: restoring a session on boot, and **a file
  named on the command line** (an image and a markdown file, one absolute and
  one relative), which is the whole of what the app does with `argv`.
- **`e2e-windows.mjs`** — multi-window behaviour: tearing a tab out into a window
  of its own, dropping it onto another, a window closing with its last pane, and
  settings/theme changes propagating to every open window.
- **`e2e-session.mjs`** — session continuity, which needs the app closed and
  reopened repeatedly and so can't live in the suite above (it is already close to
  its time budget). Covers the two independent mechanisms: **detaching** (closing a
  window parks its shells instead of killing them; reattaching adopts the same
  PTYs) and the **on-disk snapshot** (layout, directories, names and each pane's
  serialized screen, replayed into fresh shells after a real quit), that every window
  comes back at the bounds it had, that a wedged renderer can't orphan shells, that
  Alt+F4 quits rather than detaching, and the custom title bar — which lives here
  rather than in the main suite because turning it off only takes effect on the
  *next* window.

- **`e2e-diagrams.mjs`** — mermaid blocks found in terminal output: the chip, the
  overlay, and where the diagram's text came from. Separate because it runs the
  app under a **sandboxed `HOME`** — half of what it covers is the detector
  recovering the exact source from a Claude Code transcript, and a synthetic
  transcript has no business being written into the developer's real
  `~/.claude`. The transcript it plants deliberately names a node the screen
  does not, so the check can only pass if that path actually ran; with identical
  text in both it would go green over dead code.

- **`e2e-ask-claude.mjs`** — Ask Claude from the terminal and pane menus, Fork
  Claude session, and the private context file. Runs under a sandboxed `HOME`
  with a stand-in `claude` on `PATH` that logs its directory and arguments, so
  no real Claude Code runs. `ask-context.mjs` unit-tests the context file
  writer (`electron/ask-context.cjs`) directly.

- **`e2e-antigravity.mjs`** — an Antigravity CLI conversation surviving its tab:
  recorded while `agy` runs, offered when the tab is reopened, not offered once
  it has been deleted. Sandboxed `HOME`, with a stand-in `agy` on `PATH`. How the
  conversation is identified is unit-tested in `antigravity-session.mjs`.

- **`e2e-links.mjs`** — click-to-copy for paths and URLs in output, and the
  modifier-click that opens them. The matching is a pure function tested in
  `path-links.mjs`, and stitching a wrapped line back together is tested in
  `link-target.mjs`; this covers what only a real app can show: that a hovered
  span maps back to the right cells, that a wrapped path copies whole (wrapped by
  the terminal or broken onto two rows by the program itself), that
  a row redrawn under a motionless pointer becomes clickable, that a click still
  copies in a pane whose program has grabbed the mouse, and that `Ctrl+click` on
  a markdown file opens it as a pane of this window rather than a tab or a second
  copy of the app. The clipboard is read from the main process — the same one the
  app writes to, with nothing stubbed.

  Opening is driven with two files only: one that exists and that Specterm shows
  itself, and one that doesn't. Anything the OS would hand to another
  application is deliberately not clicked — a green suite must not be able to
  launch a PDF reader on the machine running it. The mouse-tracking case is last
  on purpose: it leaves a program owning the mouse, and every keystroke typed
  after it arrives mixed with mouse reports.

  `Ctrl+Shift+click` (reveal in folder) is checked with `shell.showItemInFolder`
  stubbed in the main process, so no file manager opens mid-run. OSC 8
  hyperlinks, the way Claude Code prints links, are checked to copy their URL
  even when the row shows only a label, without xterm's confirm dialog.

- **`e2e-vault.mjs`** — vaults, on a fixture shaped like a folder Obsidian has
  opened: the offer to open it, the index skipping hidden folders and
  `node_modules`, search, open by name from the keyboard, the outline scrolling
  the preview, backlinks (including `#fragment` links) and removal. Runs under a
  **sandboxed `HOME`** so the file tree opens on the fixture rather than the
  developer's home.

`run-all.mjs` also runs the suites that need no app at all — `paste.mjs`,
`path-links.mjs`, `link-target.mjs`, `markdown.mjs` and `vault-index.mjs`, pure functions imported straight from
`src/lib` with node stripping the types. They cost milliseconds and they are
where the guessing in those files is pinned down, case by case.

Two traps `e2e-session.mjs` documents in its header and exists to stay out of,
because both produce a green run that proves nothing:

- A *backgrounded* probe (`( … ) &`) outlives the shell that started it, so it
  keeps running even when detaching is completely broken. Probes run in the
  foreground.
- A renderer-side `window.close()` goes through CDP and *destroys* the window,
  skipping the `close` event the whole detach path hangs off. Closes are driven
  through `BrowserWindow.close()`, the X button's path.

- **`perf-boot.mjs`** — the startup budget, for the *instant to open* pillar. Boots
  cold (nothing stored) against boots restoring a real 8-tab session with ~2MB of
  saved screens, and fails if the delta exceeds `PERF_MAX_DELTA_MS` (default
  400ms). Measured at **+34ms** on the dev machine, and that number is load-bearing:
  it is only that small because of two deliberate choices the harness exists to
  protect. The window's saved layout is collected *synchronously* by the preload, so
  the first tab is built with nothing awaited in front of the first shell. The
  screens are read *lazily* — nothing touches the file until a pane has mounted and
  asks for its own, which is after its canvas exists.

  Both were regressions this harness caught. Fetching the layout over an async IPC
  cost ~25ms (a dynamic `import()` of the backend module, in front of the first tab —
  the exact thing `windowBoot()` in `src/backends/index.ts` documents as the one
  startup property worth protecting). Reading the screens during hydration cost
  ~100ms more, two megabytes crossing IPC on the thread trying to paint.

  It logs what each boot actually saw (`layout=…B tabs=…`) on every run, because
  its first two versions silently measured a cold boot twice — seeding the layout
  and killing the app loses Chromium's LocalStorage flush, and closing the app
  gracefully runs the exit save, which overwrites the seeded layout. The session is
  now built by the app through the UI, and only the screens file is inflated.

## Run

```bash
npm run test:e2e:all        # vite build + every suite, in parallel
npm run test:e2e            # vite build + node test/e2e.mjs
npm run test:e2e:session    # vite build + node test/e2e-session.mjs
npm run test:e2e:windows    # vite build + node test/e2e-windows.mjs
npm run test:e2e:links      # vite build + node test/e2e-links.mjs
npm run test:e2e:vault      # vite build + node test/e2e-vault.mjs
npm run test:vault          # node test/vault-index.mjs  (milliseconds)
npm run test:perf           # vite build + node test/perf-boot.mjs
npm run test:open-paths     # node test/open-paths.mjs  (milliseconds)
```

`open-paths.mjs` is not an Electron suite: it is the argv classifier
(`electron/open-paths.cjs`) on its own, which is where the *cases* live — a
relative path, a path that doesn't exist, a directory, a flag, a glob's worth of
arguments. Each of those would otherwise cost a whole app launch to assert, and
the one thing they have in common is that the app must still start.

## They don't take your keyboard

Every harness launches through `test/launch.mjs`, which sets
`SPECTERM_BACKGROUND_WINDOWS=1`. The app then shows its windows *inactive* (see
`raise()` in `electron/main.cjs`) — they appear, they render, they are driveable
and screenshottable, they just never pull focus off whatever you were doing.
Between them the suites open and close a few dozen windows over a few minutes,
and without this, running the tests is something you can only do when you have
nothing else to do.

It comes with three Chromium switches, and they are not optional. A window that
never gets focus is a window Chromium considers occluded, and it throttles
occluded renderers to about a frame a second — which turns a 150ms CSS
transition into two seconds and a green suite into a red one that says nothing
about the app. `--disable-renderer-backgrounding`,
`--disable-backgrounding-occluded-windows` and
`--disable-features=CalculateNativeWinOcclusion` switch that off.

`SPECTERM_TEST_FOREGROUND=1` gives the old behaviour back, which is what you
want when you'd rather watch a run happen than read about it afterwards.

## Runtime

The suites wait on the app, not on the clock. That is the whole story of why
they finish when they do, and it is worth stating because the obvious way to
write these — sleep two seconds after opening a tab, sleep two seconds after a
split — is what they used to do. A fixed sleep is the slowest machine the suite
might ever run on, and every machine pays it on every run; `e2e.mjs` alone spent
about three and a half minutes of a four-minute run waiting for things that had
already finished.

So each suite has an `until(what, predicate)` helper, and the waits say what
they are waiting for: the pane count to go up and every terminal to have
painted, the window to be gone, the shell's tick file to have two lines in it.
The old duration survives as the deadline, so a genuinely slow machine behaves
exactly as it did; and a wait that never comes true now fails *there*, naming
the condition, instead of sailing on to fail somewhere else as a mystery.

A few waits are still fixed, and they are the ones that are measuring time
rather than passing it: that a seconds-granularity clock format ticks, that a
minute-granularity one doesn't, that a debounced toast withholds itself and then
appears, that a shell kept running while nothing was watching it. Those aren't
slack.

`test/run-all.mjs` (`npm run test:e2e:all`) runs the suites at once. They
are independent — each launches its own Electron on its own throwaway
`--user-data-dir`, which is what Electron's single-instance lock keys on — so
the cost is the longest suite rather than the sum of them. Each suite's
output is buffered and printed in one block when it finishes, since three of
them narrating into the same terminal is unreadable.

Exit code `0` = all checks passed, `1` = a check failed, `2` = hard timeout,
`3` = harness error. A summary line reports `N passed, N failed, N skipped` and
the platform. Screenshots (`shot-drives.png`, `shot-final.png`,
`shot-restored.png`) are written alongside for eyeballing.

## Cross-platform

The suite runs on **Windows, macOS, and Linux** — it branches on
`process.platform`:

| Concern            | Windows                          | macOS / Linux                    |
| ------------------ | -------------------------------- | -------------------------------- |
| Above the root     | `This PC` drive list (C:, D:, …) | walk up to `/`, can't go higher  |
| Shell              | PowerShell (`Set-Location`)      | `$SHELL` (`cd`)                   |
| Startup-path probe | `C:\Windows`                     | `/usr`                           |
| Home breadcrumb    | `This PC` + `~`                  | `~`                              |

Shared checks (home start, breadcrumb, `..`, enter-subdir, cd control, keyboard
up-nav, startup-path persistence + spawn) run identically on all three.

## How terminal cwd is verified

xterm renders to a WebGL canvas, so there's no scrapeable DOM text. Instead the
suite has the shell write its own working directory to a temp file
(`pwd` / `(Get-Location).Path`) and reads it back from Node — renderer- and
shell-agnostic ground truth. New tabs spawn their pty lazily, so the
startup-path check reloads the window and reads the boot terminal (a single,
deterministic terminal) rather than racing a freshly-created tab.

## How mouse capture is verified

A program that turns on mouse tracking (Claude Code, vim, htop) takes the drag
away from the terminal, and xterm switches its own selection off — which is why
a plain drag over such a pane used to select nothing. The suite proves both
halves of the fix against the program's own stdin rather than guessing from the
UI: it runs a recorder in the pane that enables mouse tracking and writes back
whatever the terminal sends it (`stty raw; cat > file`). A click must arrive as
exactly one SGR press/release pair; a drag must arrive as nothing at all, and
must instead put the text on the OS clipboard. A double-click must select the
word under it — it is the same held-back press, and forwarding it as a plain
click is what used to make double-clicking select nothing.

One case turns motion reporting on (`?1003`) as well, because that is what makes
a *finished* selection fragile: xterm reports every pointer move to the program,
treats a report as user input, and clears the selection on user input — so
simply moving the mouse afterwards threw the selection away. The check selects,
moves the pointer, and requires the text to still be there.

That makes the check self-contained. One extra case runs the same drag against a
real `claude` session — the program the bug was reported against — and is
**skipped when the `claude` CLI isn't on `PATH`**, so the suite still passes on a
machine or CI box without it.
