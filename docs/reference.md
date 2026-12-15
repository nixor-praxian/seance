# Reference

Every command, the Alfred grammar, the state file and the environment variables. For the reasoning behind them, see [How it works](how-it-works.md).

## Contents

- [Layout commands](#layout-commands)
- [Colour and appearance](#colour-and-appearance)
- [Sessions](#sessions)
- [Watcher and setup](#watcher-and-setup)
- [Legacy commands](#legacy-commands)
- [Alfred palette](#alfred-palette)
- [State file](#state-file)
- [Environment variables](#environment-variables)

`seance <command> --help` prints the same information from the CLI itself. <!-- unverified: --help is built into commander, not defined in this repo -->

## Layout commands

| Command | What it does |
|---|---|
| `seance arrange` | Lay out every pane that isn't minimized, and paint. Repos you placed go to their display. Every other repo is spread over all your displays, where there's the most room, and goes back to the same display next time. Each display gets one grid of columns. |
| `seance arrange <grid>` | The same, with that grid (such as `3x2`) on every display for this run. Repos are still spread as usual. |
| `seance arrange <grid> --screen <n>` | The grid on display *n* only. The other displays get columns. |
| `seance arrange --in-place` | Tile each display, but move nothing between displays. Useful for a fourth or fifth display. |
| `seance arrange --save <name>` | Record which display each repo is on now, as a named arrangement. Moves nothing. |
| `seance arrange <name>` | Apply a saved arrangement for this run. |
| `seance place <repo> <grid> [--screen <n>]` | Keep the repo on a display, in that grid, from now on, and tile it there now. With `--screen` that display (remembered by UUID); without, the display it's already tied to, or the one it's on. |
| `seance place <repo> auto` | Forget the repo's grid. It stays on its display. |
| `seance unpin <repo>` | Forget the repo's display and grid. The next arrange spreads it with the rest. Moves nothing. |
| `seance organize [grid]` | The old name for `arrange`, kept so habits keep working. `organize auto` forgets every saved grid, then arranges. |
| `seance focus <repo>` | Raise and focus the repo's first live pane. |
| `seance back` | Put every app's windows back where they were on this display setup. Uses the layout remembered when the setup was last left (or, if it never was, the latest one). Windows on another Space, minimized or hidden are listed, not moved: bring them over and run it again. |
| `seance back --dry-run` | Print each move, and move nothing. |
| `seance back --save` | Remember the windows as they are now as this setup's layout. Without the watcher, this is the only way a layout gets remembered. |
| `seance back --notify` | Also post the result as a notification. The palette uses it. |
| `seance screens` | List displays: index, display ID, the first 8 characters of the UUID, size, position, and whether each is `main`, `primary` or `external`. |

A `<grid>` is `<cols>x<rows>`: `3x2` is three columns by two rows. A grid too small for the panes grows along its long side, so `5x1` with six panes becomes `6x1`, and one too big is trimmed to the panes.

A display index is the number `seance screens` prints, counting from 0. It can change between runs, so `place` stores the display's UUID instead.

**Placed repos and their displays.** A placed repo has its display to itself when you gave it a grid and it has the panes to fill it: `place mercury 4x1` with four mercury panes. Otherwise the other repos share the room it leaves. Two repos placed on one display share it, and neither keeps its grid there; `place` and `arrange` both say so. Give each placed repo its own display.

## Colour and appearance

| Command | What it does |
|---|---|
| `seance appearance <dark\|light\|auto>` | Pick the theme side for every repo, or follow macOS with `auto`. Repaints every open pane and sets Claude Code's own `theme` setting to match. |
| `seance min-width [px]` | Narrowest column `arrange` makes before wrapping to a new row (default 320). Lower it for more columns per display. With no argument, shows the value and how many columns each display gets. |
| `seance contrast [ratio\|off]` | Minimum contrast ratio every palette colour must reach against its background (default 4.5). With no argument, audits the registered pairs. `off` paints themes exactly as they ship. |
| `seance theme list-pairs` | List the theme pairs repos are coloured from. |
| `seance theme register <name> --dark <theme> --light <theme>` | Add or replace a pair. Theme names must match files in Ghostty's bundled themes folder. |
| `seance theme list` | List every theme Ghostty ships. Needs the `ghostty` CLI. |

To choose a repo's colours yourself, change `pair` in its `identity` entry in the state file.

## Sessions

| Command | What it does |
|---|---|
| `seance session save [name]` | Record each pane's repo, folder and Claude Code conversation ID. Default name `latest`. |
| `seance session restore [name]` | Open whatever from the snapshot isn't already open, inside the running Ghostty, then arrange. Defaults to `latest`, or the watcher's `auto` snapshot if you never saved. |
| `seance session restore --repo <repo>` | Restore one repo's panes only. |
| `seance session list` | List snapshots with their pane count, resumable conversations and save time. |
| `seance resume <repo> [id]` | Reopen one parked Claude Code conversation for a repo: the most recent one not already open, unless you give its ID. |

## Watcher and setup

| Command | What it does |
|---|---|
| `seance watch` | Run the watcher in the foreground. `--interval <ms>` sets the poll interval (default 2000). |
| `seance watch --install` | Install or reinstall the launchd agent `com.seance.watcher` and start it. Refuses to run from a temporary checkout. |
| `seance watch --uninstall` | Stop and remove the agent. |
| `seance reflow [always\|new\|off]` | What the watcher does when displays change. `off` (default) never moves a window; `seance back` puts a display setup's windows back when you ask. `new` lays out only arrangements it hasn't seen. `always` lays out on every change that adds or moves a display. No mode lays out when a display is removed. No argument prints the setting. |
| `seance panel` | Open the Alfred panel (Alfred 6): every display to scale with each pane in its repo's colour. Click a pane to focus it. Arrange, apply a saved arrangement, unpin a repo or set the column widths from its controls. `panel render`, `panel do <command>` and `panel click <url>` are what the panel calls; they print Alfred UI JSON actions. |
| `seance alfred install` | Install the Alfred workflow (palette and panel), with your current Node on its `PATH`, and reload it. Re-run it after moving your Node install. |
| `seance cheatsheet [--alfred]` | Print the cheatsheet, or open it in Alfred. |
| `seance json query "<q>"` | The palette's results as Alfred Script Filter JSON. Shows what the palette offers for a query, without Alfred. |
| `seance where` | Print the path of the state file. |

## Legacy commands

The 1.x commands still work: `group`, `grid`, `summon`, `gather`, `windows`, `init`, `save`, `restore`, `theme set`, `theme apply`, `background` and `use`. They store window references, which break when a shell exits and can end up pointing at another repo's window. Use `arrange`, `place` and `session` instead. Removal is planned.

## Alfred palette

| Type | Result | Enter does |
|---|---|---|
| `s` | The full menu | |
| `s back` | Put windows back | Same as `seance back`, with the result as a notification |
| `s panel` | Panel | Open the panel (Alfred 6) |
| `s arrange` | Arrange, plus each saved arrangement | Arrange |
| `s arrange <name>` | Arrange *name* | Apply that arrangement |
| `s arrange save <name>` | Save arrangement *name* | Record the current split, moving nothing |
| `s arrange 3x2`, `s arrange 3x2 1` | Arrange 3x2, on display 1 | Arrange with that grid this run, everywhere or on that display |
| `s org`, `s org 3x2` | The same as `s arrange` | The old name still works |
| `s place myapp` | Place myapp auto | Re-tile myapp on its display in columns, forgetting its grid |
| `s myapp` | Focus myapp, Restore myapp, Resume myapp with each conversation's title | Focus, restore or resume |
| `s myapp 3x2 1` | Place myapp 3x2 on display 1 | Same as `seance place` |
| `s myapp auto` | Place myapp auto | Forget its grid, keep its display |
| `s unpin` | Unpin each placed repo | Forget its display and grid |
| `s dark`, `s light` | Appearance | Switch and repaint |
| `s save` | Save session | Snapshot as `latest` |
| `s restore` | Restore latest | Respawn what's missing |
| `s help` | Cheatsheet | Open it in Alfred |

Repo names match by prefix. A leading `arrange`, `place` or `org` narrows the rest of the query instead of being matched as a repo name.

## State file

Everything seance remembers is in `~/.config/seance/state.json` (`seance where` prints the path). It's safe to edit by hand: every command reads it fresh.

```text
~/.config/seance/
├── state.json      rules, colours, saved arrangements and sessions
├── windows.json    where every app's windows were, per display setup (seance back)
├── watcher.log     the watcher's output, if installed
└── saves/          scripts written by the legacy save command
```

The fields you're most likely to touch:

```json
{
  "identity": {
    "myapp": { "pair": "Rose Pine", "tint": 210 },
    "infra": { "pair": "Gruvbox Material", "bg": { "dark": "#2e4636", "light": "#eef4e8" }, "pinned": true }
  },
  "placement": [
    { "repo": "myapp", "role": "external.left", "display": "<display UUID>", "grid": { "cols": 2, "rows": 2 } },
    { "repo": "*", "role": "main" }
  ],
  "arrangements": { "desk": [{ "repo": "myapp", "role": "external.left" }] },
  "autoPlacement": { "docs": "external.right" },
  "layout": { "minPaneWidth": 320, "maxPaneWidth": 960, "minPaneHeight": 440 },
  "appearance": "dark",
  "minContrast": 4.5,
  "reflowMode": "off"
}
```

- `identity`: each repo's theme pair, background tint (a hue in degrees, or `null` when its theme already stands out) and optional fixed background (`bg`). Written once per repo. `pinned: true` makes a repo keep its unshaded colour when another open repo shares its pair.
- `placement`: what `place` wrote, one rule per placed repo. `display` is the display's UUID; while that display is unplugged the rule waits and the repo is spread with the rest. `role` (`main`, `external.left`, `external.right`) is used when there is no `display`. The `*` rule is an old default that nothing reads any more.
- `arrangements`: named sets of rules, applied only when you name one.
- `autoPlacement` and `setupPlacement`: where `arrange` put each unplaced repo last time (per display setup), so repos don't hop between displays. Delete them for a fresh balance.
- `layout`: pane sizes in points. `minPaneWidth` (default 320) is the narrowest column, `maxPaneWidth` (default 960) the widest, and `minPaneHeight` (default 440, never lower) the shortest row.

## Environment variables

| Name | Required | Default | Purpose |
|---|---|---|---|
| `SEANCE_HOME` | No | `~/.config/seance` | Where seance keeps its state. The tests point it at a temporary folder. |
| `CLAUDE_CONFIG_DIR` | No | `~/.claude` | Where `seance appearance` and the watcher find Claude Code's `settings.json`. |
