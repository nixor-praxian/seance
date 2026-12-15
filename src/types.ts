export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GridSpec {
  cols: number;
  rows: number;
}

export interface CustomColumnsSpec {
  cols: number[];
  rows?: number;
}

export type LayoutSpec = GridSpec | CustomColumnsSpec;

export interface WindowRef {
  windowId: string;
  title?: string;
  /**
   * Controlling TTY path (e.g. /dev/ttys002) captured at `group add` time.
   * Used at tile time to brand the window with a unique title sentinel via OSC 2,
   * which is then matched in System Events. Without this, AX window targeting
   * is ambiguous (Ghostty's `id` is a tab-group id System Events can't see).
   */
  ttyPath?: string;
  /** 1-indexed grid slot. slot 1 = top-left, then row-major. */
  slot?: number;
  /** Working directory captured at `group add` time. Used by `seance save`. */
  cwd?: string;
}

export interface Group {
  name: string;
  windows: WindowRef[];
  themeName?: string;
  /**
   * Background color override painted on top of the theme. Either a single
   * color (e.g. "#2e4636") used in both appearances, or an appearance-aware
   * pair resolved like the theme itself.
   */
  background?: string | { dark: string; light: string };
  lastLayout?: LayoutSpec;
  /**
   * Target display as a CGDirectDisplayID. Kept for state written before
   * `displayUuid` existed, and refreshed whenever a group is retargeted — but
   * it does not survive a reconnect (see ScreenInfo.displayId), so
   * `displayUuid` wins when both are present. Absent = main display.
   */
  displayId?: number;
  /**
   * Target display as its stable UUID. Unlike displayId this survives a
   * reconnect, including DisplayLink displays, whose ids are reissued every
   * time their userspace agent restarts.
   */
  displayUuid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectConfig {
  name: string;
  themeName?: string;
  defaultLayout?: LayoutSpec;
}

export interface ThemePair {
  light: string;
  dark: string;
}

export interface SeanceState {
  version: 1;
  groups: Record<string, Group>;
  projects: Record<string, ProjectConfig>;
  themes: Record<string, ThemePair>;
  /**
   * seance 2.0 policy (see docs/vision.md): the only state that should
   * persist long-term. Repo identity, placement rules on display roles,
   * and layout parameters — never TTYs, display ids, or coordinates.
   */
  identity?: Record<string, import("./policy.js").IdentityEntry>;
  placement?: import("./policy.js").PlacementRule[];
  /**
   * Named placement rule sets applied by `seance arrange <name>`. `placement`
   * is the unnamed default; the shape is identical, so no adapter is needed.
   */
  arrangements?: Record<string, import("./policy.js").PlacementRule[]>;
  /**
   * Which display `arrange` last sent each unpinned repo to, so a repo doesn't
   * hop screens between runs. Derived, never authored; `organize` never reads it.
   * A role is policy (recomputed from live geometry), not a binding.
   */
  autoPlacement?: Record<string, string>;
  /**
   * `autoPlacement` remembered per display setup, keyed by the screen
   * signature (each display's UUID and full frame). Going back to a setup
   * starts from its own memory; an unseen setup starts from `autoPlacement`.
   */
  setupPlacement?: Record<string, Record<string, string>>;
  layout?: { minPaneWidth: number; minPaneHeight?: number; maxPaneWidth?: number };
  /** Saved workspace recipes (Phase 4): repo/cwd/resume-uuid sets, no window refs. */
  sessions?: Record<string, import("./sessions.js").SessionSnapshot>;
  /** Last group that was used / arranged / themed. Drives default-group lookups. */
  activeGroup?: string;
  /**
   * Force theme resolution to a fixed appearance, overriding macOS. Absent =
   * follow the system. `seance appearance` also points Claude Code's own theme
   * at this, since Claude Code paints its non-plain text from a fixed palette
   * of its own that the terminal's colors do not reach.
   */
  appearance?: "dark" | "light";
  /**
   * Minimum WCAG contrast every palette slot must clear against the background
   * it is painted on. Absent = DEFAULT_MIN_CONTRAST. 0 disables the guard.
   */
  minContrast?: number;
  /**
   * How the watcher reacts when the display set changes. Absent = "off": it
   * never moves a window on its own, and `seance back` restores a setup's
   * remembered windows on request.
   *
   * "new" re-tiles only for a display arrangement it has not laid out before.
   * macOS restores window positions itself when a configuration it knows comes
   * back, and that restoration is the layout the user actually had — re-deriving
   * one on top of it throws the real layout away.
   */
  reflowMode?: "always" | "new" | "off";
  /**
   * Display-set signatures the watcher has already laid out (or booted into).
   * Derived, never authored; capped. Only consulted in "new" mode.
   */
  knownDisplaySets?: string[];
}
