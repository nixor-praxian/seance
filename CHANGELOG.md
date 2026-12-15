# Changelog

Everything that's changed in seance, newest first. The long version of each
release lives in [`docs/releases/`](docs/releases/).

## 2.8.1 (15 Dec 2026)

The watcher no longer moves windows on its own.

- Opening a pane no longer re-tiles the display it opens on. It used to
  move every pane there to make room, five seconds after the new one
  appeared. Now the new pane stays where Ghostty put it, in its repo's
  colours.
- Plugging in or unplugging a display no longer triggers a layout either.
  The watcher still remembers each display setup's windows, so
  `seance back` puts a setup back the way it was whenever you ask.
- `seance reflow new` or `seance reflow always` turns layouts on display
  changes back on. New panes are never re-tiled, whatever the setting.

**Action:** restart the watcher with `seance watch --install`. If you set
`seance reflow new` or `always` yourself, that setting stays.

## 2.8.0 (8 Dec 2026)

One layout command: `organize` is now another name for `arrange`.

- `arrange` is the one way to lay out panes. `organize` still works and
  does exactly the same thing. It no longer sends every repo you haven't
  placed to the main display, which left other displays empty.
- The watcher, `session restore` and `resume` use `arrange` too, so a new
  display setup spreads your repos over every screen.
- A placed repo keeps its display to itself only when it fills the grid
  you gave it. Otherwise the other repos use the room it leaves, instead
  of squeezing onto whichever displays have nothing placed.
- `place` and `arrange` warn when two repos are placed on one display:
  they share it, and neither keeps its grid.
- `place <repo> auto` forgets the grid and keeps the display. It used to
  tie the repo to the main display, and the next arrange moved it there.
- `arrange 3x2` names a grid for one run (`--screen n` for one display).
  `organize --pin` is gone; `place` is how a grid is kept.
- `seance back` retries windows that didn't fully land, so one run is
  enough.

**Action:** restart the watcher with `seance watch --install`.

## 2.7.0 (8 Dec 2026)

Put every app's windows back after a display drops out.

- `seance back` (or `s back` in Alfred) puts every app's windows back
  where they were on this display setup: browsers, editors, Finder,
  Ghostty, all of them.
- Nothing to save first. The watcher remembers each display setup's
  layout once a minute, from the helper it already runs, and keeps it
  aside when the setup is left. So the pile-up after a reconnect never
  overwrites the layout you had.
- Windows it can't reach (on another Space, minimized, hidden) are listed
  instead of skipped silently. `--dry-run` shows the moves; `--save`
  remembers the layout as it is now.
- The watcher now notices a display being moved, not just added or
  removed, without waiting for its five-minute safety read.

**Action:** restart the watcher with `seance watch --install`.

[Full notes](docs/releases/2.7.0.md)

## 2.6.0 (4 Dec 2026)

A panel in Alfred 6 that shows every display and every pane, and reading
windows is 30 to 50 times faster.

- `s panel` (or `seance panel`) opens a panel inside Alfred: every display
  drawn to scale where macOS has it, each pane in its repo's colour. Click a
  pane to jump to it.
- Panes it can't draw are listed under the map, grouped by why: minimized,
  buried under other windows, or on another Space or in a tab. Click those
  too.
- Arrange, Organize, apply a saved arrangement, unpin a repo, and pick the
  narrowest and widest column, all from buttons. Changing a width
  re-arranges straight away.
- seance used to read Ghostty's windows one at a time through
  Accessibility, and with busy panes that took about 17 s for 18 windows.
  It now reads them all in one go, in about 0.4 s. `arrange` and `organize`
  read windows the same way, so they get faster too.

**Action:** re-run `seance alfred install`. The panel needs Alfred 6; the
palette still works on Alfred 5.5.

[Full notes](docs/releases/2.6.0.md)

## 2.5.0 (3 Dec 2026)

Each display setup keeps its own layout, and new panes find their place on
their own.

- `arrange` remembers where each repo went, separately for every display
  setup it has seen (up to 16). Unplug, work elsewhere, plug back in, and
  the next `arrange` starts from that setup's own layout instead of the
  last one you used anywhere.
- A repo tied to a display only counts as tied while that display is
  connected. Before, it took over whichever screen held the same role in
  the other setup, and kept the whole screen.
- Open a new pane and the watcher puts it with its repo about 5 seconds
  later. Only that display is re-tiled, and focus goes back to the pane you
  were in. If placing it would move a different repo, it leaves things
  alone and says so in the watcher log.

**Action:** restart the watcher, then run `seance arrange` once in each
setup so it has something to remember. `seance reflow off` also turns off
new-pane placement.

[Full notes](docs/releases/2.5.0.md)

## 2.4.0 (3 Dec 2026)

Panes default to tall, readable columns, and a repo's screen tie can be
removed.

- Six panes on a 1920px display are now six columns, not a 3x2 of short,
  wide panes. A second row starts only once a column would be narrower than
  320px (was 384). If you never changed `seance min-width`, you get the new
  default automatically.
- Columns stop at 960px, about 118 text columns at the default font. A lone
  pane gets a centred column instead of the whole display. Change it with
  `seance max-width <px>`, or `seance max-width off` to fill as before.
- New `seance unpin <repo>`, and `s unpin` in Alfred: drops a repo's screen
  tie and grid so `arrange` places it with the rest. Before, nothing removed
  a tie, and a tied repo could keep a whole display to itself.
- `arrange --save` names displays beyond main, left and right as `display
  <n>` instead of calling them `main`. What it saved was already right; only
  the message was wrong.

**Action:** restart the watcher, then run `seance arrange`.

[Full notes](docs/releases/2.4.0.md)

## 2.3.7 (3 Dec 2026)

Tiled panes no longer come out at half their column's width.

- When Ghostty rounded a window a little past its cell, seance asked for a
  smaller size. It measured that overshoot before Ghostty had finished
  resizing, so it often saw the window's old size, backed off too far and
  left the pane at exactly half its column with an empty strip beside it.
- seance now waits for the resize to finish before measuring, and a retry
  never shrinks a window by more than a fifth.

**Action:** restart the watcher (`launchctl kickstart -k
gui/$(id -u)/com.seance.watcher`), then run `seance arrange` to re-tile.

[Full notes](docs/releases/2.3.7.md)

## 2.3.6 (26 Nov 2026)

The watcher no longer slowly exhausts WindowServer.

- To notice display changes, the watcher started a new `osascript` about
  every 2.4 seconds. Each one leaks a couple of WindowServer Mach ports.
  After about a week WindowServer ran out and macOS killed it, which logs
  you out.
- It now keeps one long-lived helper that reports display changes, and
  starts no other WindowServer clients in normal use.
- New hourly line in the watcher log: `osascript` runs, failures, average
  time, and whether the display helper is up.

**Action:** restart the watcher (`launchctl kickstart -k
gui/$(id -u)/com.seance.watcher`).

[Full notes](docs/releases/2.3.6.md)

## 2.3.5 (16 Nov 2026)

Pane titles no longer get stuck on `⎈seance-read:…`.

- To find a pane's window, seance briefly puts a marker in its title and
  puts the real title back afterwards. If the window read failed, the title
  was never put back, so idle panes kept showing `⎈seance-read:…` (or
  `⎈seance:…`) instead of their repo.
- The title is now restored whether the read works or not. This applies to
  `arrange`, `organize`, `focus`, `windows --probe` and the watcher.
- The usual way to hit this: the watcher runs under a new Node that macOS
  hasn't been given Accessibility permission for yet.

**Action:** if your titles are stuck, run `seance windows --probe` once to
relabel them. If the watcher log shows "not allowed assistive access", allow
the Node binary it runs under in System Settings (Accessibility), then
restart the watcher.

[Full notes](docs/releases/2.3.5.md)

## 2.3.4 (9 Nov 2026)

`arrange` fills each display with columns, and a repo's saved grid stays on its own display.

- Every pane on a display now goes into one grid: one column per pane, until
  another column would drop below the minimum readable width. Then it wraps to
  a second row, with the rows balanced (5 panes where 4 fit become 3 + 2).
- Before, each repo got its own block of the screen, so one repo could end up
  with full-height columns and the next with a half-height row.
- A grid saved with `place` only applies on the display it was saved for. With
  that display unplugged, the repo gets the normal column layout instead of a
  squeezed copy of its external shape.
- `organize 5x1` with six panes no longer fails. A grid too small for the
  panes grows along its long side, so you get `6x1`. `place` grows the same
  way, from Alfred or the terminal.
- A shell in a background tab no longer gets a column of its own. It used to,
  and that column stayed empty. `arrange` and `organize` now skip it and say so.
- New `seance min-width <px>` sets the narrowest column before seance wraps to
  a new row (default 384). Lower it to get more columns per display.

[Full notes](docs/releases/2.3.4.md)

## 2.3.3 (28 Oct 2026)

The Alfred palette and the watcher survive a Node upgrade.

- Both used to record the exact Node binary they were installed with. When nvm
  upgraded Node it deleted that binary, so `s` in Alfred fell through to plain
  file search, and the watcher would fail to start at the next login.
- They now go through a small launcher, `bin/seance`, that picks the newest
  nvm Node (or Homebrew's) each time it runs.
- A new Node is a new binary to macOS, so after an upgrade it may ask once
  again for Accessibility permission before the watcher can move windows.

**Action:** run `seance alfred install` and `seance watch --install` once.

[Full notes](docs/releases/2.3.3.md)

## 2.3.2 (12 Oct 2026)

`arrange` stops stacking panes on top of each other on external displays.

- Every external draws its own menu bar, but macOS only tells apps about the
  one on the main display. seance was tiling the full height of each external,
  so the top row slid 24px under the row below and hid its title bar. It now
  finds each menu bar and tiles under it.
- When Ghostty rounds a pane up past its tile (it sizes windows in whole
  character cells), seance asks again for a smaller size until it fits,
  instead of shoving the pane up over its neighbour. On a 3x2 grid that took
  the overlap from 87px to none.

Restart the watcher (`seance watch --install`) to pick it up.

## 2.3.1 (7 Oct 2026)

`seance appearance light` now repaints your panes on the spot. It used to set
the new appearance and then repaint only the old 1.x groups, so your repos kept
their dark colours until the watcher came round or you ran `arrange`.

The watcher's rolling `auto` snapshot now really runs every five minutes. It
counted loop passes instead of time, and each pass shells out to `ps`, `lsof`
and `osascript` on top of its two-second sleep, so "five minutes" stretched to
however long 150 passes took.

Restart the watcher (`seance watch --install`) to pick it up.

## 2.3.0 (7 Oct 2026)

Repos keep their colour now. A busy pane could flip colour over and over,
because seance was asking the wrong process where the pane lived: usually some
short-lived child of Claude Code that had already exited by the time anyone
checked. It now asks the shell, which doesn't wander off mid-question.

Colours are also handed out once and kept, so a repo looks the same next month
as it does today. And each repo gets its own background tint, because it turns
out most dark themes are the same dark grey wearing different accents.

`arrange` finally uses every screen when externals are stacked in a grid,
instead of piling panes onto one. `place --screen` pins a repo to that exact display, even a
fifth one. Replugging a dock no longer crams everything onto whichever two
screens woke up first. New `arrange --in-place` tiles each display without
moving panes between them. And `seance --version` has stopped claiming to be
0.0.1.

Restart the watcher (`seance watch --install`) to pick it up.
[Full notes](docs/releases/2.3.0.md)

## 2.2.6 (30 Aug 2026)

`arrange` could report every pane placed while one sat untouched across two
tiles. seance now checks where each window actually landed and tries again if
it missed. Windows that Ghostty grows past their tile get nudged back onto
their own screen instead of hanging off the bottom onto the next one.
Throwaway git worktrees no longer get a colour of their own.
[Full notes](docs/releases/2.2.6.md)

## 2.2.5 (29 Aug 2026)

seance could reassign a repo's colour on every watcher pass, forever, writing
the state file each time. It stops now, and when two repos want the same theme,
whoever had it first keeps it.
[Full notes](docs/releases/2.2.5.md)

## 2.2.4 (29 Aug 2026)

A DisplayLink monitor gets a brand-new ID every time it's plugged in, so seance
thought every replug was a stranger. Displays are now recognised by UUID, the
same way macOS remembers them. Also new: seance ships a [Claude Code
skill](skills/), so Claude can drive it for you.
[Full notes](docs/releases/2.2.4.md)

## 2.2.3 (29 Aug 2026)

Come back to a familiar desk and macOS puts every window back exactly where it
was. seance used to undo that with a fresh layout. It now leaves an
arrangement alone once it has laid it out. `seance reflow` gains a third
setting: `new` (the default), `always` or `off`, and `on` still means `new`.
The Alfred palette also got smarter about grids and stopped failing silently.
[Full notes](docs/releases/2.2.3.md)

## 2.2.2 (28 Aug 2026)

Plugging in one display used to trigger three full re-tiles in a row. The
watcher now waits for the screens to settle and tiles once. If you'd rather it
never touched your windows on a display change, `seance reflow off`.
[Full notes](docs/releases/2.2.2.md)

## 2.2.1 (28 Aug 2026)

Minimized panes stay minimized. Plugging in a display used to drag every one
of them back out of the Dock.
[Full notes](docs/releases/2.2.1.md)

This release also carried a month of features that had shipped without a
version number of their own:

- `seance arrange`, which picks the grid and the screen split for you.
- Light mode you can actually read. Every palette goes through a contrast
  check (`seance contrast`, 4.5:1 by default), and Claude Code's own theme now
  follows `seance appearance`.
- A cheatsheet inside Alfred (`s help`), and `seance organize 3x2 --pin` for
  when you know exactly the shape you want.

## 2.2.0 (29 Jul 2026)

Bring back just one repo with `session restore --repo`. `seance resume <repo>`
reopens a parked Claude conversation, and the palette lists them by title. A
rolling auto-snapshot means there's always something to restore.

## 2.1.0 (27 Jul 2026)

Workspaces survive a reboot. `session save` remembers which Claude
conversation was running in each pane, and `session restore` brings them back.

## 2.0.0 (27 Jul 2026)

seance stops asking you to register windows and starts looking at them.
`organize` tiles every pane by repo across your displays, `place` remembers
which repo goes on which screen, the Alfred palette lives behind `s`, and a
watcher re-tiles and repaints when displays come and go. Also the first public
release.

## Before 2.0 (May to July 2026)

Named groups, grids, per-window themes, save and restore, multi-display
support, `gather` and per-group backgrounds. The git history has the details.
