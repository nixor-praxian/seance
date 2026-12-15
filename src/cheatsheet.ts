export const CHEATSHEET = `# seance

Your panes, sorted by repo and painted in each repo's colours. One command lays them out: \`arrange\`.

## How layout works

- **\`place\` sets the exceptions.** \`seance place myapp 3x2 --screen 1\` keeps myapp on display 1, in a 3x2, from now on.
- **\`arrange\` does everything else.** Placed repos go to their display. Every other repo is spread over all your displays, where it fits best, and goes back to the same display next time. Each display gets columns.
- **A placed repo has its display to itself** when you gave it a grid and it has the panes to fill it. Otherwise the other repos share the room it leaves.
- **Give each placed repo its own display.** Two placed on one display share it, and neither keeps its grid. \`place\` and \`arrange\` both warn when that happens.

## Everyday

- \`seance arrange\`: lay out every pane that isn't minimized, and paint.
- \`seance arrange 3x2\`: the same, with a 3x2 on every display for this run. \`--screen n\` uses it on one display only.
- \`seance arrange --in-place\`: tile each display without moving anything between displays.
- \`seance arrange --save <name>\` records which display each repo is on, moving nothing. \`seance arrange <name>\` puts that back.
- \`seance place <repo> <NxM> --screen n\`: keep that repo on display n in that grid, and tile it there now. Without \`--screen\` it stays on the display it's tied to, or the one it's on.
- \`seance place <repo> auto\`: forget its grid, keep its display.
- \`seance unpin <repo>\`: forget its display and grid. The next arrange spreads it with the rest.
- \`seance organize\`: the old name for \`arrange\`. \`organize auto\` forgets every saved grid, then arranges.
- \`seance back\`: a display dropped out and macOS piled everything onto the screens left? This puts every app's windows back where they were. The watcher remembers each display setup's layout on its own. \`--dry-run\` shows the moves, \`--save\` remembers the layout as it is now.
- \`seance panel\`: the Alfred panel. Every display to scale, every pane in its repo's colour. Click one to focus it. Arrange, saved arrangements, unpin and column widths are buttons there.
- \`seance focus <repo>\`: raise and focus that repo's first pane.
- \`seance appearance dark|light|auto\`: pin light or dark (or follow macOS), and repaint everything.
- \`seance reflow always|new|off\`: what the watcher does when you plug a display in. \`off\` (default) never moves a window; \`new\` lays out only display setups it hasn't laid out before; \`always\` every time.
- \`seance screens\`: list displays with the index \`--screen\` uses. The index can change; seance remembers displays by UUID.

## Sessions

- \`seance session save [name]\`: snapshot each pane as (repo, folder, Claude conversation). Default name \`latest\`.
- \`seance session restore [name] [--repo <r>]\`: open what's missing, skip what's already open, then arrange. Falls back to the watcher's rolling \`auto\` snapshot.
- \`seance session list\`: saved sessions with pane counts and age.
- \`seance resume <repo> [uuid]\`: bring back one parked Claude conversation (the most recent if no uuid).

## Alfred palette: type \`s \`

- \`s arrange\`: Arrange, plus every saved arrangement. \`s arrange save weekend\` saves the current split.
- \`s arrange 3x2\`, \`s arrange 3x2 1\`: arrange with that grid, everywhere or on display 1. \`s org\` still works and means the same.
- \`s myapp\`: focus myapp, plus that repo's restores and resumable conversations by title.
- \`s myapp 3x2 1\`: place myapp in a 3x2 on display 1. Repos prefix-match, so \`s mya 3x2 1\` works.
- \`s myapp auto\`: forget myapp's grid, keep its display.
- \`s unpin\`: forget a repo's display and grid.
- \`s back\`: put every app's windows back where they were before a display dropped out.
- \`s panel\`: the panel (Alfred 6). Panes it can't draw (minimized, buried, on another Space) are listed under the map.
- \`s dark\`: appearance dark.
- \`s save\` / \`s restore\`: snapshot the workspace / open what's missing.
- \`s help\` (or \`s cheatsheet\`): this page.

A leading \`arrange\`, \`place\` or \`org\` narrows the rest of the query, so \`s place mya\` finds the repo. Results come from the live panes on each keystroke; the brief "Summoning…" is \`ps\` and \`lsof\` running.

## The watcher

\`seance watch --install\` writes a launchd agent and starts it. Every 2 seconds it paints new panes in their repo's colours. It never moves a window. Once a minute it remembers where every app's windows are on each display setup, and when you plug in or unplug a display it keeps that layout aside, so \`seance back\` puts the setup back the way it was.

To have it lay out display setups itself: \`seance reflow new\` lays out a setup it hasn't seen before, once, after the displays settle (macOS goes through several steps while it brings a display up); \`seance reflow always\` lays out every new arrangement. It never moves a minimized pane.

Log: \`~/.config/seance/watcher.log\`. Remove with \`seance watch --uninstall\`. It runs the built CLI, so run \`npm run build\` after changing the source, then \`seance watch --install\` to restart it.

## How it decides

**1. Which repo.** \`ps\` finds every Ghostty shell, \`lsof\` reads its folder, and the repo is the git repo that folder is in. Found fresh on every run, never stored.

**2. Where.** Your \`place\` rules first, then balancing: each unplaced repo goes to the display with the most free room, biggest repo first, and stays where it was last time unless another display is clearly emptier. That memory is kept per display setup.

**3. What shape.** One grid per display, columns first: one column per pane while each column stays at least \`minPaneWidth\` wide (320, \`seance min-width <px>\`), then a second row, with the rows balanced (5 panes where 4 columns fit become 3 + 2). A column is never wider than \`maxPaneWidth\` (960, \`seance max-width <px|off>\`), so a lone pane gets a centred column. A placed repo's grid wins when it has the display to itself; a grid you name for the run wins over both.

**4. Paint.** Each repo keeps a theme pair and a background tint for life, written to each pane's terminal directly, so five repos sit side by side in five palettes.

## When it misbehaves

- **A repo landed on the wrong display:** \`s unpin\` in Alfred lists every placed repo, including ones you placed long ago and forgot. Also look for the "share it" warning in \`arrange\`'s output.
- **Plugging in a display rearranged everything:** macOS moves windows when the displays change. \`seance back\` puts this setup's windows back the way they were. If seance did it, \`seance reflow\` is set to \`new\` or \`always\`; \`seance reflow off\` stops it.
- **Windows don't move:** grant Accessibility to the app you run seance from: System Settings > Privacy & Security > Accessibility.
- **The Alfred keyword does nothing:** re-run \`seance alfred install\`. Alfred runs scripts in a bare environment, and the install points it at a launcher that finds node itself.
- **Every repo shows up as \`home\`:** \`lsof\` couldn't read the folder (a sandboxed process). Those panes are still laid out, under that name.
- **A pane disappeared:** it's on another macOS Space, where Accessibility can't see it. Bring it over with Mission Control, then arrange. It still gets painted.
- **Terminal text is invisible:** Claude Code draws with its own theme, so a light terminal under a dark Claude theme is light on light. \`seance appearance dark\` (or light) sets both.

## State

\`~/.config/seance/state.json\` holds colours, \`place\` rules, saved arrangements, layout settings and appearance. It's hand-editable and read fresh on every run. \`~/.config/seance/windows.json\` holds every app's window positions per display setup, for \`seance back\`.
`;
