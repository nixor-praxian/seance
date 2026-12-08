import type { Rect, GridSpec } from "./types.js";
import type { PlacementRule, PolicyScreen, Role } from "./policy.js";
import { ruleScreen } from "./policy.js";
import { growGridToFit, readableArea } from "./layouts.js";

export interface PaneBudget {
  minPaneWidth: number;
  minPaneHeight: number;
  /** Widest a column may be; 0 or absent fills the display. */
  maxPaneWidth?: number;
}

export interface FamilyRequest {
  repo: string;
  count: number;
  /** Explicit pin (PlacementRule.grid), passed only on the display the pin was made for. */
  grid?: GridSpec;
}

export interface ScreenLayout {
  grid: GridSpec;
  /** False when the grid could not honour both floors; the caller surfaces it. */
  readable: boolean;
  /** One entry per input family, in input order, each holding exactly `count` cells. */
  families: Array<{ repo: string; cells: Rect[] }>;
}

export interface FamilyCount {
  repo: string;
  count: number;
}

/** `role` is the display's role, or `display <n>` for one beyond the three roles. */
export type PlacementNote =
  | { kind: "empty-role"; role: string; pinnedElsewhere: string[] }
  | { kind: "over-capacity"; role: string; panes: number; capacity: number }
  | { kind: "shared"; role: string; screen: string; repos: string[] };

/** A family must beat its previous display by this much fill before it moves. */
const HYSTERESIS = 0.15;

const ROLE_ORDER: Role[] = ["main", "external.left", "external.right"];

export function gridFits(rect: Rect, grid: GridSpec, budget: PaneBudget): boolean {
  return (
    rect.width / grid.cols >= budget.minPaneWidth &&
    rect.height / grid.rows >= budget.minPaneHeight
  );
}

/**
 * Tile `rect` into exactly `count` rects, row-major. A short final row stretches
 * to fill the width rather than leaving holes: a hole is dead space no
 * neighbouring family can structurally reach, and stretching only ever widens a
 * pane, so it can never breach minPaneWidth.
 *
 * Cell edges are cumulative rounded offsets, so the cells partition the rect
 * exactly — no seams, no overlap.
 */
export function tileFill(rect: Rect, grid: GridSpec, count: number): Rect[] {
  const ys = edges(rect.y, rect.height, grid.rows);
  const out: Rect[] = [];
  for (let r = 0; r < grid.rows; r++) {
    const remaining = count - r * grid.cols;
    if (remaining <= 0) break;
    const k = Math.min(grid.cols, remaining);
    const xs = edges(rect.x, rect.width, k);
    for (let c = 0; c < k; c++) {
      out.push({
        x: xs[c]!,
        y: ys[r]!,
        width: xs[c + 1]! - xs[c]!,
        height: ys[r + 1]! - ys[r]!,
      });
    }
  }
  return out;
}

/**
 * Columns first: as many as the display holds at minPaneWidth, then a new row.
 * Rows are balanced afterwards, so 5 panes on a four-column display are 3 + 2,
 * not 4 + 1 with one pane stretched across the whole width.
 */
export function columnsFirst(rect: Rect, n: number, budget: PaneBudget): GridSpec {
  if (n <= 1) return { cols: 1, rows: 1 };
  const fit = Math.max(1, Math.min(n, Math.floor(rect.width / budget.minPaneWidth)));
  const rows = Math.ceil(n / fit);
  return { cols: Math.ceil(n / rows), rows };
}

/**
 * One column-first grid for every pane on the display, with each family's
 * panes contiguous in reading order. Splitting the display into a block per
 * family first is what gave one repo full-height columns and its neighbour a
 * half-height row.
 *
 * A pinned grid is honoured only when its family has the display to itself,
 * and trimmed to the pane count. A pin smaller than the count is ignored.
 * A grid the user names for this run (`asked`) wins over both, grown when it
 * is too small for the panes and trimmed when it is too big.
 */
export function layoutScreen(
  screen: Rect,
  families: FamilyRequest[],
  budget: PaneBudget,
  asked?: GridSpec,
): ScreenLayout {
  const total = families.reduce((sum, f) => sum + f.count, 0);
  const only = families.length === 1 ? families[0]! : undefined;
  const pin = only?.grid && only.grid.cols * only.grid.rows >= total ? only.grid : undefined;
  const shape = asked && total > 0 ? growGridToFit(asked, total) : pin;
  const grid = shape
    ? { cols: Math.min(shape.cols, total), rows: Math.ceil(total / Math.min(shape.cols, total)) }
    : columnsFirst(screen, total, budget);
  const cells = tileFill(readableArea(screen, grid.cols, budget.maxPaneWidth ?? 0), grid, total);
  let at = 0;
  return {
    grid,
    readable: gridFits(screen, grid, budget),
    families: families.map((f) => {
      const own = cells.slice(at, at + f.count);
      at += f.count;
      return { repo: f.repo, cells: own };
    }),
  };
}

/** The display a rule's grid was made for. A grid is a shape for one display, not for any. */
export function pinHome(rule: PlacementRule, roles: Map<Role, PolicyScreen>): string | undefined {
  return rule.display ?? roles.get(rule.role)?.key;
}

/**
 * How many readable panes a display holds. Not area: rotating a 1920x1080 to
 * portrait leaves 312px of width that no pane can use, which area accounting
 * hands you for free (both score 21.1) and the floor product does not (20 vs 14).
 */
export function displayCapacity(rect: Rect, budget: PaneBudget): number {
  return Math.max(
    1,
    Math.floor(rect.width / budget.minPaneWidth) * Math.floor(rect.height / budget.minPaneHeight),
  );
}

export function screenKeyForRect(rect: Rect, screens: PolicyScreen[]): string {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const hit = screens.find(
    (s) =>
      cx >= s.rect.x &&
      cx < s.rect.x + s.rect.width &&
      cy >= s.rect.y &&
      cy < s.rect.y + s.rect.height,
  );
  const fallback = screens.find((s) => s.isMain) ?? screens[0];
  return (hit ?? fallback)?.key ?? "";
}

/**
 * Assign families to displays. Explicit per-repo rules are honoured absolutely;
 * everything else balances by fill ratio, largest family first, over every
 * connected display (`screens`; the three roles alone when omitted).
 *
 * A placed repo keeps its display to itself only when it was given a grid and
 * has the panes to fill it: "mercury 4x1 on that screen" is a shape for the
 * whole screen. A bare tie, or a grid the repo no longer fills, leaves room,
 * and the rest balance into it. Closing every display that held any placed
 * repo crushed the unplaced repos onto whatever was left (six panes at the
 * width floor beside a laptop holding one). Only when every display is closed
 * does balancing fall back to all of them. Two repos placed on one display
 * share it, and a `shared` note says so: neither keeps its grid there.
 *
 * A `"*"` rule is ignored. `ensurePolicy` seeds one for every user, and
 * honouring it would send every unplaced repo to one display.
 *
 * `autoPlacement` remembers a role where the display has one, since a role is
 * re-derived from live geometry, and the display key (UUID) otherwise.
 */
export function assignFamilies(
  families: FamilyCount[],
  rules: PlacementRule[],
  autoPlacement: Record<string, string>,
  roles: Map<Role, PolicyScreen>,
  budget: PaneBudget,
  screens: PolicyScreen[] = [],
): {
  byScreen: Map<string, { role: string; repos: string[] }>;
  autoPlacement: Record<string, string>;
  notes: PlacementNote[];
} {
  interface Target {
    label: string;
    memo: string;
    screen: PolicyScreen;
    capacity: number;
    load: number;
    repos: string[];
    placed: string[];
    reserved: boolean;
  }

  const targets: Target[] = [];
  const add = (screen: PolicyScreen, label: string, memo: string): void => {
    if (targets.some((t) => t.screen.key === screen.key)) return;
    targets.push({
      label,
      memo,
      screen,
      capacity: displayCapacity(screen.rect, budget),
      load: 0,
      repos: [],
      placed: [],
      reserved: false,
    });
  };
  for (const role of ROLE_ORDER) {
    const screen = roles.get(role);
    if (screen) add(screen, role, role);
  }
  screens.forEach((screen, i) => add(screen, `display ${i}`, screen.key));
  if (targets.length === 0) {
    return { byScreen: new Map(), autoPlacement: { ...autoPlacement }, notes: [] };
  }

  const order = new Map(families.map((f, i) => [f.repo, i]));
  const pinned = new Map<string, PlacementRule>();
  // A tie to a display that is not connected is dormant, not moved: handing it
  // whatever screen holds the same role reserved a stand-in display in every
  // other setup.
  const connected = new Set(screens.map((s) => s.key));
  for (const family of families) {
    const rule = rules.find((r) => r.repo === family.repo);
    if (!rule) continue;
    if (rule.display !== undefined && screens.length > 0 && !connected.has(rule.display)) continue;
    pinned.set(family.repo, rule);
  }

  for (const family of families) {
    const rule = pinned.get(family.repo);
    if (rule === undefined) continue;
    const screen = ruleScreen(rule, roles, screens);
    const target = targets.find((t) => t.screen.key === screen.key) ?? targets[0]!;
    target.load += family.count;
    target.repos.push(family.repo);
    target.placed.push(family.repo);
    if (rule.grid && family.count >= rule.grid.cols * rule.grid.rows) target.reserved = true;
  }

  const open = targets.some((t) => !t.reserved) ? targets.filter((t) => !t.reserved) : targets;
  const remembered = (memo: string | undefined): Target | undefined => {
    if (memo === undefined) return undefined;
    const screen = roles.get(memo as Role) ?? screens.find((s) => s.key === memo);
    return screen ? open.find((t) => t.screen.key === screen.key) : undefined;
  };

  // Where arrange put a repo is forgotten while the repo is placed. Kept, it
  // came back on unpin from whenever arrange last placed the repo, sometimes
  // months stale, and held it there through the hysteresis band.
  const nextAuto: Record<string, string> = { ...autoPlacement };
  for (const repo of pinned.keys()) delete nextAuto[repo];
  const free = families
    .filter((f) => !pinned.has(f.repo))
    .sort((a, b) => b.count - a.count || compareStrings(a.repo, b.repo));

  for (const family of free) {
    const fill = (t: Target): number => (t.load + family.count) / t.capacity;
    let best = open[0]!;
    for (const t of open) if (fill(t) < fill(best)) best = t;

    const previous = remembered(autoPlacement[family.repo]);
    const chosen = previous && fill(previous) <= fill(best) + HYSTERESIS ? previous : best;

    chosen.load += family.count;
    chosen.repos.push(family.repo);
    nextAuto[family.repo] = chosen.memo;
  }

  const byScreen = new Map<string, { role: string; repos: string[] }>();
  for (const target of targets) {
    if (target.repos.length === 0) continue;
    const repos = [...target.repos].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    byScreen.set(target.screen.key, { role: target.label, repos });
  }

  const pinnedRepos = [...pinned.keys()].sort(compareStrings);
  const notes: PlacementNote[] = [];
  for (const target of targets) {
    if (target.placed.length > 1) {
      notes.push({ kind: "shared", role: target.label, screen: target.screen.key, repos: [...target.placed] });
    }
    if (target.repos.length === 0) {
      notes.push({ kind: "empty-role", role: target.label, pinnedElsewhere: pinnedRepos });
    }
    if (target.load > target.capacity) {
      notes.push({
        kind: "over-capacity",
        role: target.label,
        panes: target.load,
        capacity: target.capacity,
      });
    }
  }

  return { byScreen, autoPlacement: nextAuto, notes };
}

function edges(origin: number, extent: number, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= count; i++) out.push(Math.round(origin + (extent * i) / count));
  return out;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** How many display setups keep their own placement memory. */
export const REMEMBERED_SETUPS = 16;

/**
 * Store `placement` (repo → role or display key, as assignFamilies returns it)
 * as the memory of the setup `sig`, most recent last, keeping the newest
 * REMEMBERED_SETUPS. Going back to a setup then starts from where its repos
 * were last time there, not from wherever another setup put them.
 */
export function rememberSetup(
  store: Record<string, Record<string, string>>,
  sig: string,
  placement: Record<string, string>,
): Record<string, Record<string, string>> {
  const entries = Object.entries(store).filter(([k]) => k !== sig);
  entries.push([sig, { ...placement }]);
  return Object.fromEntries(entries.slice(-REMEMBERED_SETUPS));
}

/**
 * The displays to re-tile so new panes join their repo, or undefined when
 * that can't be done without moving a repo the user did not just open a pane
 * for: one whose display changed, or one never placed in this setup. The
 * watcher does nothing in that case rather than rearrange the desk unasked.
 */
export function retileScope(
  prev: Record<string, string>,
  next: Record<string, string>,
  newRepos: Set<string>,
  byScreen: Map<string, { repos: string[] }>,
): Set<string> | undefined {
  for (const [repo, memo] of Object.entries(next)) {
    if (newRepos.has(repo)) continue;
    const onScreen = [...byScreen.values()].some((v) => v.repos.includes(repo));
    if (!onScreen) continue;
    if (prev[repo] !== memo) return undefined;
  }
  const scope = new Set<string>();
  for (const [key, { repos }] of byScreen) {
    if (repos.some((r) => newRepos.has(r))) scope.add(key);
  }
  return scope;
}
