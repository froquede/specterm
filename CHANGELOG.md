# Changelog

## 0.42.0 — 2026-12-03

### Added
- **Choose which tab bar buttons show.** Settings → Layout → Tab bar buttons
  lists the sidebar, fullscreen and notification buttons and every plugin's
  button, each with its icon and a checkbox. A hidden button keeps its
  shortcut, a plugin whose button is hidden still shows its toasts (they hang
  off the bell), and a plugin installed later shows its button until you hide
  it. Settings always stays in the bar.

### Changed
- **The notification bell moved to the far end of the tab bar,** past the
  clock and before the window controls, away from the icon cluster.

## 0.41.0 — 2026-12-03

### Added
- **A notification centre.** A bell on the tab bar keeps what asked for your
  attention in this window, newest first: plugin toasts (the ones skipped
  because the view was open too), panes that started waiting, the app's own
  heads-ups and an available update. Its count is what came in since you last
  opened it. A row does what its toast would have done (opens the plugin's
  view, goes to the waiting pane), and rows can be dismissed one by one or
  cleared.

### Changed
- **Toasts look like the rest of the app.** The plugin toast, "Pane moved ·
  Undo" and the updater's toast drop the accent outline for the panes' quiet
  border, radius and a soft shadow; the plugin toast leads with the plugin's
  own icon.

## 0.40.1 — 2026-11-30

### Fixed
- **A label link shows where it goes before you click it.** Hovering an OSC 8
  link whose row shows a label ("the docs") rather than the URL shows the URL,
  now that xterm's confirm no longer stands between the click and the browser.
- **A `file://` link with a stray `%` works.** `file:///tmp/100%` copies and
  opens as the path it names instead of the click doing nothing.

## 0.40.0 — 2026-11-30

### Added
- **Ctrl/⌘+Shift+click shows where a path is.** A file or directory printed in
  the terminal is shown selected in its folder, never opened, which is also the
  safe way to reach a file the OS would run. A URL still opens in the browser.

### Fixed
- **Claude Code's links open without a "potentially dangerous" prompt.** Links a
  program prints as OSC 8 hyperlinks used to open and then raise xterm's
  confirm. They now follow the same rules as any link in the output: click
  copies, Ctrl/⌘+click opens, Ctrl/⌘+Shift+click reveals. A link whose row shows
  only a label copies and opens its URL, and a `file://` link acts as the path it
  names.

## 0.39.0 — 2026-11-30

### Added
- **Right-click menus on tabs and panes.** Everything you could only do by
  dragging now has a menu, with each item's shortcut beside it.
  - A tab's chip: Rename, Merge into tab…, Split panes into tabs, Move to new
    window, Close other tabs, Close tabs to the right, Close. Tabs closed in bulk
    come back one by one with Reopen closed tab, each in its old place.
  - A pane's title bar: Move to tab…, Move to new tab, Move to new window, Focus,
    Collapse, Hide, Ask Claude about this pane, Close.
  - "Move to tab…" and "Merge into tab…" open a short list of your tabs; type to
    filter, Enter to pick. Both are also in Settings → Keybindings, with no key
    set by default.
- **Merge a tab into another, layout and all.** Drop a tab's chip on the middle
  of another chip (its ends still reorder), or use the menu. The merged tab's
  panes arrive side by side with the ones already there, arranged as they were,
  and every program keeps running. Split panes into tabs does the reverse.
- **Hold a dragged pane over a tab to open it.** After half a second the tab
  comes forward and you drop the pane exactly where you want it in there. A
  quick drop on the chip still puts it to the right of that tab's active pane,
  as the hint over the chip says. Escape cancels the drag and takes you back.
- **Undo moves.** Moving a pane to another tab, merging tabs and splitting a tab
  show an Undo for a few seconds, which puts the layout back with the same
  programs in it.
- **Ask Claude from any terminal.** Right-click a terminal for Copy, Paste,
  Find and two new items: Ask Claude about selection and Ask Claude about this
  pane. Either opens Claude Code in a pane beside, in the same directory, with
  the text handed over in a private file (readable only by you, removed after
  a day). Settings → Sessions chooses whether it opens beside or in a new tab.
  When the program in the terminal uses the mouse (tmux, vim, htop), the right
  click stays the program's; hold Shift for the menu.
- **Fork a Claude session.** A pane running Claude Code has Fork Claude session
  in its menu, once Specterm has recognized the session (Settings → Sessions →
  Resumable sessions not off): the same conversation in a pane beside, continuing on its own
  (`claude --resume <id> --fork-session`).
- **Plugin API 1.5.** `api.askClaude` opens Claude with a prompt and any amount
  of text as context, and `api.openTerminal` takes `placement` (tab or split).

### Changed
- Settings → Keybindings says "Not set" for an action that comes without a key,
  and "Off" only for one you switched off.
- A right press on a pane's title bar opens its menu instead of starting a drag.

## 0.38.1 — 2026-11-19

### Fixed
- **Scrolling Claude Code no longer garbles its text.** Lines with emoji such
  as ✅ or 🔧 came back with doubled and missing characters after a scroll
  ("✅135" for "✅ 35"). The terminal counted each emoji as one column while
  Claude Code counts it as two, so every repaint landed a column off. The
  terminal now measures characters with Unicode 11 widths, the same count the
  programs running in it use.

## 0.38.0 — 2026-11-12

### Added
- **Double-click a pane's title bar to focus it.** The pane fills the tab, and
  a second double-click puts the layout back with every pane at the size it
  had. It is the same focus mode as the button on the bar and
  `Ctrl+Shift+Enter`.

## 0.37.1 — 2026-11-08

### Fixed
- **Windows no longer reopens a pile of old windows after a reboot.** A window
  closed into the tray is meant to come back on the next launch only if
  something was still running in it. On Windows every one of them counted as
  running, so they piled up for as long as Specterm sat in the tray, and a
  reboot brought them all back, some weeks old. Windows now checks for a real
  program running in the shell, such as Claude Code or a build, the same check
  the close confirmation makes.

## 0.37.0 — 2026-11-05

### Added
- **Reveal the open file.** A file opened in a pane (markdown, text or an image)
  has a Reveal button in its toolbar that shows it selected in Explorer, Finder
  or the Linux file manager.

## 0.36.1 — 2026-10-22

### Fixed
- **A wrapped command pastes as one command when a row ends short.** A program
  that wraps by word moves a long word (a path, a URL) down whole, so the row
  before it can end well short of the others, and a command copied from Claude
  Code pasted as several. That row now counts as wrapped when the next word
  would not have fitted after it.

## 0.36.0 — 2026-10-22

### Added
- **Plugin API 1.4.** A plugin's panel can open a terminal in a new tab with a
  command typed at its prompt (`api.openTerminal`), and run it if asked, and can
  put text on the clipboard (`api.copyText`). A command is one line: one with a
  line break or another control character is refused. The Sprint Platform
  inbox uses them for "Ask Claude about it" and the copy items of its new
  right-click menu.

## 0.35.0 — 2026-10-21

### Added
- **Focus, collapse or hide a pane.** A pane's title-bar shows three buttons
  beside the × under the pointer, each with a shortcut you can rebind.
  - **Focus** (`⌘⇧↵` / `Ctrl+Alt+Enter`) fills the workspace with the pane;
    the others keep running behind it. Press it again, or move focus to another
    pane, to restore the layout.
  - **Collapse** (`⌘⇧M` / `Ctrl+Alt+M`) folds the pane to its title-bar along
    its split, and the neighbour takes the space. Click the bar or move focus
    onto it to open it again. Pressing the shortcut again right away undoes the
    fold; after a pause it folds the pane you are in. The last open pane in a
    tab doesn't fold.
  - **Hide** (`⌘⇧H` / `Ctrl+Alt+H`) puts a cover over the pane's content,
    browser pages included, and the pane and its tab say "Hidden" instead of
    its title. Click the cover to show it again.

  Programs keep running and keep their terminal size in all three. The state
  lasts for the session: it isn't saved across launches or carried along when a
  pane moves to another window.

## 0.34.0 — 2026-10-21

### Changed
- **Closing the last pane closes the window.** When a window is down to one
  tab with one pane, ⌘W, ⌘⇧W, the pane's or the tab's × and a middle click
  on the tab close the window instead of leaving a fresh terminal. A shell that
  exits on its own still leaves a fresh terminal.
- **Closing a window or quitting asks first when two or more tabs or panes
  would go**, even with nothing running in them, and also when the window would
  park in the background. One tab with one pane closes without asking, as
  before; the question about running commands is unchanged and shares the
  dialog.

### Fixed
- **Windows you were done with no longer come back on every launch.** With
  background sessions on, a window closed into the background is reopened by
  the next launch only if something was still running in it (Claude Code, a
  build, a dev server). One sitting at its prompts ends with the app.
- **A long command in a code block copies as one line.** Claude Code prints
  some of a wrapped command's indents and skips others; the rows it wrapped are
  now joined either way, a URL broken inside `https` stays one link, and the
  space before a word moved down is no longer doubled.

## 0.33.0 — 2026-10-20

### Changed
- **Settings explain themselves on demand.** The paragraph under nearly every
  setting moved behind an info icon beside its label: hover or focus shows it,
  a click keeps it open. Errors, the clock preview and the plugin trust warning
  stay on the page, and Reset sits beside the value it resets.

### Fixed
- **A command or reply Claude Code wrapped copies as one line.** Claude Code
  lays out its own rows, so a long `Bash(…)` command copied with a line break
  and the indent at every row. The rows a program wrapped are now joined back,
  without the indent. Output a shell printed copies as before.
- **A selection stays on its text while Claude Code scrolls.** In a program
  that scrolls by redrawing, the highlight stayed put while the text moved
  under it. It now follows the text; if the text scrolls away, copying still
  returns what you selected.
- **Collapse all / Expand all fold the Plugins category too.**

## 0.32.0 — 2026-10-16

### Added
- **Browser panes.** A web page in a tab or a split, with back, forward,
  reload, an address bar (an address or a search) and *Open in your browser*.
  ⌘⇧B on macOS, Ctrl+Alt+B on Linux and Windows (`browser.new`, rebindable).
  - A page keeps running in a background tab (a video keeps playing) and comes
    back where it was after a restart, a reopened tab or a move to another
    window.
  - Links that open a new window open a browser tab. The app's shortcuts work
    with a page focused.
  - Pages run sandboxed, with no Node, in their own session, at http(s) only,
    with every permission but full screen, pointer lock and copying refused.
- **Specterm Mono, a bundled font.** Monaspace Neon without hinting, renamed as
  its license requires. The UI, the terminal, markdown, the text viewer and the
  editors use it on every OS, and it is first in the font picker. On Windows,
  text is smoothed in grayscale and the UI's text gets a hairline of weight,
  so it no longer reads thin and jagged. The licenses now ship with the app.

### Fixed
- **macOS: ⌘V, ⌘C, ⌘X, ⌘A, ⌘Z and ⌘⇧Z work in text fields** (the plugin URL
  box, the sidebar filter, find bars, tab rename, settings). A line break
  pasted into a single-line field becomes a space.
- **A path or URL that a program broke across two rows copies whole.** Claude
  Code breaks a long word at the last column and carries it on, indented, in
  the next row; clicking either row now copies the whole link, and the
  underline skips the indent. A path or URL listed on the next row stays a
  separate link.

## 0.31.0 — 2026-10-07

### Added
- **Plugins update themselves.** A plugin added from its git URL is checked
  for a new release a minute after launch, every 6 hours, and from *Check for
  updates* in *Settings → Plugins*. A compatible release (same major; below
  1.0.0, a patch) is installed on its own, with no restart, and a dialog says
  which plugins moved. A new major, a moved branch, or everything with
  *Update automatically* off, waits for an *Update to …* button and a dot on
  the Settings button.
  - The new copy is started once before it replaces the old one, even for a
    plugin whose view is closed; if it cannot start, the old one stays, with
    the reason. A release that failed is not tried again on its own.
  - The working copy is never lost: if an update is cut short (a quit, a
    folder Windows would not let go of), the next launch puts it back.
  - Checks never open a sign-in window: a repo that needs one shows a note
    under the plugin instead.
- **Shift+scroll moves between panes.** Over a split, Shift+scroll down
  focuses the next pane and up the previous one, in reading order, wrapping
  around, like the wheel over the tab strip. With two or more panes it takes
  Shift+scroll over every pane, so vim's Shift+wheel paging, sideways scroll
  in a text view and zoom in a diagram need a single pane (or, for sideways
  scroll, a trackpad swipe).

## 0.30.0 — 2026-10-06

### Added
- **Add a plugin from its git URL.** *Settings → Plugins* has a field that
  takes a plugin's repository URL and installs it, turned on. Without a tag
  it installs the newest release; `#<tag>` picks one, `#<tag>:<folder>` or
  the browser link to a folder (`…/tree/<tag>/<folder>`) takes a plugin
  inside a larger repo. Private repos work through your own git
  credentials. A plugin added this way shows where it came from and can be
  removed from there; built-in and external plugins are listed apart.

## 0.29.0 — 2026-10-02

### Changed
- **The Vault is a built-in plugin.** The panel, quick open (`⌘P` /
  `Ctrl+Shift+P`), the folder menu's *Open as vault* and the offer over a
  folder Obsidian has opened all work as before, and the Vault is on by
  default; *Settings → Plugins* can now turn it off. Your vaults, an open
  Vault sidebar and any shortcut you rebound for it carry over on their own.
  - Reading a vault's notes no longer runs in the process your terminals'
    output goes through, and none of it runs until you first open the panel
    or quick open.

### Added
- **Plugin API 1.3.** Plugins can show a view over the window (like quick
  open), add an item to the file tree's folder menu and an offer over the
  folder it shows, follow the file in the active pane, scroll its preview
  to a heading, and read a note's headings and links with Specterm's own
  parser.

## 0.28.0 — 2026-10-02

### Changed
- **The GitHub panel is a built-in plugin.** It looks and works as before
  and is on by default; *Settings → Plugins* can now turn it off, which
  also removes its button. Your watchlist and an open GitHub sidebar carry
  over on their own.
  - Its `git` and `gh` calls no longer run in the process your terminals'
    output goes through, and nothing of it runs until you first open the
    panel.

### Added
- **Plugin API 1.2.** Panels can follow the active pane's folder, open
  files in a tab or a split, and keep a little state of their own that
  every window shares. A plugin can ask to start only when its panel is
  first opened.

## 0.27.0 — 2026-10-02

### Added
- **Plugin API 1.1.** What a plugin can do now, besides 1.0's views,
  buttons and shortcuts:
  - **Toasts.** A plugin can show a short heads-up under its tab-bar button,
    such as a new message, in every window where its view isn't open.
    Clicking it opens the view on the thing it was about.
  - **Panels that draw their own header**, for views with a back button or
    a title that changes.
  - **Markdown rendered by Specterm's own renderer**, with raw HTML escaped.
  - A plugin folder can be a **symlink**, so a plugin can be developed in
    place, from its own repo.
  - A plugin that needs a newer plugin API than this Specterm has says
    *update Specterm* in *Settings → Plugins* instead of failing.

## 0.26.0 — 2026-10-02

### Added
- **Plugins.** A plugin is a folder in the `plugins` folder of Specterm's
  data directory, with a `specterm-plugin.json` manifest. It can add sidebar
  views, a tab-bar button with a count or a dot, and shortcuts you can
  rebind in Settings like any other.
  - **Off until you turn it on.** A newly found plugin is listed in
    *Settings → Plugins* and runs nothing until you switch it on. A plugin
    written for a newer plugin API is listed with the reason and cannot be
    turned on.
  - **Never slows a terminal down.** A plugin's background code runs in its
    own process, not in the one your shells' output goes through. That
    process starts when you turn on the first plugin and stops when you turn
    off the last one.
  - **No cost at startup.** The buttons of the plugins you use are drawn
    with the first frame. Their code loads after the first shell is up, and
    a view's code only when you open it.
  - The design, the manifest and what comes next are in
    [docs/plugin-architecture.md](docs/plugin-architecture.md).

## 0.25.0 — 2026-10-01

### Added
- **Vaults.** Right-click a folder in the file tree and choose *Open as
  vault* to index its notes. A folder Obsidian has opened (it has a
  `.obsidian/` folder) is offered on its own, but never added without a
  click. Vaults are a separate list from favorites.
  - **Open a note by name** with `⌘P` (`Ctrl+Shift+P` on Linux/Windows).
  - **The vault panel** (`⌘⇧F` / `Ctrl+Alt+F`, or the new button in the tab
    bar) searches the text of every note, shows the open note's outline
    (click a heading to scroll to it), and lists the notes that link to it.
  - Links are plain relative markdown links, so a folder shared with
    Obsidian reads the same in both apps and on GitHub.

### Fixed
- **`sudo` works after an in-app update on Linux.** After updating a
  .deb/.rpm/pacman install, the relaunched app passed a restriction to every
  shell that made `sudo` fail with "effective uid is not 0" until the app was
  restarted by hand.

### Removed
- **The Tauri backend.** It never worked and nothing shipped with it;
  Specterm runs on Electron only.

## 0.24.2 — 2026-09-28

### Changed
- **Clicking a relative path copies the full path.** Paths in terminal output
  are often relative to a directory other than the pane's. Specterm now looks
  for the file in the pane's directory, the Claude Code transcript for the
  pane, the directories above it, and a short walk below it and its parent,
  and copies the absolute path, keeping any `:line:col`. Ctrl/⌘+click opens
  the file it found. A bare file name is only looked for in the pane's
  directory and the transcript, and a path it can't find is copied as
  printed.

### Fixed
- **Mermaid diagrams with `<...>` in a label render in the markdown preview.**
  A label like `org/<name>` or one with `<br/>` used to break the whole
  diagram with a parse error.

## 0.24.1 — 2026-09-25

### Added
- **Battery level beside the clock.** Settings → Layout, under the clock:
  an optional battery icon and percentage, for when fullscreen hides the
  system panel. The icon shows the level, switches to a charging glyph while
  plugged in, and turns red at 15% or less. It only appears on machines that
  report a battery. Off by default.
- **Offline indicator beside the clock.** Also optional and off by default: a
  Wi-Fi-off icon that shows only while there is no network connection at all.
  Wi-Fi that is connected but has no internet doesn't count.

## 0.24.0 — 2026-09-24

### Added
- **A new look.** The panes and the sidebar are rounded cards on a darker
  frame, and the gaps between them are the dividers. Tabs and the tab bar's
  buttons are rounded too, and terminal text no longer runs into the pane's
  edge. Every divider carries three faint grip dots that brighten on hover.
  They stay clear of any divider that ends on them, and the flip button sits
  just past them.
- **Settings → Layout → Chrome style.** Modern is the new look; Classic is
  the original flat layout. Modern also takes a gap between panes (2–16px,
  which is also how thick the dividers are to grab) and a corner roundness
  (0–16px).
- **An update dot on the settings button.** When an update is found,
  downloading or ready to install, the gear gets a small dot, and its tooltip
  names the version.

### Changed
- **One notification dot everywhere.** A tab or pane that is waiting on you
  shows a dot in its close button's place, so it never pushes the title
  around; the × comes back when you point at it. The settings button's update
  dot is the same mark.
- **Titles drop the status symbols programs put in front of them.** Claude
  Code prefixes its title with `✳`, `·` and spinner frames; tabs and panes now
  show just the name, and the dot carries the state.
- **Icons and text line up.** The pane grip is redrawn on whole pixels and
  lines up with the terminal's first column, the tab bar's icons render at
  whole-pixel sizes, and the file tree's rows, header and filter no longer sit
  between pixels.

### Fixed
- **A terminal in a background tab no longer renames the tab you're on.** A
  pane kept reporting its title after its tab went to the background, and
  every report landed on whichever tab was on screen, so a Claude Code session
  in one tab kept overwriting another tab's name. Titles now go to the pane's
  own tab, and only that tab's focused pane names it.

## 0.23.0 — 2026-09-23

### Added
- **Double-click a divider to even out the panes along it.** Dragging three
  columns back to equal widths by eye never quite lands, and a row that started
  at 80/20 stayed lopsided until you fought it back. A double-click on a divider
  now gives every pane along it an equal share: two panes become 50/50, three a
  third each, for columns and rows alike. A pane split the other way inside the
  row counts as one slot and keeps its own proportions. The targeting matches a
  drag: a plain double-click covers the whole snapped divider line, and Alt
  narrows it to the one split you clicked.

### Fixed
- The `path-links` and `e2e-links` test suites run on Windows again. They built
  module paths in a way Windows rejects; they now go through file URLs, as the
  `paste` suite already did.

## 0.22.1 — 2026-09-16

### Fixed
- **A relaunch no longer opens more windows than you had.** Detaching a window
  and reattaching it left a stale copy of it in the saved session, so each
  cycle added one extra window to the next launch, and the restart after an
  update opened all of them. A reattached session now leaves the saved session
  when it gets its window back.
- **The session is saved when Windows shuts down, and after a crash.** It was
  only written on a normal quit, and Windows ends the app on shutdown, restart
  or sign-out without one. It is now rewritten a moment after every layout
  change, park, reattach and close, and once more when Windows ends the
  session.
- **Closing the last window no longer throws the session away** on Windows and
  Linux when background sessions are off. It is saved as that window closes, so
  the next launch reopens it.
- **Claude Code sessions are offered for resume on Windows.** A session found
  in an otherwise idle window never reached the saved session, because nothing
  wrote the layout after it was detected. It is now saved as soon as it is
  found, and so is a pane's new directory after a `cd`.
- **Maximized windows come back maximized**, over the size they had before
  being maximized.

## 0.22.0 — 2026-09-15

### Added
- **Click a path in terminal output and it's on your clipboard.** URLs were the
  only thing a pane treated as clickable; a file path — the thing you actually
  want in the next command — had to be dragged out of a stack trace, an `ls`
  listing or an agent's sentence, one careful selection at a time, catching the
  space before it or the period after about half the time.

  Paths now underline on hover the way links do, and a click copies. A `Copied`
  flash appears at the pointer so a click that worked looks different from one
  that missed. Links copy on click too, since copying is what the click is
  nearly always for.

  `Ctrl/⌘+click` is the other half: it opens. A file Specterm can already show —
  markdown, an image, anything its text viewer reads — opens in a pane beside
  the one you clicked in, in this window: not a tab, not a second copy of the
  app, not somebody else's editor. A URL goes to the browser, a directory to the
  file manager, and a file Specterm has no viewer for (a PDF, a spreadsheet) to
  whatever application owns its type. Anything the OS would *run* rather than
  show — an `.exe`, a `.app`, a `.desktop` file, a script with its exec bit — is
  revealed in the file manager instead, and a Windows network-share path isn't
  touched at all: output is text anyone could have printed, and a click on it
  shouldn't be able to launch a program. The path is made real first — the
  `:12:5` a compiler appended comes off, a `~` expands, and a relative path is
  resolved against the directory that pane's shell is actually in. Output
  outlives the files it names, so a path that isn't there any more says so at
  the pointer instead of opening nothing.

  What counts as a path is deliberately reluctant, because a wrong guess
  underlines prose on every screen of output: absolute, `~`, `./` and `../`
  paths, Windows and UNC paths, anything with a directory chain or a file
  extension, a compiler's `file.ts:12:5`, and a quoted path with a space in it.
  `24/7`, `and/or`, `08/09/2026` and `km/h` are left alone. Soft wraps are
  followed, so a path broken across two rows copies whole.

  It works inside a full-screen program too — Claude Code, vim, lazygit — which
  is where most of the paths you want actually appear. Two things were in the
  way. A frame rule, a bullet or a non-breaking space drawn hard against a path
  used to come along with it; those glyphs are now excluded, and an agent's
  `@src/file.ts` mention copies as the path. And a click in a pane whose program
  owns the mouse is held back by Specterm to tell a click from a drag — a click
  that landed on a path now copies it on the way through, and is still handed to
  the program, which is what lazygit and vim expect of a click. Hovering is
  recomputed whenever the pane redraws, not only when the pointer changes row,
  so a path that appears under a motionless pointer is clickable straight away.

- **Intel Macs get a build.** Releases now ship a macOS `.dmg`/`.zip` for `x64`
  next to the Apple-silicon one, so Specterm installs on Intel Macs instead of
  offering only an `arm64` bundle that can't run there. Both come out of the same
  release job, so the in-app updater keeps serving each Mac the right one.

- **A GitHub panel in the sidebar.** A third sidebar view, next to Files and
  Settings, for the repository you're working in: the repo and branch the active
  pane's shell is in, that branch's latest CI run, and the working tree's changed
  files grouped as modified, new and deleted — a click opens one. It follows the
  shell, so a `cd` into another repo updates it. A watchlist pins other
  `owner/repo`s with their stars, forks, open pull requests and issues, and each
  card expands to the titles. Everything comes from local `git` and your own
  authenticated `gh` CLI; no token passes through Specterm, and detecting the
  current repo needs only `git`. It costs nothing until opened: the panel, its
  icons and its styles load with it, and the five-minute refresh runs only while
  it is open.
- **Type a path into the sidebar filter.** Anything with a separator, or
  starting with `~`, browses that folder instead of filtering by name —
  absolute, relative, or pasted from "Copy as path" with its quotes. `Enter`
  opens a file or enters a folder, `Tab` completes. The sidebar button also shows
  as pressed while the sidebar is open, like the settings button.

### Fixed
- **Pasting a command Claude Code wrapped.** Claude draws its replies two
  columns in, so every wrapped row carried that margin — and the unwrap refused
  any indented row, pasting one command as two. A shared margin of up to three
  columns now counts toward the row width. Deeper indentation is still left
  alone: two lines of indented code that fill the pane are code, not a wrapped
  command.
- **Windows: resume, session detection and restore.** The Claude project
  directory never matched on Windows (the drive colon wasn't turned into a dash),
  so no transcript was found for resume or for a diagram's exact source. Session
  detection, resume and the attention signal had no process table to read and now
  get one from a single `Get-CimInstance` query, shared across windows and given
  a timeout. A restored pane's replayed screen was wiped by ConPTY's initial
  clear, and `cd fav-N` stopped working once a pane had been clicked, because
  ConPTY's focus report was read as typing.
- **Saved scrollback with more than one window.** The last window to close
  overwrote every other window's screens, and two windows closing together
  raced onto the same temporary file, which is how a restart could come back
  with a corrupt one. Screens are now kept per window, merged, and written one
  at a time, with a final synchronous write on quit; a window closed for good
  drops its share instead of being kept in memory.
- **Shells left running after a failed detach.** If closing a window with
  background sessions on threw after its shells were handed over, they were
  forgotten without being killed. They are reaped now.

## 0.21.0 — 2026-08-21

### Added
- **Closing asks first when something is still running.** A window's terminals
  die with it, so closing one — or quitting — while a build, a test run or a
  Claude session is in flight used to kill it without a word. Specterm now looks
  at what the shells are actually running (their live child processes, not "are
  there tabs open") and asks before ending them, naming what it found. A window
  of idle prompts still closes on one click, with no dialog in the way: the
  question is only asked when there is something to lose. Long-lived shell
  helpers that are always there — powerlevel10k's `gitstatusd`, the Windows
  console host — don't count as work. If the check can't answer (an unusual
  platform, a slow process table), the close goes ahead rather than blocking on
  a guess.
- **Paste in the markdown editor.** ⌘V/Ctrl+V now pastes into a `.md` file being
  edited, with cut and copy alongside it and a right-click menu that offers the
  same. Specterm deliberately ships no Edit menu — its ⌘C/⌘V accelerators would
  be swallowed by the menu instead of reaching the terminal — and on macOS that
  is also what a renderer's native clipboard depends on, so inside the editor
  (a CodeMirror contenteditable, not a text field) ⌘V did nothing at all. The
  editor now runs the clipboard through the same host bridge the terminal uses,
  and the terminal's paste shortcut stands aside while the caret is in a
  document instead of dropping the clipboard into the shell behind it.
- **`Ctrl+Tab` cycles tabs.** `Ctrl+Tab` moves to the next tab and
  `Ctrl+⇧Tab` back, wrapping at both ends — the chord browsers and other tabbed
  terminals use, on every platform, next to the existing `⌘⇧]` / `⌘⇧[` (and
  `Ctrl+Shift+→` / `Ctrl+Shift+←`). It is the one place a bare `Ctrl` chord is
  safe to take on Windows/Linux: a terminal can't encode `Ctrl+Tab` at all
  (`Tab` is already `Ctrl+I`), so nothing running in a pane is waiting for it.
- **The sidebar says what every file is.** Rows carried three icons between them
  — a folder, a sheet for markdown, a blank sheet for everything else — so a
  `.png`, a `.zip` and a `.rs` all looked identical and the only way to read a
  listing was to read every name in it. Each row now takes its glyph from the
  kind of file it is (code, config, image, archive, key, lockfile…), on the same
  grid and stroke as the rest of the chrome, and folders with a well-known job
  (`.git`, `node_modules`, `src`) get theirs too. A row that leads to a viewer
  which can't decode the bytes reads dimmer, so the listing tells you what will
  happen before you click.
- **Follow the terminal's folder from the sidebar.** A control beside the path
  jumps the tree to wherever the active pane's shell currently is — the inverse
  of the "open a terminal here" button that was already there. It appears only
  when the active pane *is* a terminal, and keeps naming the directory that
  shell is in now, not the one it started in.
- **Zoom and pan an image.** The image viewer answers the same gestures the
  diagram viewport already did — wheel zooms toward the pointer, drag pans,
  double-click goes back to fit — with a toolbar readout, `Fit` and `1:1`. The
  viewport itself moved out of `lib/mermaid.ts` into `lib/pan-zoom.ts` so both
  share one implementation: two panes in the same window answering the same
  wheel differently would be worse than either behaviour on its own.
- **End-to-end coverage for all of it.** New checks drive a paste into the
  markdown editor (by key and from the right-click menu), cycle tabs with
  `Ctrl+Tab` from a focused terminal, measure the scroll area of a pane that
  printed while another tab was in front — against what a resize gives, which
  is what the bug used to need — and confirm that a quit with a command running
  is held for an answer.

### Fixed
- **`specterm <file>` opens the file.** A path on the command line was scanned
  for `*.md` and everything else was dropped at the door, so `specterm shot.png`
  started a terminal and said nothing. Any path argument now opens exactly the
  way clicking that file in the sidebar does — the classification lives in
  `electron/open-paths.cjs`, where it is tested without booting an app.
  Relative paths resolve against the shell you typed them in, including on a
  second launch, and the scan is bounded (64 arguments, 8 files) so a glob in a
  large directory can't put hundreds of stats in front of the first shell.
- **Quitting no longer tears the session down before you have answered.** The
  confirmation and the parked-session teardown were two separate `before-quit`
  listeners, and preventing a quit does not stop the later ones from running:
  cancelling the dialog left the session file written, every detached shell
  killed and the tray gone, with the app stuck in a state where no window would
  park again. The teardown now stands down while a quit is being held for an
  answer, the tray's own Quit item goes through the same path instead of killing
  first, and a quit that would end parked shells counts them — so a build left
  running in a detached session is something you are asked about rather than
  told about.
- **Scrolling back through a pane that was in another tab.** xterm sizes its
  scroll area on an animation frame, and a pane in a background tab is
  unmounted — so those frames ran with the terminal detached from the page,
  where its height measures 0, and the scrollable area was left exactly one
  screen short. The pane looked right when you came back, but scrolling stopped
  early, as if the output ended there; it only came back after resizing the
  window or a split, and a pane that had gone quiet (Claude finishing its turn)
  stayed stuck. The geometry is now recomputed on every re-attach.
- **Output arriving duplicated.** Attaching a terminal is asynchronous — it
  spawns the shell and subscribes to its output — while mounting is not, so a
  pane that unmounted and remounted inside that window (a fast tab switch, a
  restored session settling at boot) could start the whole sequence a second
  time: a second shell, and a second subscription on the same terminal. Both
  then matched the surviving shell, and every chunk it printed was written to
  the screen twice. Attaches are now serialized per pane, so the second one sees
  a terminal that is already open and simply moves it.

## 0.20.0 — 2026-08-10

### Added
- **Keybindings are yours now.** Settings grew a *Keybindings* category holding
  the whole keymap — every action the app has, grouped, filterable, each one
  showing the chord it answers to on this OS. Click a chord and the next
  keystroke replaces it. Backspace switches a shortcut off entirely and hands
  its keys back to the terminal, which until now was something you could only
  get by not using the feature; Esc backs out; pressing a row's original chord
  clears the override.

  The keymap stays the source of truth for what the app can *do* — a row pairs
  an action with the code that runs it, and no config file can hold that. What
  is stored is the thin layer on top: `specterm.keybindings`, an id → chord map
  written the moment you change one, synced to the other open windows like
  every other setting, and keyed by the action's stable id so a default that
  moves in a later version doesn't take your override with it.

  Two decisions worth knowing. Collisions are **shown, not refused**: moving a
  chord from one action to another has to pass through a state where both hold
  it, so the panel says which action is taking the keystroke instead of blocking
  the first half of the move. And chords the terminal owns are **refused** — a
  bare key, or `Ctrl+<key>` on its own, is a control code every program in a
  pane expects to receive (`Ctrl+C` is SIGINT, `Ctrl+D` is EOF), so binding one
  doesn't shadow a feature, it takes the key away from the shell. Function keys
  carry no control code and are allowed, which is why rename already lives on
  `F2`.

  The dispatcher runs on every character typed into a terminal, so the keymap is
  resolved when a binding changes rather than on each keystroke: **418ns per key
  against 1704ns**, and no allocation once it has settled.
- **The text viewer edits and saves.** Opening a `.env` from the file tree has
  always shown it — the one thing you actually wanted to do with it was flip a
  variable on or off, and that meant closing the pane and reaching for an
  editor. The pane now has the same *Edit* / *View* toggle the markdown preview
  has, on the same `⌘E` / `Ctrl+Shift+E`, with `⌘S` / `Ctrl+Shift+S` to save and
  a dot on the path while there are unsaved changes. Unsaved work is kept as a
  draft in the same way markdown's is, so moving the pane between tabs, or
  reloading, or closing the app, brings the buffer back rather than the copy on
  disk.

  **`⌘/` / `Ctrl+/` toggles the comment on every line the selection touches**,
  each line on its own: a commented line loses its marker, an uncommented one
  gains it. The marker is whatever the file's language uses — `#` for `.env`,
  `.sh`, `.yaml`, `.ini` and Dockerfiles, `//` for the C-family and JavaScript,
  `--` for SQL and Lua — and it goes after the indentation, so toggling a nested
  line twice returns it byte for byte. Files whose language has no line comment
  (JSON, XML, CSS) leave the key unbound rather than inserting something their
  parser would reject. Commented lines are dimmed while you edit, which for a
  `.env` is the only distinction that matters: which settings are live.

  Two files stay read-only, deliberately. A binary was never editable. A file
  over the 5 MB view cap is shown truncated, and saving what's on screen would
  silently throw the rest away — the *Edit* button isn't offered, and a draft is
  never restored over one.

  CodeMirror is a lazy chunk here exactly as it is for markdown: it loads on the
  first switch to edit mode and never at startup, so a terminal that only ever
  reads a file pays nothing for the editor. `.env.local`, `.env.production` and
  the rest are also recognized as shell now — the old rule read the trailing
  segment as the extension, so everything but a bare `.env` lost its
  highlighting.
- **An update also brings your local checkout forward.** Anyone who hits *Check
  for updates* is fairly likely to have the source cloned somewhere too, and the
  moment the app updates itself that clone is a release behind the binary
  running above it. When a download finishes, Specterm now looks for the
  checkout and fast-forwards it onto `main` — once per launch, in the
  background, without a word on screen. It is an errand run on the side, not
  something you asked for in that moment, so it doesn't get a dialog, a toast or
  a progress bar; the main process log is the only place it says anything.

  Finding it is a breadth-first walk of the home directory, four levels deep,
  skipping hidden directories and the usual enormous ones (`node_modules`,
  `Library`, `AppData`, …), stopping at the first directory named `specterm`
  whose `origin` remote actually points at a repository of that name. A
  directory that merely shares the name is not touched. The hit is cached in
  `userData`, so the walk happens about once per install and is re-verified
  before each use. Bounded on every axis — 4,000 directories, three seconds —
  and measured at **14–60ms** over a 204GB home, both when it finds the clone
  and when there is nothing to find.

  What it refuses to do is the point:

  - **A dirty tree is left alone.** Anything at all in `git status --porcelain`,
    tracked or untracked, and nothing happens. Uncommitted work is never at
    risk, which matters twice over when nothing on screen would have told you.
  - **The pull is `--ff-only`.** It can advance `main`; it cannot write a merge
    commit, hit a conflict, or leave a repo half-rebased. A `main` with an
    unpushed commit is simply skipped.
  - **A checkout parked on another branch is not moved.** `main` is advanced
    underneath it (`git fetch origin main:main`, which refuses anything that
    isn't a fast-forward), and the working tree and `HEAD` are left exactly as
    they were found. A silent errand does not get to change which branch you
    are on.
  - No `git` on `PATH`, no local `main`, no network — all skips. A side errand
    must never be able to fail an update.

  Packaged builds only: unpackaged there is no real update to be behind, and the
  checkout would very likely be the one the dev server is running from.
### Fixed
- **A command that wrapped across two rows now pastes as one command.** Copy a
  `sudo …` line an agent suggested, paste it, and the row break came through as
  a newline — which is Enter. Half the command ran on its own and the remainder
  ran as a command nobody wrote. The workaround was to paste into a text editor
  first, join the lines by hand, and paste again.

  Two things were wrong. The paste shortcut wrote the clipboard to the shell
  verbatim, skipping *bracketed paste* — the mode a program sets to say "tell me
  when bytes came from a clipboard" — so a multi-line paste executed on arrival
  instead of landing in the edit buffer. And nothing tried to tell a wrap from a
  line break the author meant. Every route into a pane (the paste chord, ⌘V,
  Ctrl+V, middle-click) now goes through one place that fixes both.

  Rejoining is deliberately reluctant, because the cost of getting it wrong is a
  command nobody wrote. It fires only when the rows were plainly wrapped at this
  pane's width: all but the last ending within a word's length of the same
  column, that column being this pane's. Anything with a shape someone chose is
  left exactly as it came — a blank line, an indented row, a trailing `\`, `&&`
  or `|`, a row opening or closing a shell block, or a list of short commands.
  Text wrapped somewhere narrower than the pane you paste into is left alone
  too. And with bracketed paste now in place, whatever it declines to join waits
  in the edit buffer where you can see it, instead of running.
- **A markdown pane comes back where you were reading.** A preview is torn down
  and rebuilt far more often than it looks — switching tabs recreates every pane
  in the tab, moving a pane between splits, tabs or windows does the same,
  toggling Edit/Preview swaps the whole view, and find rewrites the container —
  and every one of those put a half-read document back at the top. The offset is
  now remembered per file and re-applied after each rebuild, including across a
  reload or a move into another window. Closing find leaves you on the passage
  you had navigated to rather than at the beginning.
- **Refresh discards the draft it says it discards**, in both the markdown
  preview and the text viewer. It re-read the file but left the unsaved draft in
  storage, so the next time the pane was mounted — a cross-tab move, a reload —
  the edits Refresh had just thrown away came straight back.

## 0.19.0 — 2026-08-06

### Added
- **Mermaid diagrams in terminal output are drawn, not just printed.** The
  markdown preview has rendered them since the beginning; a coding agent
  answering with a flowchart in the pane next to it left you thirty lines of
  arrows and brackets to assemble in your head. A chip now appears beside the
  block, and clicking it draws the diagram over the pane — pan, zoom and
  double-click-to-reset, the same viewport the preview uses. Esc closes it, `←`
  and `→` step between several in one pane, and *Copy source* puts the mermaid
  back on the clipboard.

  It reads the screen, so it has nothing to do with which program produced the
  output: a fenced ```` ```mermaid ```` block from `cat`, `git show` or a
  heredoc is recognized exactly as readily as one Claude Code rendered. That
  second shape is the harder one, and is why this is more than a regex. Claude
  prints a fenced block *without* its fences — the info string on one line, the
  body under it, and prose resuming at the same indentation — so nothing marks
  where the diagram ends. The extent is guessed by grammar and settled by the
  parser, which drops trailing lines until the block parses.

  It also hard-wraps its output to the terminal width, so the long lines that
  make a diagram worth drawing arrive on screen split in two. Where the pane is
  running Claude Code, the block's *location* is read off the screen and its
  *text* out of the session transcript, which holds what was actually written.
  The screen copy stays as the fallback, which is what everything else gets.

  Nothing is loaded until you click: mermaid is the largest dependency in the
  app and stays a lazy chunk, and detection is deliberately done with a regex
  rather than by asking the parser, so a pane that merely prints a diagram never
  pays for one. Full-screen programs (vim, less, htop) are left alone — the
  alternate screen is a picture that gets repainted, not a stream of output, and
  a chip pinned to a line of it would point at whatever scrolled under it next.

  Measured, because the pty-output path is the one that must never grow work:
  **0.74µs per chunk** (a timestamp and a field write — the per-pane debounce
  this started as cost 3.5µs, or ~16ms of pure timer churn for a 24MB dump), and
  **0.8ms for a scan** over a full 400-row window, which happens only on the
  quiet after a burst. The interval that notices that quiet is shared by every
  pane and stops itself when they are all idle, so a window doing nothing has no
  timer of ours armed. Frame-interval p50/p95/p99 under a 24MB dump, a 3,000-line
  build and a slow drip are unchanged against `main`; ten open/print/close cycles
  return the heap to its starting size with no decorations left behind.
- **Specterm has an app icon.** The builds shipped with Electron's default one:
  the dock, the taskbar, the installer and the .app bundle all showed the
  Electron atom. macOS gets a proper `.icns` drawn to Apple's icon grid (the
  artwork at 824 of a 1024 canvas, so it sits at the same visual size as
  everything beside it in the dock), Linux gets the full set of sizes, and
  Windows converts from the same png. `scripts/make-icons.sh` regenerates all of
  it from `build/icon.png`.
- **Drop a pane on the tab bar to give it a tab of its own.** Anywhere on the bar
  that isn't a tab chip — past the last tab, on the `+`, on the stretch the
  window drags by — is now a drop target: the bar lights up, a ghost chip shows
  where the tab will appear, and the live terminal moves across as it does for
  every other pane drag. Getting a pane into a new tab used to mean opening an
  empty tab first and then dragging onto its chip.
- **The window you're dragging onto lights up.** Take a tab or a pane over
  another Specterm window and it shows, across its whole surface, that releasing
  will drop the tab in there. It has no way of noticing on its own — every
  pointer event during a drag belongs to the window the gesture started in — so
  the source reports where the cursor is and the app passes it on to whatever is
  underneath.
- **Merge a torn-off window back.** Dropping a window's *only* tab onto another
  Specterm window now moves it there and closes the window it left. Previously
  that was refused along with every other last-tab move, so a window could be
  created by a drag but never undone by one. Dropping the only tab on empty
  desktop is still a no-op — that move would rebuild the same window a few
  pixels over and leave an empty one behind.
- **Terminal font size is a setting**, not just a shortcut — so the size you like
  survives a restart instead of being retyped every launch.
- **Images open from the file tree.** Clicking a `.png`, `.jpg`, `.gif`, `.webp`
  or `.svg` opens it in a pane of its own, alongside the markdown and text
  viewers, rather than doing nothing.
- **Scroll over the tab bar to switch tabs.**
- **Drop files onto the window to open them.** A markdown file opens its
  preview, anything else opens the viewer, and a directory takes the sidebar
  there.
- **Collapse the whole settings panel at once**, instead of one category at a
  time.

### Fixed
- A tab adopted from another window went to the front without recording where
  focus came from, so the previous-tab shortcut skipped past the tab you were
  just on.
- A markdown preview resolved relative image paths against the app rather than
  against the file, so `![](./shot.png)` next to the note never loaded.

## 0.18.2 — 2026-08-01

### Fixed
- **A link in a markdown preview can no longer take the whole app with it.** The
  preview shares its document with the rest of Specterm, so a click that reached
  the browser's default handler navigated *that* document: the window stopped
  being the app and became the file the link pointed at. Every pane, the tab bar
  and the window controls went with it, replaced by however the target happened
  to render — a link into `dist/assets` filled the window with a wall of
  minified JavaScript. Nothing brought it back short of restarting.

  Two guards were missing, and both are now in place. The preview's click
  handler returned early for any href that wasn't a `.md`, without cancelling
  the click, so a link to an image, a script, a text file — or to a heading in
  another note, since `notes.md#section` doesn't end in `.md` — fell straight
  through to a navigation. It now cancels every link click and decides where it
  goes itself: markdown opens in a pane, `http(s)` and `mailto` go to the OS,
  anything else is dropped. Fragments and query strings are stripped before that
  test, so `notes.md#section` opens the note it names.

  Behind it, the main process was blocking only cross-origin `http(s)`
  navigations. A `file://` URL has an opaque origin, so Chromium reports the
  same `null` for the app and for every local file, and each one passed the
  check as "same origin, stays in the window". The window is deny-by-default
  now: same-origin `http(s)` (the dev server reloading itself) and the app's own
  document may load, a different `http(s)` origin goes to the browser, and
  everything else is blocked and logged.

## 0.18.1 — 2026-07-31

### Fixed
- **Terminals no longer flicker while you drag a split divider.** Three separate
  causes, all of them visible as the same thing — the panes tearing themselves
  apart while you resize:

  *The canvas was being cleared and not redrawn.* Resizing a WebGL canvas
  discards its drawing buffer, and xterm does not repaint until its next
  animation frame, so every fit left the terminal blank in between. Capturing a
  drag at 40ms intervals, two frames in three had **every** pane completely
  empty — an idle shell blanked exactly like a pane running something. The fit
  and the repaint now happen in the same tick.

  *The grid was changing far more often than anything could keep up with.* A
  drag refit on every animation frame, and handed each intermediate size
  straight to the pty — one `ioctl` and one `SIGWINCH` each, 56 of them across
  two panes for a single 300px drag, 55 at a size that was never final. Both are
  now on one 55ms clock, so a fit, a signal and a repaint arrive together. The
  same drag sends 4.

  *A shrinking pane was told too late.* Growth can wait — a program still
  drawing at the old, smaller size just leaves margin. A shrink cannot: the
  program keeps writing rows wider than the grid, every one wraps, and a
  full-screen program balloons to several times its own height. Shrinks now
  bypass the throttle entirely.

  Measured over a full 255-frame recording of splitting, dragging both axes and
  swapping panes: blank frames went from 8 to 0 during resizes.

## 0.18.0 — 2026-07-31

### Added
- **Any program can flag a pane, not just Claude Code.** Specterm now honours the
  three standard desktop-notification sequences — `OSC 9` (iTerm2), `OSC 777`
  (urxvt) and `OSC 99` (Kitty, including its chunked and base64 payloads) — so
  Codex, OpenCode, aider, a `make` wrapper or a CI script lights up the pane it
  ran in with no hooks and no configuration at all. The message the program sent
  becomes the tooltip on the tab chip and the pane's title-bar. One deliberate
  exception: ConEmu overloaded `OSC 9` with numbered sub-commands, and
  `9;4;<state>;<progress>` is a progress bar that tools emit continuously while
  they work — anything shaped like `<digits>;` is treated as a control and
  ignored, so a progress bar doesn't fire a notification per tick.

- **`⌘⇧U` / `Ctrl+Shift+U` goes to a pane that's waiting on you**, switching tabs
  to reach it. The point of the dots is that a session can run in a tab you
  aren't looking at; this is how you get to it without hunting for which tab lit
  up. Arriving at a pane clears its flag, so pressing it again goes to the next
  one and the list empties as you work through it.

- **Optional desktop notifications**, off by default. The dot, the dock badge and
  the taskbar flash already say a pane is waiting without interrupting anything,
  so the one signal that reaches outside the window is opt-in — Settings → *Also
  send a desktop notification*. When on it stays quiet: silent, one per pane per
  wait rather than one per message, only while the window is in the background,
  and never more than one at a time however many panes finish together. Clicking
  it brings that window forward.

### Fixed
- **Launching from a desktop launcher no longer leaves a "Specterm is ready"
  notification behind.** The generated `.desktop` entry omitted `StartupNotify`,
  which the freedesktop spec defaults to false — so nothing told the desktop to
  associate the new window with the click that started it, and GNOME's
  focus-stealing prevention filed a notification instead of handing over focus.

### Changed
- **The project is licensed under Apache-2.0.** It previously declared MIT in the
  README with no `LICENSE` file, which left contributions on no clear footing.
  Apache-2.0's Section 5 puts inbound contributions under the same terms without
  anyone having to sign a CLA.

- **The README is about a third of its old length.** The reference material it
  had accumulated moved to `docs/waiting-panes.md` and `docs/releasing.md`, and
  what's left leads with what the terminal actually does differently. It also
  gained the install instructions it never had.

## 0.17.2 — 2026-07-31

### Fixed
- **"Check for updates" answers in every window, not just the first one.** In
  any window other than the first of a launch, the button went to "Checking…"
  and stayed there for the life of that window. The check itself ran fine and
  the host reported back — that window simply wasn't listening. Only one window
  per launch is handed the automatic check-on-open, so that opening more windows
  doesn't re-hit the release feed, and the renderer had tied *subscribing* to
  updater events to owning that claim. A later window was left asking a question
  it had no way of hearing the answer to. Listening and checking are now
  separate concerns: every window listens, one checks.

## 0.17.1 — 2026-07-31

### Fixed
- **Double-clicking a word in Claude Code selects it.** It selected nothing.
  A press in a pane whose program has grabbed the mouse is held back until the
  gesture says what it is — release without moving and it's a click, forwarded
  to the program; move and it's a selection, kept local. A double-click never
  moves, so both presses went out as clicks and xterm, whose own selection is
  switched off while the program owns the mouse, had nothing to act on. A second
  or third press in place is now forced through as a selection immediately:
  there is no ambiguity to wait on, since nobody double-clicks a TUI to click it
  twice. Word on two, line on three, exactly as in a pane nothing has taken over.

- **A selection you just made survives you moving the mouse.** It used to
  disappear about a second later — however long it took you to twitch the
  pointer on the way to ⌘C. xterm reports pointer motion to a program that asked
  for it, treats a report as user input, and clears the selection on user input;
  in a pane running anything with hover states that chain fires on every stray
  move. So while a selection is up and no button is down, bare motion is now
  held back. Typing still clears the selection, as it should, and any click
  hands the program its motion reporting straight back — the trade is that a
  program can't hover-highlight while you're holding a selection, which is the
  right way round.

- **The window controls stay at the top when the tab bar is at the bottom.**
  Moving the tabs to the bottom edge took minimise, maximise and close down
  there with them — and on macOS didn't move the traffic lights at all, leaving
  them drawn over the top-left of the terminal. The top edge now keeps a slim
  strip of its own in those layouts, carrying the window controls (or, on macOS,
  the room the traffic lights need) and a drag region, which a frameless window
  would otherwise have lost entirely.

### Changed
- **The new-tab button sits next to the last tab.** It was parked in the icon
  cluster with the sidebar, fullscreen and settings buttons — and in the
  right-hand layouts that put it past the window controls, at the opposite end
  of the bar from the tabs it adds to. It now follows the tabs in every layout.

- **The chrome uses a real icon set.** Every glyph in it was either a literal
  character — ◧ ▯ ⊞ ⊡ ⠿ ★ ↻ ▸ ⌁ — or a hand-copied SVG path. Both have the same
  problem: they were drawn by whatever font happened to own that codepoint, at
  whatever weight and optical size that font chose, so no two of them matched
  and several rendered as tofu on systems whose monospace font lacks the block.
  They are now [Lucide](https://lucide.dev): one grid, one stroke weight, one
  join style. Two of them also say something they didn't before — the sidebar
  toggle shows what the click will *do* rather than which state you're in, and
  fullscreen shows the direction of the change rather than two nested boxes.

  It costs the app nothing to ship. Icons are imported one at a time
  (`lucide-solid/icons/<name>`, never the barrel over ~1,600 of them), Vite
  inlines the handful used, and the package is a *dev* dependency — a runtime
  one would have put 77 MB of unused icon sources inside every build, since
  electron-builder packs `node_modules`. The icons also now size off the tab
  bar's height instead of being pinned, so they stay proportional across its
  24–52px range.

- **The settings sidebar has categories.** It was one undivided column of every
  setting there is, each a label with a paragraph under it and nothing marking
  where one ended and the next began. They are now grouped — Appearance, Layout,
  Terminal, Sessions, Updates — under sticky headings that fold, with the
  spacing and hierarchy that were missing. "Tab bar replaces the title bar" also
  moved out of Sessions, where it had no business being, into Layout.

- **One sidebar width, and it remembers where you left it.** The file tree and
  the settings panel share one slot, but the panel quietly held a 340px floor of
  its own — so at any narrower width, switching between them shoved the panes
  sideways and back. The floor is gone: both take the same width, set by
  dragging the edge between the sidebar and the panes, and switching views moves
  nothing.

  The *Sidebar width* slider in Settings goes with it. It was a second control
  for something the edge already does, sitting in the very panel whose width it
  was arguing with. And the sidebar now comes back the way you left it — open or
  closed, on the tree or on settings — instead of always opening the tree. That
  last piece is stored on its own rather than as a setting, because settings are
  mirrored into every open window: opening this panel in one window has no
  business closing the file tree in another.

- **Settings loads only when you open it.** The panel was already mounted lazily
  but *bundled* eagerly: a thousand lines of controls, the font prober, the
  updater UI and the Claude-hooks installer sat in the boot chunk of a launch
  that never opened them. It is now a chunk of its own.

- **The e2e suites wait on the app, not on the clock.** They were paced with
  fixed sleeps — two seconds after opening a tab, two after a split, two and a
  half before reading a directory — each one sized for the slowest machine it
  might ever run on and then paid by every machine on every run. `e2e.mjs` spent
  about three and a half minutes of a four-minute run waiting for things that
  had already happened. The waits now name what they are waiting for (the pane
  count to rise and every terminal to have painted, the window to be gone, the
  probe's file to have two lines in it) and return the moment it holds, keeping
  the old duration as a deadline. A wait that never comes true now fails there,
  saying which one, instead of sailing on to fail somewhere else as a mystery.

  `npm run test:e2e:all` runs all three suites at once; they were always
  independent — separate Electron instances on separate profiles, which is what
  the single-instance lock keys on — so the cost is the longest suite rather
  than the sum. The two new selection behaviours above are covered against the
  program's own stdin, like the rest of that section.

  The waits that are still fixed are the ones measuring time rather than passing
  it: that a seconds-granularity clock ticks, that a minute-granularity one
  doesn't, that a debounced toast withholds itself and then appears.

## 0.17.0 — 2026-07-29

### Added
- **Closing a window no longer stops your shells.** Close one and it *detaches*:
  the shells keep running, and a tray icon (or *Window → Reattach Detached
  Session*) brings the window back with every pane on the same live process —
  nothing restarted, nothing replayed, a build that kept going picks up
  mid-line. The app stays running with no windows open for exactly as long as
  something is parked, and relaunching it reattaches too, which is the way back
  on desktops that give us no tray to put an icon in. **Quit** — from the tray
  menu or the app menu — is the one thing that ends them, and it says so.

  This is the tmux-server half of the analogy, and it is worth being precise
  about which half: tmux keeps sessions across days because its shells are
  children of a daemon that never died, not because anything is restored. Same
  here, with the same limit — an explicit Quit, a crash or a reboot takes the
  processes with it, and what survives that is the snapshot below.

  Settings → *Keep shells running when a window closes* turns it off, and then
  closing a window closes it for good.
- **Restore brings the screen back, not just the layout.** Each pane's screen and
  scrollback is serialized when the window closes and replayed on the next
  launch, under a dim `──── restored ────` rule with the new shell's prompt
  below it. The rule is there because the shell underneath genuinely is new —
  the one that printed everything above died with the app — and without a line
  saying so a restored pane reads as a live session you could Ctrl-C.

  This is what tmux-resurrect does with `@resurrect-capture-pane-contents`, and
  it composes with the resumable-session support already here: a pane that was
  running Claude Code comes back showing the transcript *and* with
  `claude --resume <id>` typed at the prompt under it.

  The screens live in a file the main process owns, not in localStorage. That
  matters for three reasons localStorage couldn't answer: it is synchronous, on the
  thread that draws the terminal; its quota is ~5MB for the *whole* origin, shared
  with settings, themes, favourites and markdown drafts; and it bills UTF-16 code
  units, so a "2MB" string could cost 4MB of that shared budget. On disk the write
  is off the renderer's thread, there is no shared quota, and the read can be
  asynchronous — which is *better* than what it replaced: boot fires the read and
  carries on, and each pane's replay is gated behind its own live output the way an
  adopted pane's already was. Measured cost to startup with a real 8-tab session and
  ~2MB of screens: **+34ms** (`npm run test:perf`).

- **The tab bar is the title bar.** The system title bar comes off and the window
  controls move into the tab bar, so the panes get the space back. macOS has always
  worked this way; Windows and Linux now do too. They hide in fullscreen, where
  there is no window to minimise and the OS has taken the chrome away anyway.

  Two mechanisms, because the platforms don't offer the same one: Windows hides the
  title bar while keeping the frame, so native snapping and edge-resizing are
  untouched. Linux has no equivalent, so the frame comes off entirely — and since a
  frameless window there depends on the compositor for resizing and snapping, and
  there are setups where that is worse than the decorations it replaced, Settings →
  *Tab bar replaces the title bar* turns it off. It applies to the next window: a
  frame can't be added to or taken off one that's already open.

- **Every window comes back, where it was.** Quitting with three windows open used
  to reopen one: the saved session was a single localStorage key, and every window
  shares one origin, so exactly one was nominated to write it and the rest were
  lost. It is now one entry per window, assembled by the main process — which also
  means each window returns to the size and position it had, and a window that was
  detached into the background is part of the saved session too (its shells died
  with the quit, but you hadn't finished with it).

  Nothing is nominated any more. Each window reports its own layout on the debounce
  it already used, so the ownership handoff — and the two bugs that came with it —
  is gone rather than fixed.

### Fixed
- **A resume command is only offered when it would actually work.** A recorded
  session id is a *remembered* fact, and by the time it is read back the session may
  be gone — Claude Code prunes old transcripts, a project directory moves, someone
  clears `~/.claude`. The restored pane offered `claude --resume <id>` anyway, and
  pressing Enter got you `No conversation found with session ID`. Directory matters
  too: transcripts are namespaced per directory, so a session that still exists is
  unresumable from the wrong one. Both are now checked before anything is written,
  and nothing is written when the answer is no — the pane already has its transcript
  replayed above the prompt, which is the part worth keeping.
- **The waiting-pane taskbar flash never fired.** The multi-window work replaced the
  `mainWindow` singleton with a set of windows and missed one call site, so every
  attention-badge update threw `mainWindow is not defined` — for the whole of
  0.16.0. Counts are now kept per window: the flash belongs to the window whose
  panes are waiting, and the dock badge (of which the OS has exactly one) is their
  total.
- **You can always get out.** Closing a window now detaches it, which left Linux
  and Windows with no keyboard route to *quit*: the menu bar is hidden,
  `Ctrl+Shift+Q` is already Close Tab, and on a desktop with no tray to put an
  icon in, closing parked the session and relaunching brought it back — with no
  way to end it. **Alt+F4** now quits. (Most window managers grab Alt+F4
  themselves and turn it into a close request, which the app answers by
  detaching; where that happens the tray's *Quit* is the route. macOS keeps native
  `⌘Q`.)
- **Shells could be left running with no way back.** A detaching window releases
  its PTYs before serializing its screens — the right order, so nothing printed
  in between is lost. But if the renderer never finished parking (it threw, or ran
  past the host's timeout), those shells survived the window while no parked
  session referenced them: alive, unreachable, and with nothing to reap them.
  They are now tracked until parking claims them, and killed if it never does.
- **Restored tabs and panes come back with their names.** A restored pane used to
  be handed the placeholder title, which the tab then adopted about 100ms after
  launch — so an automatically-titled tab reverted to "Terminal" and a pane
  renamed by `/rename` lost its name entirely. The name is now part of the
  snapshot, and the first title the new shell reports (`user@host: ~/dir`,
  emitted a beat after boot and derived from nothing you did) is swallowed rather
  than applied. Every title after that is a real event and still goes through.
- **Quitting could overwrite the saved session with a single blank tab.** Tearing
  a window down kills its shells while the renderer is still alive to see each
  one exit; a pane whose process exits closes itself, and closing the last one
  replaces it with a fresh empty terminal. The second of the two exit-time saves
  then wrote *that* as the session. The snapshot written on the way out is now
  final — nothing can write after it — while a minimize still checkpoints
  normally. Whether this bit you came down to how fast your shells died, which is
  why restore only "sometimes" worked.
- **The saved session stopped being written once the first window closed.**
  Ownership of the snapshot was claimed once per launch and never released, so
  after the owning window went away nothing wrote it again for the rest of the
  process's life. It is now handed to a window that is still open, and a window
  that was handed its tabs (a tear-off, or a reattached session) can own it too —
  writing the snapshot and restoring from it are separate questions, and
  conflating them was the bug.
- **A corrupt snapshot can no longer put an unchecked command at your prompt.**
  The resumable-session block in a saved snapshot was typed into a shell without
  ever being validated. Every field is now checked before it is read back.
## 0.16.0 — 2026-07-29

### Added
- **Multiple windows.** `⌘N` (`Ctrl+Shift+N`) opens another Specterm window,
  with its own tabs, splits and terminals. Windows are fully independent —
  closing one kills only its own shells — while theme, terminal font and pinned
  favourites stay in step across all of them the moment you change them
  anywhere. (Font *zoom* stays per-window, like a browser's.)
- **Tear a tab or a pane out into its own window.** Drag a tab — or any pane, by
  its title bar — past the edge of the window and let go. Drop it on another
  Specterm window and it moves in there; drop it anywhere else and it becomes a
  window of its own, opening where you released it. The shell comes along
  alive: the process is handed over rather than restarted, its scrollback is
  carried across, and anything it prints mid-move is buffered and replayed in
  order, so a running build doesn't lose a line. A full-screen program (vim,
  htop, Claude Code) redraws itself in the new window the same way it does on
  any terminal resize.
- **Panes that are waiting on you say so.** When Claude Code finishes a turn or
  stops to ask permission, a dot appears on its tab and on its pane's
  title-bar, and the dock/taskbar picks it up — so a session can run in another
  tab, or behind another window, without being checked on. The dot goes out the
  moment you focus the pane or type into it. A permission prompt is drawn in the
  accent colour and pulses; a finished turn is a quiet grey dot, because a
  screen full of finished sessions shouldn't blink at you.

  Settings → *Flag panes waiting on you* picks how it's found out. **"Detect
  it"** (the default) needs no setup: a Claude session that is working is never
  silent — it repaints a spinner several times a second — so a pane that was
  producing output steadily and has gone quiet is one that stopped for you. It
  reads timing only, never the screen, so nothing about it breaks when Claude
  rewords its footer. **"Let Claude say so"** is exact: it installs a
  `Notification` and a `Stop` hook into `~/.claude/settings.json`, each writing
  one escape sequence to the pane it runs in, which arrives instantly and can
  tell a permission prompt apart from a finished turn. The hooks touch nothing
  else in that file and can be removed from the same button; they need
  `/dev/tty`, so that mode is macOS/Linux only. **"Off"** watches nothing.

  A terminal bell flags a pane in either mode — it's what a program of any kind
  uses to ask to be looked at, so a `make` that ends with `\a` gets the same dot.

### Changed
- **A shell's output no longer round-trips through an array of numbers.** Every
  byte a terminal printed used to be boxed into a JS number, put in a plain
  array, and serialized element by element on its way to the renderer. It now
  crosses as bytes. This is the hottest path in the app — everything any shell
  prints goes through it — and it was the ceiling on how fast a pane could
  render a large `cat`, a verbose build, or a `git log`.
- **Session restore and the reopen-closed stack know about windows.** The saved
  session belongs to the window that restored it: it is the only one that writes
  it back, so a second window can't overwrite the snapshot with its own tabs, and
  opening one with `⌘N` gives you a plain terminal rather than a duplicate of
  everything already open. The closed-tab stack, by contrast, is deliberately
  shared — "reopen what I closed last" means the last thing closed anywhere —
  and is now read back from storage on every push and pop, so two windows can't
  drop each other's entries.

### Fixed
- **Windows: new panes and tabs inherit the directory again.** Windows has no
  `/proc` to read a shell's working directory from, so PowerShell is now asked to
  report it: both `pwsh` and the legacy `powershell.exe` get a prompt hook that
  emits `OSC 7`, the same sequence zsh and fish send by default and the renderer
  already understood. The `file:///C:/…` form it produces is normalized back to a
  real Windows path.
- **Terminal scroll position survives a tab switch.** Switching tabs moves the
  terminal element into a new container, which resets the DOM scrollbar to the
  top while xterm's own scroll position stays where it was — leaving the bar
  pinned at the top over correctly-rendered bottom content, and snapping to the
  top on the next scroll. The two are re-synced after the re-attach.

## 0.15.0 — 2026-07-27

### Added
- **Reopen what you closed.** **⌘⇧T** (`Ctrl+Shift+R` on Linux/Windows) brings
  back the last closed tab — or the last closed pane, whichever went more
  recently — and keeps walking back through the close order on repeated presses,
  25 deep and across restarts. A tab returns to the position it held; a pane
  returns to the tab it came from, or becomes a tab of its own if that tab is
  gone too. Panes come back with their layout, titles and working directories;
  the shells are new, since nothing that was running is restarted.
- **Reopen tabs on start.** The tabs, splits and directories you had open come
  back on the next launch (Settings → *Reopen tabs on start*, on by default). A
  renderer reload deliberately doesn't restore: the previous shells are still
  alive in that case, and restoring would spawn a second set beside them.
- **Restored panes remember Claude Code sessions.** A pane running Claude Code
  has its session identified while it runs, so the restored terminal comes back
  with `claude --resume <id>` ready at the prompt. Settings → *Resumable
  sessions* chooses between typing it (the default — a remembered session id may
  since have been deleted, so the command is left for you to confirm), running
  it, or ignoring it. The mechanism is generic: the history stores a provider,
  an id and a resume command, and Claude Code is simply the first provider.
  Detection is exact when Claude has a child process to read the session from,
  and falls back to the most recently active transcript for the pane's
  directory; Windows can't report a pane's processes at all, so panes there
  restore as plain shells.
- **An optional clock in the tab bar.** Off by default. The format is a token
  string rather than a locale preset — `HH:mm`, `ddd DD/MM HH:mm`, `h:mm a`,
  with `[bracketed]` literals — and Settings previews it as you type. It sits at
  the far end from the tabs, so it doesn't move as tabs open and close.

  It wakes only when the text it shows would change: once a minute for a format
  without seconds, aligned to the minute boundary rather than drifting off it,
  and once a second only if seconds are actually displayed. While the window is
  hidden it doesn't tick at all, resyncing when it comes back. Switched off,
  the component isn't mounted, so there is no timer at all.

### Changed
- **Renaming a tab is now `F2` on Linux/Windows** (macOS keeps `⌘R`), freeing
  `Ctrl+Shift+R` for reopen. `Ctrl+Shift+T` stays *new tab*, as in every other
  terminal — and bare `Ctrl+T` stays out of reach on purpose, since it's
  readline's transpose-chars. `F2` steps aside whenever a full-screen program
  owns the pane (it's on the alternate screen buffer), so it still reaches
  htop's Setup and mc's menu; it renames only at a shell prompt.

### Performance
The session history is built to cost nothing when it isn't doing anything:
- A pane's pty output path is untouched unless that specific pane owes a resume
  command. Output is the hottest path in the app — every echoed keystroke, every
  line of a build log — and a restore can only ever happen once, so it has no
  business being checked there for the life of the process.
- The "what was open" snapshot is serialized behind a debounce (a divider drag
  writes the store on every mousemove) and skipped entirely when the result is
  byte-identical to what's already stored, since `localStorage.setItem` is
  synchronous on the same thread that draws the terminal. With *Reopen tabs on
  start* off, no snapshot is ever built.
- Session detection walks the kernel's per-process child lists down from each
  shell rather than enumerating every process on the machine. The scan runs in
  the main process, which is also where the ptys live, and flooding libuv's
  (four-thread) pool there stalls terminal I/O app-wide. It also skips ticks
  while the window is hidden, and doesn't run at all with *Resumable sessions*
  set to "Ignore them".

## 0.14.0 — 2026-07-24

### Added
- **Splits and new tabs open where you already are.** A new pane inherits the
  working directory of the pane it was split from, instead of dropping you back
  at the configured startup path. The directory is read from the shell's own
  process (`/proc` on Linux, `lsof` on macOS), so it works without configuring
  your shell; when the shell sends `OSC 7` — zsh and fish do by default, and most
  prompt frameworks add it — that report is preferred, since it arrives the
  moment the directory changes and costs nothing. A report naming another host
  (an ssh session) is dropped rather than pointing a local pane at a path that
  only exists on the remote machine. Windows can't report a shell's live
  directory without a native call into the process, so inheritance there still
  falls back to the startup path.
- **Select & copy the input composer.** **⌘⇧A** (Ctrl+Shift+A on Linux/Windows)
  highlights just the Claude Code prompt box the cursor is in and copies the
  typed text, instead of a plain select-all grabbing the whole scrollback. At a
  bare shell prompt it falls back to the cursor's logical line. Bare `Ctrl+A`
  stays free for readline's "beginning of line", and `⌘A` for the markdown
  editor's own select-all.

### Fixed
- **Closing a pane or tab returns focus to where you came from.** Closing the
  active pane handed focus to the first leaf of the split tree, so splitting off
  a pane and closing it dropped you on the top-left pane rather than the one you
  were working in; closing a tab had the same shape one level up, picking the
  replacement by index. Both now keep a most-recently-used focus history and hand
  focus to the most recent survivor, falling back to the old position rule only
  when nothing was focused before.
- **`cd fav-N` on Windows lands in the favorite path again.** The expansion
  injects a PowerShell one-liner into the input line in a single burst, and
  ConPTY/PSReadLine strips the lone backslashes out of it — `C:\Users\x` reached
  `Set-Location` as `C:Usersx`, so the jump silently failed. The path is now
  emitted forward-slashed, which PowerShell accepts as a separator and which
  survives injection intact. Linux and macOS were never affected.
- **Same-origin reloads stay in the window.** `will-navigate` compared full URLs,
  so any same-origin navigation (a trailing slash, a hash change, the dev
  server's reload) counted as an external link and fired `openExternal` — which
  in development looped the default browser and stalled the renderer. It now
  compares origins, and only a genuinely different http(s) origin goes out.

## 0.13.0 — 2026-07-22

### Added
- **In-app updates.** A new **Updates** section at the bottom of Settings runs
  the whole cycle from one button: *Check for updates* → *New vX available* →
  a 0–100% download bar → *Restart Specterm?*. Specterm checks GitHub once on
  each cold start; every step after that is user-initiated — nothing downloads
  or installs behind your back. On Windows and Linux the install rides on
  electron-updater; on macOS, where the builds are unsigned, Specterm downloads
  the release itself, verifies it against the published sha512, and swaps the
  app in place only after the replacement is confirmed — so a failed or
  interrupted update can never leave you without a working app.

## 0.12.1 — 2026-07-17

### Fixed
- **Renaming and closing a tab work again.** The v0.12.0 drag-to-reorder
  captured the pointer on `pointerdown`, which made the browser retarget the
  follow-up `click`/`dblclick` to the tab itself — so the **×** button only
  re-selected the tab instead of closing it, and **double-clicking** a tab never
  opened the rename editor. Reorder now tracks the drag with window listeners
  and no pointer capture, leaving a plain click or double-click untouched.
- **End-to-end coverage for the tab bar.** New tests drive rename (double-click
  and the ⌘R / Ctrl+Shift+R shortcut, plus Enter-commit and Escape-cancel),
  closing via the × button, and drag-to-reorder — so this regression can't
  return silently.

## 0.12.0 — 2026-07-17

### Added
- **Window opacity.** A Settings slider makes the whole window translucent so
  the desktop shows through the terminal. Default 100% (opaque), floored at 30%
  so the window can never become invisible. Native on Windows/macOS; on Linux/X11
  it sets `_NET_WM_WINDOW_OPACITY` (via `xprop`) for a compositing WM to render,
  and no-ops cleanly where that isn't available.
- **Text & code viewer.** Any non-markdown file opens from the sidebar in a
  read-only, syntax-highlighted view with line numbers and find. Binaries are
  declined and oversized files capped, and the highlighter (highlight.js) is
  lazy-loaded — the terminal never pays for it until a file is opened.
- **Markdown editor.** Toggle the markdown pane (**Cmd+E**) between the rendered
  preview and a live-preview CodeMirror editor; **Cmd+S** saves back to disk,
  with a dirty indicator in between. CodeMirror is lazy-loaded on the first edit,
  so it stays out of the startup bundle. Unsaved edits auto-persist as a local
  draft, so they survive a tab move, a reload, or closing the app — and are never
  auto-written to the file itself.
- **Move a pane between tabs.** Drag a pane's title-bar onto another tab's chip
  to detach it into that tab — the live terminal (PTY and scrollback) rides
  along. The target chip highlights while the pane hovers it.
- **Open `.md` files from the OS.** Installed builds register as a Markdown
  handler, so *Open With → Specterm* (or double-click) opens a markdown file in a
  new tab. A single-instance lock forwards a second launch's file to the running
  window instead of opening a duplicate.
- **Inline tab rename and drag-to-reorder.** Double-click a tab to rename it in
  place (tmux-style: the name then sticks against shell-driven title updates
  until cleared), and drag tabs along the bar to reorder them.
- **Sidebar right-click menu.** The file tree gains a context menu, including
  **Reveal in Finder / Explorer / file manager** to jump from a path straight to
  the native OS file browser, and "open a terminal here".
- **Spatial pane focus.** **Alt+Arrow** moves focus to the pane visually adjacent
  in that direction (all four directions), rather than by tree order.

## 0.11.1 — 2026-07-15

### Fixed
- **The Linux `.deb` no longer aborts at launch on Ubuntu 23.10+/24.04** with
  "The SUID sandbox helper binary was found, but is not configured correctly".
  electron-builder's default postinst decides whether to give `chrome-sandbox`
  the setuid-root bit by probing user namespaces — but that probe runs as root
  at install time, and root can create user namespaces even where the kernel's
  AppArmor policy (`kernel.apparmor_restrict_unprivileged_userns=1`, default-on
  since 24.04) blocks them for the unprivileged user who actually runs the app.
  It therefore shipped `chrome-sandbox` non-setuid and the app crashed. The
  `.deb` now sets it setuid-root unconditionally — the universal fallback that
  works with or without user namespaces, exactly as Google Chrome's own `.deb`
  does — so the sandbox stays on.
- **The Linux AppImage no longer aborts on those same kernels.** An AppImage
  mounts its payload `nosuid`, so a setuid `chrome-sandbox` is impossible there;
  it depends entirely on user namespaces. When those are blocked, the AppImage
  now drops the renderer sandbox at startup so the terminal still launches,
  keeping it on everywhere the sandbox can actually work.

## 0.11.0 — 2026-07-13

### Added
- Settings moved from a modal into a sidebar, sharing its slot with the file
  tree (opening one evicts the other). Changes persist as you make them — there
  is no Save button; a toast confirms once your edits settle. Reach it with the
  gear or **Cmd+,** / **Ctrl+Shift+,**.
- The tab bar can sit in any of the window's four corners. Which edge it sits on
  (top/bottom) and which side its tabs and icons hug (left/right) are independent
  choices, picked from a 2x2 grid of miniatures in the new **Layout** settings
  group.
- Tab bar height (24–56px) and sidebar width (200–640px) are configurable. The
  sidebar is also resizable by dragging the strip between it and the panes;
  double-click to reset. Sidebar width now survives a restart (it never used to).
- The tab bar can auto-hide: the panes take the whole window and the bar slides
  off its edge, leaving a peek strip that brings it back when you reach for it.

### Changed
- The file sidebar's breadcrumb path now sits directly on top of the listing it
  labels, below the filter. The favourites strip takes the top of the sidebar,
  where jump targets belong.
- Base16 themes get their dividers back: `border` now derives from base02 rather
  than base01, which was indistinguishable from the chrome it was drawn against.

### Fixed
- **You can now copy from a pane running Claude Code** — or vim, htop, lazygit.
  Those programs turn on mouse tracking, and at that point xterm hands every
  button press to the program and switches its own selection off: the drag
  belongs to the app, so it never became a selection and there was nothing for
  the copy shortcut to read. Specterm now tells the two intents apart — a click
  still reaches the program (Claude keeps its clickable UI, hover and scroll),
  while a drag past 3px becomes a local selection you can copy. Holding Shift
  (xterm's own escape hatch) still works.
- Esc now closes the settings sidebar even while the terminal holds keyboard
  focus, which it usually does.
- The settings panel no longer probes every installed monospace font and builds
  the 325-scheme theme gallery on every app boot — it's mounted only while open.

## 0.10.0 — 2026-07-06

### Added
- Snapped divider resize — dragging a split handle now moves the whole
  continuous divider line it belongs to, so aligned dividers across stacked
  splits resize together (a full column widens, or a full row grows taller)
  instead of only the single pane boundary under the cursor. Works on both axes
  (side-by-side and stacked dividers). Hold **Alt** while dragging to fall back
  to the previous behaviour and resize just that one split independently.
- End-to-end coverage for both modes on both axes: a plain drag moving every
  aligned divider together, and an Alt-drag moving only the grabbed one.

### Changed
- Unified UI fade timing to `0.2s ease` across panes, tabs, split handles, and
  controls — including the opacity fade as focus moves between panels. The
  pane-focus fades run faster (`0.1s`) since switching panes is a constant
  action. (The drag-follow drop preview stays snappy at `0.08s`.)

### Fixed
- Copy/paste is now reliable. Copy (and paste) went through `navigator.clipboard`
  in the renderer, which Electron rejects when the window isn't focused and gates
  behind permissions — so copies silently failed to reach the OS clipboard (text
  pasted only inside the app, or not at all, including between panes). Clipboard
  text now goes through the Electron main process, which always hits the real OS
  clipboard. Native text fields (sidebar/settings) are unaffected — the app still
  yields to native editing there.
- Panes no longer stay blank after a WebGL context loss. Chromium force-kills the
  oldest of its ~16 WebGL contexts under memory pressure (typically the first
  pane, and often noticed after a relayout like toggling the sidebar or resizing
  panes); the terminal was then left with no renderer and sat blank until an
  unrelated redraw. It now re-establishes its renderer on the next frame. Both
  fixes ship with end-to-end regression coverage.

## 0.9.0 — 2026-07-04

### Added
- Windows partition navigation — the file sidebar can now cross into any drive.
  Going up past a drive root opens a "This PC" view listing every mounted volume
  (C:, D:, …); previously the tree was stuck on the drive the app runs from.
- Configurable default terminal path (Settings) — new terminals and the sidebar
  open here; blank uses the home directory. The sidebar reopens at the
  last-browsed folder, falling back to the configured path, then home.
- "Open terminal here" sidebar control — cd the active terminal into the folder
  currently browsed in the tree.
- Clickable breadcrumb path, Backspace / ← to go up a level, a graceful "can't
  read this folder" state, and Windows-aware `~` / backslash path display.
- Cross-platform end-to-end test suite (`npm run test:e2e`) that drives the real
  app against a throwaway profile.

### Fixed
- File-tree `cd` (favorites, the new "open terminal here", and `cd fav-N`) did
  nothing on Windows PowerShell: the command was submitted with `\n` and quoted
  for POSIX shells. It's now submitted with a carriage return and quoted/escaped
  per host shell (PowerShell `Set-Location` / `Test-Path`).
- `cd fav-N` expansion clears the typed line with backspaces instead of Ctrl-U
  (`\x15`), which PowerShell's PSReadLine ignores — so it works on Windows too.

## 0.8.2 — 2026-07-03

### Added
- `cd fav-N` expansion — typing `cd fav-1` (or any favorite index) at the shell
  prompt now expands to a real `cd` into the path pinned at that 1-based
  favorite, mirroring the sidebar-search `fav-N` token. A real directory named
  `fav-N` in the current folder wins: the shell tries it first
  (`cd fav-N 2>/dev/null || cd '<favpath>'`) and only falls back to the favorite
  path when that fails. Only plain-typed lines expand — arrows, history recall
  and tab-completion leave the line untouched

## 0.8.1 — 2026-07-02

### Fixed
- Splitting a pane, opening a tab, toggling the sidebar and refitting terminals
  on window resize all stopped working after the first pane teardown. The pane
  component's cleanup read `props.id`, a reactive getter that dereferences the
  backing split-tree leaf — already `null` once the pane is unmounting (e.g. a
  split replaces the leaf with a split subtree). The resulting
  `Cannot read properties of null (reading 'id')` threw inside Solid's disposal
  and poisoned the whole reactive render, freezing every subsequent update. The
  id is now captured once at mount, since a pane's id never changes for its
  lifetime

## 0.7.0 — 2026-06-30

### Added
- Color themes — pick from five built-ins (Tokyo Night, Catppuccin Mocha,
  Gruvbox Dark, Nord, Catppuccin Latte) in the Settings panel. The choice is
  persisted and recolors both the terminal and the whole app at once
- Theme gallery — browse and apply 325 bundled base16 schemes from Settings,
  with a name filter and color swatches. Bundled offline (no network needed);
  refresh with `node scripts/fetch-base16-schemes.mjs`
- base16 theme import — three ways to add your own: paste a scheme (YAML/JSON),
  open a `.yaml`/`.json` file, or drag a scheme file onto the window. Imported
  themes can be removed
- Light-theme support — the chrome now adapts to light palettes (Catppuccin
  Latte ships as the first light built-in)

### Changed
- The Tokyo Night palette is no longer hardcoded: the app chrome is driven by
  CSS variables on `:root` and the terminal palette comes from a single theme
  model (`src/lib/theme.ts`), so a theme change updates every surface in sync

## 0.6.1 — 2026-06-29

### Added
- Settings panel (⚙ icon, `⌘,` shortcut) with a customizable, persisted
  unfocused-pane opacity

### Fixed
- Fullscreen works again on Electron (it was calling the Tauri window API, which
  doesn't exist in the main build) — window controls now go through the backend
- Settings slider: dragging the handle is no longer cancelled on every move
  (rewriting `value` during the `input` event was killing the drag in Chromium)

### Changed
- Active pane has no border anymore — focus is signaled solely by dimming the
  others (Ghostty-style)

## 0.3.0 — 2026-06-26

### Added
- Drag-and-drop to reorder panes + a button to toggle the split orientation
- Per-pane title bars
- Windows support (native shell resolution in the Tauri backend)
- File tree with search, keyboard navigation and autocomplete
- macOS install scripts (`install:mac`)

### Fixed
- Terminals turning into a white screen when exceeding the WebGL context limit
  (they now fall back to the DOM renderer instead of freezing)
- Focus moves to the newly created pane on split
- Pane title (e.g. Claude's `/rename`) preserved across remounts
- Duplicate `mac` key in `package.json`

### Changed
- Unified `⌘B`: opens the sidebar + focuses search, or closes it
- Local shortcuts preserved; upstream split shortcuts (`⌘⇧S`, `⌘⇧↵`) not
  adopted (see `docs/decisao-atalhos.md`)
