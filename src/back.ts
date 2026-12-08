import type { Rect } from "./types.js";

/**
 * One window as CoreGraphics reports it. `id` is the CGWindowID: it lives as
 * long as the window and survives a display coming and going, which is what
 * lets `seance back` find the same window after macOS has moved it.
 */
export interface WindowRecord {
  id: number;
  pid: number;
  app: string;
  frame: Rect;
}

export interface LiveWindow extends WindowRecord {
  /** False on another Space, minimized, or in a hidden app. */
  onScreen: boolean;
  title?: string;
}

export interface Layout {
  at: string;
  windows: WindowRecord[];
}

/**
 * `latest` is overwritten while the setup is live. `restorePoint` is frozen
 * from `latest` when the setup is left, so the layout that comes back after a
 * reconnect (often everything piled on one screen) never replaces the one the
 * user had.
 */
export interface SetupMemory {
  latest?: Layout;
  restorePoint?: Layout;
}

export interface WindowMemory {
  version: 1;
  setups: Record<string, SetupMemory>;
}

export const MAX_SETUPS = 12;

export function emptyMemory(): WindowMemory {
  return { version: 1, setups: {} };
}

function newest(m: SetupMemory): string {
  const a = m.latest?.at ?? "";
  const b = m.restorePoint?.at ?? "";
  return a > b ? a : b;
}

function prune(setups: Record<string, SetupMemory>, cap: number): Record<string, SetupMemory> {
  const entries = Object.entries(setups);
  if (entries.length <= cap) return setups;
  entries.sort((x, y) => newest(y[1]).localeCompare(newest(x[1])));
  return Object.fromEntries(entries.slice(0, cap));
}

export function recordLayout(mem: WindowMemory, sig: string, layout: Layout, cap = MAX_SETUPS): WindowMemory {
  const setups = { ...mem.setups, [sig]: { ...mem.setups[sig], latest: layout } };
  return { version: 1, setups: prune(setups, cap) };
}

export function leaveSetup(mem: WindowMemory, sig: string): WindowMemory {
  const setup = mem.setups[sig];
  if (!setup?.latest) return mem;
  return { version: 1, setups: { ...mem.setups, [sig]: { ...setup, restorePoint: setup.latest } } };
}

export function pinRestorePoint(mem: WindowMemory, sig: string, layout: Layout, cap = MAX_SETUPS): WindowMemory {
  const setups = { ...mem.setups, [sig]: { latest: layout, restorePoint: layout } };
  return { version: 1, setups: prune(setups, cap) };
}

/**
 * A display signature is `uuid:x,y,w,h` per display, sorted, joined by `|`.
 * Frames are CoreGraphics global bounds, the same top-left space AX uses.
 */
export function signatureFrames(sig: string): Rect[] {
  if (!sig) return [];
  return sig.split("|").map((part) => {
    const [x, y, width, height] = part.slice(part.lastIndexOf(":") + 1).split(",").map(Number);
    return { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 };
  });
}

function geometryKey(sig: string): string {
  return signatureFrames(sig)
    .map((f) => `${f.x},${f.y},${f.width},${f.height}`)
    .sort()
    .join("|");
}

export interface PickedLayout {
  layout: Layout;
  /** The setup the layout was recorded under: differs from the current one when only display ids changed. */
  sig: string;
  kind: "restore point" | "latest";
}

/**
 * The layout to go back to. A restore point beats a live snapshot; the exact
 * setup beats one with the same geometry. Geometry is enough because the
 * frames are absolute: the same arrangement puts every window in the same
 * place, and some displays reissue their UUID on a replug.
 */
export function pickLayout(mem: WindowMemory, sig: string): PickedLayout | undefined {
  const exact = mem.setups[sig];
  if (exact?.restorePoint) return { layout: exact.restorePoint, sig, kind: "restore point" };
  const geometry = geometryKey(sig);
  const twins = Object.entries(mem.setups)
    .filter(([s, m]) => s !== sig && m.restorePoint && geometryKey(s) === geometry)
    .sort((a, b) => b[1].restorePoint!.at.localeCompare(a[1].restorePoint!.at));
  const twin = twins[0];
  if (twin) return { layout: twin[1].restorePoint!, sig: twin[0], kind: "restore point" };
  if (exact?.latest) return { layout: exact.latest, sig, kind: "latest" };
  return undefined;
}

export interface Move {
  id: number;
  pid: number;
  app: string;
  title?: string;
  from: Rect;
  to: Rect;
}

export interface BackPlan {
  moves: Move[];
  inPlace: WindowRecord[];
  /** Alive, but on another Space, minimized or hidden: Accessibility can't reach it. */
  offScreen: WindowRecord[];
  /** Closed since, or its app was relaunched. */
  gone: WindowRecord[];
  /** Its old place is on a display that isn't connected now. */
  noDisplay: WindowRecord[];
}

const IN_PLACE_PX = 4;

function near(a: Rect, b: Rect, tol: number): boolean {
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.width - b.width) <= tol &&
    Math.abs(a.height - b.height) <= tol
  );
}

function centreOn(r: Rect, screens: Rect[]): boolean {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return screens.some((s) => cx >= s.x && cx < s.x + s.width && cy >= s.y && cy < s.y + s.height);
}

export function planBack(layout: Layout, live: LiveWindow[], screens: Rect[]): BackPlan {
  const byId = new Map(live.map((w) => [w.id, w]));
  const plan: BackPlan = { moves: [], inPlace: [], offScreen: [], gone: [], noDisplay: [] };
  for (const saved of layout.windows) {
    const now = byId.get(saved.id);
    if (!now || now.pid !== saved.pid) plan.gone.push(saved);
    else if (!centreOn(saved.frame, screens)) plan.noDisplay.push(saved);
    else if (!now.onScreen) plan.offScreen.push(saved);
    else if (near(now.frame, saved.frame, IN_PLACE_PX)) plan.inPlace.push(saved);
    else
      plan.moves.push({
        id: saved.id,
        pid: saved.pid,
        app: saved.app,
        ...(now.title ? { title: now.title } : {}),
        from: now.frame,
        to: saved.frame,
      });
  }
  return plan;
}

/** Whether a window ended up at `want`, origin and size both within `px` (Ghostty snaps sizes to whole cells). */
export function frameNear(got: Rect | undefined, want: Rect, px: number): boolean {
  return (
    got !== undefined &&
    Math.abs(got.x - want.x) <= px &&
    Math.abs(got.y - want.y) <= px &&
    Math.abs(got.width - want.width) <= px &&
    Math.abs(got.height - want.height) <= px
  );
}

/** "Safari ×2, Notes" */
export function appTally(windows: { app: string }[]): string {
  const counts = new Map<string, number>();
  for (const w of windows) counts.set(w.app, (counts.get(w.app) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([app, n]) => (n > 1 ? `${app} ×${n}` : app))
    .join(", ");
}

/**
 * The display helper's window line: `W {"s":sig,"w":[[id,pid,app,x,y,w,h],…]}`.
 */
export function parseWindowsLine(line: string): { sig: string; windows: WindowRecord[] } | undefined {
  if (!line.startsWith("W ")) return undefined;
  try {
    const raw = JSON.parse(line.slice(2)) as { s?: unknown; w?: unknown };
    if (typeof raw.s !== "string" || !Array.isArray(raw.w)) return undefined;
    const windows: WindowRecord[] = [];
    for (const row of raw.w) {
      if (!Array.isArray(row) || row.length < 7) continue;
      const [id, pid, app, x, y, width, height] = row as [number, number, string, number, number, number, number];
      if (![id, pid, x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) continue;
      windows.push({ id, pid, app: String(app), frame: { x, y, width, height } });
    }
    return { sig: raw.s, windows };
  } catch {
    return undefined;
  }
}
