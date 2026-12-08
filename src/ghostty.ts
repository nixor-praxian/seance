import { execa } from "execa";
import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { selectPaneProcesses, worktreeMainRoot, type PaneProcess } from "./policy.js";
import type { Rect, WindowRef } from "./types.js";
import { parseWindowsLine, type LiveWindow, type Move, type WindowRecord } from "./back.js";
import { backoffSize, cocoaFramesToAx, excludeMenuBars, sizeTook, type CocoaRect } from "./layouts.js";
import type { ThemePalette } from "./themes.js";
import type { Appearance } from "./themes.js";

const GHOSTTY_BUNDLE_ID = "com.mitchellh.ghostty";
const GHOSTTY_APP_NAME = "Ghostty";

/**
 * Run an AppleScript snippet and return stdout.
 * Throws if osascript exits non-zero.
 */
export async function osascript(
  script: string,
  opts: { language?: "AppleScript" | "JavaScript" } = {},
): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("seance: Ghostty bridge requires macOS (osascript not available)");
  }
  const args = opts.language === "JavaScript" ? ["-l", "JavaScript", "-e", script] : ["-e", script];
  osascriptStats.runs++;
  const started = Date.now();
  try {
    const { stdout } = await execa("osascript", args);
    return stdout.trim();
  } catch (err) {
    osascriptStats.failures++;
    throw err;
  } finally {
    osascriptStats.totalMs += Date.now() - started;
  }
}

/**
 * Every osascript this process has started. Each one that touches AppKit,
 * CoreGraphics or System Events opens a WindowServer connection, and
 * WindowServer keeps about two Mach ports per closed connection (measured on
 * macOS 27: +455 ports over 200 runs, never released). It is killed when it
 * runs out, so the watcher reports this count hourly.
 */
export const osascriptStats = { runs: 0, failures: 0, totalMs: 0 };

// Display signature: `uuid:x,y,w,h` per display, sorted. CoreGraphics bounds
// are global and top-left, the same space AX positions use. The id list is a C
// array, which a JXA Ref can't hold (every index past [0] read back as [0], so
// every display looked like the first) and NSMutableData's bytes aren't
// written through reliably, hence one malloc'd buffer for the process's life.
const SIGNATURE_JS = `
  ObjC.import('CoreGraphics'); ObjC.import('ColorSync'); ObjC.import('Foundation');
  ObjC.bindFunction('CGDisplayCreateUUIDFromDisplayID', ['void*', ['unsigned int']]);
  ObjC.bindFunction('CFUUIDCreateString', ['id', ['void*', 'void*']]);
  ObjC.bindFunction('malloc', ['void*', ['unsigned long']]);
  ObjC.bindFunction('CGGetActiveDisplayList', ['int', ['unsigned int', 'void*', 'void*']]);
  const idBuf = $.malloc(4 * 32), countBuf = $.malloc(4);
  const uint32s = (ptr, count) => {
    const s = ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSData.dataWithBytesLength(ptr, 4 * count), $.NSISOLatin1StringEncoding)) || '';
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push((s.charCodeAt(4 * i) | (s.charCodeAt(4 * i + 1) << 8) | (s.charCodeAt(4 * i + 2) << 16) | (s.charCodeAt(4 * i + 3) << 24)) >>> 0);
    }
    return out;
  };
  let lastKey = '', lastSig = '';
  const signature = () => {
    if ($.CGGetActiveDisplayList(32, idBuf, countBuf) !== 0) return '';
    const shown = uint32s(idBuf, Math.min(uint32s(countBuf, 1)[0], 32)).map((id) => {
      const b = $.CGDisplayBounds(id);
      return [id, b.origin.x + ',' + b.origin.y + ',' + b.size.width + ',' + b.size.height];
    });
    const key = shown.map((d) => d.join(':')).join('|');
    if (key === lastKey) return lastSig;
    const parts = shown.map(([id, frame]) => {
      let u = '';
      try { u = ObjC.unwrap($.CFUUIDCreateString($(), $.CGDisplayCreateUUIDFromDisplayID(id))) || ''; } catch (e) {}
      return (u || 'id' + id) + ':' + frame;
    });
    lastKey = key;
    lastSig = parts.sort().join('|');
    return lastSig;
  };
`;

// Normal-layer windows as [id, pid, app, x, y, w, h], sorted by id. With
// `wanted` (a map of ids) it reads every Space and appends onScreen and title;
// without, it reads what is on screen and drops invisible slivers.
const WINDOWS_JS = `
  const windowRows = (wanted) => {
    const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(wanted ? 16 : 17, 0));
    const rows = [];
    for (let i = 0; i < list.count; i++) {
      const w = list.objectAtIndex(i);
      if (ObjC.unwrap(w.objectForKey('kCGWindowLayer')) !== 0) continue;
      const id = ObjC.unwrap(w.objectForKey('kCGWindowNumber'));
      if (wanted && !wanted[id]) continue;
      const b = w.objectForKey('kCGWindowBounds');
      const width = ObjC.unwrap(b.objectForKey('Width')), height = ObjC.unwrap(b.objectForKey('Height'));
      if (!wanted && (width < 40 || height < 40 || !ObjC.unwrap(w.objectForKey('kCGWindowAlpha')))) continue;
      const row = [id, ObjC.unwrap(w.objectForKey('kCGWindowOwnerPID')), ObjC.unwrap(w.objectForKey('kCGWindowOwnerName')) || '',
                   ObjC.unwrap(b.objectForKey('X')), ObjC.unwrap(b.objectForKey('Y')), width, height];
      if (wanted) row.push(ObjC.unwrap(w.objectForKey('kCGWindowIsOnscreen')) ? 1 : 0, ObjC.unwrap(w.objectForKey('kCGWindowName')) || '');
      rows.push(row);
    }
    return rows.sort((a, b) => a[0] - b[0]);
  };
`;

/** Seconds the display set must hold still before the helper records windows, and how often it does. */
const WINDOW_SETTLE_S = 30;
const WINDOW_EVERY_S = 60;

// One process for the watcher's lifetime, polling CoreGraphics in-process.
// It prints the display signature when it changes and an empty heartbeat line
// otherwise; the heartbeat also kills it with EPIPE once the watcher is gone.
// Once a minute, if the displays have been still for 30s, it also prints the
// on-screen windows as a `W` line, but only when they differ from the last
// one: in-process, so recording every app's layout costs no new WindowServer
// connection (invariant 10). The signature is only used to notice a change and
// to key the window memory: the watcher re-reads geometry through listScreens().
const DISPLAY_WATCH_SCRIPT = `
  ${SIGNATURE_JS}
  ${WINDOWS_JS}
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  const emit = (line) => out.writeData($.NSString.alloc.initWithUTF8String(line + '\\n').dataUsingEncoding($.NSUTF8StringEncoding));
  let last = null, still = 0, lastWindows = '';
  for (let tick = 0; ; tick++) {
    const sig = signature();
    if (sig === last) still++; else { still = 0; lastWindows = ''; }
    emit(sig === last ? '' : sig);
    last = sig;
    if (still >= ${WINDOW_SETTLE_S} && tick % ${WINDOW_EVERY_S} === 0) {
      try {
        const rows = JSON.stringify(windowRows(null));
        if (rows !== lastWindows) { lastWindows = rows; emit('W {"s":' + JSON.stringify(sig) + ',"w":' + rows + '}'); }
      } catch (e) {}
    }
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(1));
  }
`;

const DISPLAY_WATCH_STALE_MS = 30_000;
const DISPLAY_WATCH_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];

export const displayWatchStats = { starts: 0, exits: 0 };

export interface DisplayWatch {
  /** True if the display set changed since the last call. */
  takeChange(): boolean;
  /** False while the helper is down or has stopped answering. */
  alive(): boolean;
}

/**
 * Watch the display set from one long-lived osascript instead of starting one
 * per poll. Restarts the helper with backoff when it exits, and kills it when
 * it stops sending heartbeats.
 */
export type DisplayEvent =
  | { kind: "display"; sig: string }
  | { kind: "windows"; sig: string; windows: WindowRecord[] };

export function watchDisplays(log: (msg: string) => void, onEvent?: (e: DisplayEvent) => void): DisplayWatch {
  let child: ChildProcess | undefined;
  let changed = false;
  let lastLine = 0;
  let failures = 0;

  const start = (): void => {
    displayWatchStats.starts++;
    const startedAt = Date.now();
    lastLine = startedAt;
    const proc = spawn("osascript", ["-l", "JavaScript", "-e", DISPLAY_WATCH_SCRIPT], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    let partial = "";
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      lastLine = Date.now();
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        const recorded = parseWindowsLine(line);
        if (recorded) {
          onEvent?.({ kind: "windows", ...recorded });
          continue;
        }
        changed = true;
        onEvent?.({ kind: "display", sig: line });
      }
    });
    let stderr = "";
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-300);
    });
    proc.on("error", (err) => {
      stderr = err.message;
    });
    proc.on("close", (code, signal) => {
      if (child === proc) child = undefined;
      displayWatchStats.exits++;
      const ranMs = Date.now() - startedAt;
      if (ranMs > 600_000) failures = 0;
      const wait = DISPLAY_WATCH_BACKOFF_MS[Math.min(failures, DISPLAY_WATCH_BACKOFF_MS.length - 1)]!;
      failures++;
      const why = signal ?? `exit ${code}`;
      const detail = stderr.trim() ? `: ${stderr.trim().split("\n").pop()}` : "";
      log(`watch: display watcher stopped (${why}) after ${Math.round(ranMs / 1000)}s${detail}; restarting in ${wait / 1000}s`);
      setTimeout(start, wait).unref();
    });
  };

  setInterval(() => {
    if (child && Date.now() - lastLine > DISPLAY_WATCH_STALE_MS) {
      log(`watch: display watcher silent for ${Math.round((Date.now() - lastLine) / 1000)}s; killing it`);
      child.kill();
    }
  }, 10_000).unref();
  const stop = (): void => {
    child?.kill();
  };
  process.once("exit", stop);
  start();

  return {
    takeChange: () => {
      const c = changed;
      changed = false;
      return c;
    },
    alive: () => child !== undefined && Date.now() - lastLine <= DISPLAY_WATCH_STALE_MS,
  };
}

/**
 * True if Ghostty is currently running.
 */
export async function isRunning(): Promise<boolean> {
  const out = await osascript(
    `tell application "System Events" to (name of processes) contains "${GHOSTTY_APP_NAME}"`,
  );
  return out === "true";
}

/**
 * Bring Ghostty to the foreground (launching it if needed).
 */
export async function activate(): Promise<void> {
  await osascript(`tell application id "${GHOSTTY_BUNDLE_ID}" to activate`);
}

/**
 * List all Ghostty top-level windows in front-to-back order.
 *
 * Tries Ghostty's native AppleScript dictionary first (stable `id` property
 * added in 1.3). Falls back to System Events enumeration by index + title.
 */
export async function listWindows(): Promise<WindowRef[]> {
  // Native scripting dictionary path
  try {
    const script = `
      tell application id "${GHOSTTY_BUNDLE_ID}"
        set out to ""
        repeat with w in windows
          set out to out & (id of w as string) & "\\t" & (name of w as string) & "\\n"
        end repeat
        return out
      end tell
    `;
    const raw = await osascript(script);
    const rows = parseTsv(raw);
    if (rows.length > 0) {
      return rows.map(([id, title]) => ({
        windowId: id ?? "",
        ...(title ? { title } : {}),
      }));
    }
  } catch {
    // fall through to System Events
  }

  const script = `
    tell application "System Events"
      tell process "${GHOSTTY_APP_NAME}"
        set out to ""
        set i to 0
        repeat with w in windows
          set i to i + 1
          try
            set t to name of w
          on error
            set t to ""
          end try
          set out to out & i & "\\t" & t & "\\n"
        end repeat
        return out
      end tell
    end tell
  `;
  const raw = await osascript(script);
  return parseTsv(raw).map(([idx, title]) => ({
    windowId: `axindex:${idx}`,
    ...(title ? { title } : {}),
  }));
}

/**
 * Return the window currently in focus, or null if Ghostty is not frontmost.
 */
export async function focusedWindow(): Promise<WindowRef | null> {
  try {
    const script = `
      tell application id "${GHOSTTY_BUNDLE_ID}"
        if (count of windows) is 0 then return ""
        set w to front window
        return (id of w as string) & "\\t" & (name of w as string)
      end tell
    `;
    const raw = await osascript(script);
    if (!raw) return null;
    const [id, title] = raw.split("\t");
    if (!id) return null;
    return {
      windowId: id,
      ...(title ? { title } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Return the controlling TTY of the current process (e.g. /dev/ttys002),
 * or undefined if not attached to a terminal.
 *
 * We shell out to `tty` with stdin inherited so the child sees the same
 * controlling terminal as seance itself.
 */
export async function currentTty(): Promise<string | undefined> {
  try {
    const { stdout } = await execa("tty", [], {
      stdin: "inherit",
      stdout: "pipe",
      stderr: "pipe",
      reject: false,
    });
    const t = stdout.trim();
    return t.startsWith("/dev/") ? t : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Move + resize a set of Ghostty windows.
 *
 * Targeting strategy: write a unique OSC 2 title sentinel to each window's TTY,
 * then look the window up in System Events by name. This sidesteps the fact
 * that Ghostty's `id` (a tab-group id) can't be addressed via System Events,
 * and that Ghostty's window-list order doesn't match AX z-order.
 *
 * Per-window TTY is required (captured at `group add` time).
 */
/** A window Ghostty could not make as small as the cell it was given. */
export interface WindowDrift {
  ttyPath: string;
  label?: string;
  want: Rect;
  got: Rect;
}

/**
 * How far a window's origin may sit from the requested one and still count as
 * placed. macOS can seat a window a pixel or two off the requested origin,
 * and a window moved under a menu bar is pushed down below it.
 */
const ORIGIN_TOLERANCE = 40;

export async function setWindowBounds(
  plans: Array<{ ttyPath: string; rect: Rect; label?: string }>,
): Promise<{ placed: string[]; stranded: string[]; drift: WindowDrift[]; undersized: WindowDrift[] }> {
  if (plans.length === 0) return { placed: [], stranded: [], drift: [], undersized: [] };

  const stamp = Date.now().toString(36);
  const stamped = plans.map((p, i) => ({
    ttyPath: p.ttyPath,
    sentinel: `⎈seance:${stamp}:${i}`,
    rect: p.rect,
    label: p.label,
    i,
  }));

  // Per-round, per-window resolution: brand remaining ttys (3× burst — Claude
  // Code reasserts its own OSC 2 every few hundred ms, same race probeWindows
  // fights), focus them onto the current Space, then capture ALL refs before
  // applying ANY rect (invariant 2). Windows whose sentinel never resolves
  // (stranded on another Space, or losing the title race 5 rounds straight)
  // are reported, not fatal.
  const MAX_ROUNDS = 5;
  const placed: string[] = [];
  const drift: WindowDrift[] = [];
  const undersized = new Map<string, Rect>();
  let remaining = stamped;

  try {
    for (let round = 0; round < MAX_ROUNDS && remaining.length > 0; round++) {
      await Promise.all(
        remaining.map((s) =>
          fs
            .writeFile(s.ttyPath, `\x1b]2;${s.sentinel}\x1b\\`.repeat(3), { flag: "a" })
            .catch(() => undefined),
        ),
      );
      // Ghostty's AX title mirror lags the OSC write by a frame or two.
      await new Promise((r) => setTimeout(r, 300));

      // Migrate targets to the current macOS Space via Ghostty's native `focus`.
      // Without this, AX position-set on an off-Space window silently strands it.
      const focusScript = `
        tell application id "${GHOSTTY_BUNDLE_ID}"
          ${remaining
            .map(
              (s) =>
                `try\n` +
                `  focus (focused terminal of selected tab of (first window whose name ends with "${s.sentinel.replace(/"/g, '\\"')}"))\n` +
                `end try`,
            )
            .join("\n        ")}
        end tell
      `;
      await osascript(focusScript).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 150));

      const captures = remaining
        .map(
          (s, k) =>
            `set w${k} to missing value\n        try\n          set w${k} to first window whose name ends with "${s.sentinel.replace(/"/g, '\\"')}"\n        end try`,
        )
        .join("\n        ");
      const applies = remaining
        .map(
          (s, k) =>
            `if w${k} is not missing value then\n          try\n            set position of w${k} to {${s.rect.x}, ${s.rect.y}}\n            set size of w${k} to {${s.rect.width}, ${s.rect.height}}\n            set p to position of w${k}\n            set z to size of w${k}\n            set ok to ok & "${s.i}:" & (item 1 of p as string) & "," & (item 2 of p as string) & "," & (item 1 of z as string) & "," & (item 2 of z as string) & " "\n          end try\n        end if`,
        )
        .join("\n        ");
      const script = `
        tell application "System Events"
          tell process "${GHOSTTY_APP_NAME}"
            set ok to ""
            ${captures}
            ${applies}
            return ok
          end tell
        end tell
      `;
      const okRaw = await osascript(script).catch(() => "");
      // Setting a position can silently do nothing — most often when the sentinel
      // resolved to a window whose title is being rewritten under us. Trusting the
      // fact that the AppleScript ran made `arrange` report a pane placed while it
      // sat untouched across two displays, so the applied rect is read back in the
      // same script and compared.
      //
      // Origin is compared, not size: Ghostty snaps a window's size to whole
      // character cells, so a request for 540px legitimately comes back as 602.
      const landed = new Map<number, Rect>();
      for (const token of okRaw.split(/\s+/).filter((t) => t.length > 0)) {
        const [idx, rect] = token.split(":");
        const [x, y, w, h] = (rect ?? "").split(",").map(Number);
        if (idx === undefined || x === undefined || y === undefined) continue;
        landed.set(Number(idx), { x, y, width: w ?? 0, height: h ?? 0 });
      }
      for (const s of remaining) {
        const got = landed.get(s.i);
        if (!got) continue;
        if (Math.abs(got.x - s.rect.x) <= ORIGIN_TOLERANCE && Math.abs(got.y - s.rect.y) <= ORIGIN_TOLERANCE) {
          // A window moved onto another display can take the origin but keep
          // its old size. The next round re-applies both, and by then it is
          // already on the right display, so the size takes.
          if (!sizeTook(s.rect, got)) {
            undersized.set(s.ttyPath, got);
            continue;
          }
          undersized.delete(s.ttyPath);
          placed.push(s.ttyPath);
          if (got.width > s.rect.width + 1 || got.height > s.rect.height + 1) {
            drift.push({ ttyPath: s.ttyPath, ...(s.label ? { label: s.label } : {}), want: s.rect, got });
          }
        }
      }
      const done = new Set(placed);
      remaining = remaining.filter((s) => !done.has(s.ttyPath));
    }

    // Ghostty snaps a window to whole character cells and rounds up, so a cell
    // can come back taller or wider than it was asked for, and a bottom-row
    // window then hangs onto the next display. Ask once more for the cell minus
    // the overshoot: the snap then rounds to at most the cell, leaving a gap of
    // under a cell instead of an overlap. Ghostty resizes asynchronously, so
    // the result is read after it settles, not straight after the set.
    //
    // The sentinels are still on the titles at this point; cleanup runs below.
    if (drift.length > 0) {
      const ref = (d: WindowDrift): string =>
        `first window whose name ends with "${stamped.find((x) => x.ttyPath === d.ttyPath)!.sentinel.replace(/"/g, '\\"')}"`;
      const rebrand = async (): Promise<void> => {
        await Promise.all(
          drift.map((d) => {
            const s = stamped.find((x) => x.ttyPath === d.ttyPath)!;
            return fs.writeFile(s.ttyPath, `\x1b]2;${s.sentinel}\x1b\\`.repeat(3), { flag: "a" }).catch(() => undefined);
          }),
        );
        await new Promise((r) => setTimeout(r, 300));
      };
      const readSettled = async (list: WindowDrift[]): Promise<void> => {
        await new Promise((r) => setTimeout(r, 1000));
        await rebrand();
        const raw = await osascript(
          `tell application "System Events"\n  tell process "${GHOSTTY_APP_NAME}"\n  set ok to ""\n` +
            list
              .map(
                (d, i) =>
                  `try\n  set z to size of ${ref(d)}\n  set ok to ok & "${i}:" & (item 1 of z as string) & "," & (item 2 of z as string) & " "\nend try`,
              )
              .join("\n") +
            `\n  return ok\n  end tell\nend tell`,
        ).catch(() => "");
        for (const token of raw.split(/\s+/).filter((t) => t.length > 0)) {
          const [i, size] = token.split(":");
          const [w, h] = (size ?? "").split(",").map(Number);
          const d = list[Number(i)];
          if (d && w !== undefined && h !== undefined) d.got = { ...d.got, width: w, height: h };
        }
      };
      // The size read back in the same script as the set is often the window's
      // size from before Ghostty finished resizing. Backing off from that
      // overshoot shrank columns to half their width, so measure once settled.
      await readSettled(drift);
      // Ghostty's snap steps are uneven (measured on one pane: 500, 510 and 515
      // take, 520 to 535 all come back as 540), so one step back is not always
      // enough. Back off by a growing multiple of the overshoot.
      const overshoot = new Map(drift.map((d) => [d.ttyPath, { w: d.got.width - d.want.width, h: d.got.height - d.want.height }]));
      for (let k = 1; k <= 3; k++) {
        const pending = drift.filter((d) => d.got.width > d.want.width + 1 || d.got.height > d.want.height + 1);
        if (pending.length === 0) break;
        await rebrand();
        await osascript(
          `tell application "System Events"\n  tell process "${GHOSTTY_APP_NAME}"\n` +
            pending
              .map((d) => {
                const o = overshoot.get(d.ttyPath)!;
                return `try\n  set w to ${ref(d)}\n  set size of w to {${backoffSize(d.want.width, o.w, k)}, ${backoffSize(d.want.height, o.h, k)}}\nend try`;
              })
              .join("\n") +
            `\n  end tell\nend tell`,
        ).catch(() => undefined);
        await readSettled(pending);
      }
      const grown = drift.filter((d) => d.got.width > d.want.width + 1 || d.got.height > d.want.height + 1);
      drift.splice(0, drift.length, ...grown);

      // Whatever still overshoots is nudged back up and left so its far edge
      // lands where the cell's did: it may overlap the neighbour above, but it
      // stays on the display it was assigned to.
      const fixes = drift
        .map((d) => {
          const x = d.want.x + Math.min(0, d.want.width - d.got.width);
          const y = d.want.y + Math.min(0, d.want.height - d.got.height);
          return `try\n  set w to ${ref(d)}\n  set position of w to {${x}, ${y}}\nend try`;
        })
        .join("\n        ");
      if (fixes) {
        await rebrand();
        await osascript(
          `tell application "System Events"\n  tell process "${GHOSTTY_APP_NAME}"\n        ${fixes}\n  end tell\nend tell`,
        ).catch(() => undefined);
      }
    }
  } finally {
    // Cleanup: undo the sentinel titles we wrote, so windows don't show
    // "⎈seance:..." in their title bars until their shell happens to reset it.
    // We just write the tty basename back; active shells / Claude will reassert
    // their own title within ms anyway, but idle/waiting windows stay readable.
    await Promise.all(
      stamped.map((s) => {
        const label = s.label ?? s.ttyPath.replace(/^\/dev\//, "");
        return fs
          .writeFile(s.ttyPath, `\x1b]2;${label}\x1b\\`, { flag: "a" })
          .catch(() => undefined);
      }),
    );
  }

  return {
    placed,
    stranded: remaining.filter((s) => !undersized.has(s.ttyPath)).map((s) => s.ttyPath),
    drift,
    undersized: remaining
      .filter((s) => undersized.has(s.ttyPath))
      .map((s) => ({ ttyPath: s.ttyPath, ...(s.label ? { label: s.label } : {}), want: s.rect, got: undersized.get(s.ttyPath)! })),
  };
}

export interface PerceivedPane {
  ttyPath: string;
  command: string;
  cwd?: string;
  /** The repo the pane is in, which may be an ancestor of `cwd`. */
  root?: string;
}

/**
 * Fast AX-free perception: every live Ghostty child TTY with its foreground
 * command and cwd, via ps + lsof only (~50ms). This is the seance 2.0 world
 * model — identity is derived from it at every act, never persisted
 * (docs/vision.md). AX is only touched later, at act time.
 */
export async function perceivePanes(): Promise<PerceivedPane[]> {
  const pid = await ghosttyPid();
  if (pid === undefined) return [];

  const { stdout: psOut } = await execa("ps", ["-axo", "pid,ppid,tty,command"]);
  const procs: PaneProcess[] = [];
  for (const line of psOut.split("\n").slice(1)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3]!, command: m[4]! });
  }

  const panes = selectPaneProcesses(procs, pid);
  const cwds = await cwdsForPids(panes.map((p) => p.shellPid));
  return Promise.all(
    panes.map(async (p) => {
      const cwd = cwds.get(p.shellPid);
      const root = cwd ? await repoRoot(cwd) : undefined;
      return {
        ttyPath: `/dev/${p.tty}`,
        command: p.command,
        ...(cwd ? { cwd } : {}),
        ...(root ? { root } : {}),
      };
    }),
  );
}

const repoRootCache = new Map<string, string>();

/**
 * The directory that names a pane's repo: the enclosing git work tree, with a
 * linked worktree folded into the repo that owns it. A cwd outside any repo
 * names itself. Cached: the watcher asks for every pane on every pass.
 */
async function repoRoot(cwd: string): Promise<string> {
  const cached = repoRootCache.get(cwd);
  if (cached !== undefined) return cached;
  let root = cwd;
  for (let dir = cwd; dir !== "/" && dir !== homedir(); dir = dirname(dir)) {
    const git = await fs.stat(join(dir, ".git")).catch(() => undefined);
    if (!git) continue;
    root = git.isFile() ? (worktreeMainRoot(await fs.readFile(join(dir, ".git"), "utf8")) ?? dir) : dir;
    break;
  }
  repoRootCache.set(cwd, root);
  return root;
}

/**
 * Focus the window owning a TTY (raise + keyboard focus), via the same
 * sentinel-brand + Ghostty-native-focus trick setWindowBounds uses.
 */
/** Ghostty's id for the terminal that has keyboard focus, to give it back after tiling. */
export async function focusedTerminalId(): Promise<string | undefined> {
  const id = await osascript(
    `tell application id "${GHOSTTY_BUNDLE_ID}" to return id of focused terminal of selected tab of front window`,
  ).catch(() => "");
  return id.trim() || undefined;
}

/** Ghostty lists every terminal at the top level, unlike its windows (invariant 6). */
export async function focusTerminal(id: string): Promise<void> {
  await osascript(
    `tell application id "${GHOSTTY_BUNDLE_ID}" to focus (first terminal whose id is "${id.replace(/"/g, "")}")`,
  ).catch(() => undefined);
}

export async function focusTty(ttyPath: string, label?: string): Promise<void> {
  const sentinel = `⎈seance-focus:${Date.now().toString(36)}`;
  await fs.writeFile(ttyPath, `\x1b]2;${sentinel}\x1b\\`.repeat(3), { flag: "a" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    await activate();
    await osascript(`
      tell application id "${GHOSTTY_BUNDLE_ID}"
        try
          focus (focused terminal of selected tab of (first window whose name ends with "${sentinel}"))
        end try
      end tell
    `).catch(() => undefined);
  } finally {
    await fs
      .writeFile(ttyPath, `\x1b]2;${label ?? ttyPath.replace(/^\/dev\//, "")}\x1b\\`, { flag: "a" })
      .catch(() => undefined);
  }
}

export async function launchctl(args: string[]): Promise<void> {
  await execa("launchctl", args);
}

/**
 * Spawn a fresh window in the RUNNING Ghostty instance via its scripting
 * dictionary (1.3+ surface configurations). `command` is typed into the new
 * shell via `initial input`, so the pane survives the command exiting.
 *
 * Never use `open -na` here: it launches a SECOND Ghostty instance whose
 * windows belong to a different pid — invisible to perceivePanes and
 * unreachable by the AX scripts (which address one "Ghostty" process).
 */
export async function spawnWindow(cwd: string, command?: string): Promise<void> {
  const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  // `surface configuration` is a RECORD-TYPE: pass a literal with only the
  // fields you mean. Fields you omit keep Ghostty's defaults; materializing an
  // empty record via `new surface configuration` yields an empty `command`,
  // which makes the surface fail to initialize ("Oh, no.").
  const fields = [
    `initial working directory:${q(cwd)}`,
    ...(command ? [`initial input:${q(command)} & linefeed`] : []),
  ].join(", ");
  await osascript(`
    tell application id "${GHOSTTY_BUNDLE_ID}"
      new window with configuration {${fields}}
    end tell
  `);
}

export interface ScreenInfo {
  /**
   * 0-based index into NSScreen.screens. Convenient for `--screen <n>`, but
   * NOT stable: the array reorders on focus change / reconnect. Persist
   * `displayId` instead.
   */
  index: number;
  /**
   * CGDirectDisplayID (NSScreenNumber). Survives a reorder, but NOT a
   * reconnect: a DisplayLink display is created by a userspace agent rather
   * than enumerated from a video port, so macOS issues a fresh id every time
   * that agent brings it up. Use `uuid` for anything that must persist.
   */
  displayId: number;
  /**
   * Stable per-display UUID (CGDisplayCreateUUIDFromDisplayID, which lives in
   * ColorSync.framework, not CoreGraphics). This is the identity macOS itself
   * keys its remembered display arrangements on, which is why it restores
   * window positions correctly across a reconnect. Empty string if unavailable.
   */
  uuid: string;
  /** Visible frame in AX coordinates (top-left origin, excl. menu bar / dock). */
  rect: Rect;
  /**
   * Full frame in AX coordinates — includes the menu-bar and Dock strips that
   * `rect` excludes. Persist this, not `rect`: visibleFrame moves when the Dock
   * changes edge or toggles auto-hide, which is indistinguishable from a
   * display change.
   */
  frame: Rect;
  /** The screen with keyboard focus (NSScreen.mainScreen). */
  isMain: boolean;
  /** The screen at Cocoa origin (0,0) — carries the menu bar. */
  isPrimary: boolean;
}

/**
 * Every app's on-screen windows right now, keyed by the display signature the
 * watcher's helper records them under.
 */
export async function snapshotWindows(): Promise<{ sig: string; windows: WindowRecord[] }> {
  const raw = await osascript(`${SIGNATURE_JS} ${WINDOWS_JS} 'W ' + JSON.stringify({ s: signature(), w: windowRows(null) });`, {
    language: "JavaScript",
  });
  const parsed = parseWindowsLine(raw);
  if (!parsed) throw new Error("could not read the window list from CoreGraphics");
  return parsed;
}

/**
 * The windows with these ids, on any Space, with whether each is on screen
 * and its title (empty without Screen Recording permission).
 */
export async function readWindows(ids: number[]): Promise<{ sig: string; windows: LiveWindow[] }> {
  const wanted = JSON.stringify(Object.fromEntries(ids.map((id) => [id, 1])));
  const raw = await osascript(`${SIGNATURE_JS} ${WINDOWS_JS} JSON.stringify({ s: signature(), w: windowRows(${wanted}) });`, {
    language: "JavaScript",
  });
  const parsed = JSON.parse(raw) as { s: string; w: [number, number, string, number, number, number, number, number, string][] };
  return {
    sig: parsed.s,
    windows: parsed.w.map(([id, pid, app, x, y, width, height, on, title]) => ({
      id,
      pid,
      app,
      frame: { x, y, width, height },
      onScreen: on === 1,
      ...(title ? { title } : {}),
    })),
  };
}

const asString = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, " ")}"`;

/**
 * Move other apps' windows through System Events. AX can't tell us a window's
 * CGWindowID, so each window is found by its current frame (title breaks a
 * tie between twins) and found again after every set: some apps bring a moved
 * window to the front, which renumbers `window i` (invariant 2). Position,
 * size, then position again, because an app may clamp the size to the display
 * the window was on. Returns where each window ended up; a window AX could not
 * find is missing from the result.
 */
export async function moveWindows(moves: Move[]): Promise<Map<number, Rect>> {
  const byPid = new Map<number, Move[]>();
  for (const m of moves) byPid.set(m.pid, [...(byPid.get(m.pid) ?? []), m]);
  const blocks = [...byPid].map(([pid, ms]) => {
    const steps = ms.map((m) => {
      const t = asString(m.title ?? "");
      const { from: f, to } = m;
      return `
      set i to my locate(p, ${f.x}, ${f.y}, ${f.width}, ${f.height}, ${t}, 4)
      if i > 0 then
        try
          tell application "System Events" to set position of window i of p to {${to.x}, ${to.y}}
          set i to my locate(p, ${to.x}, ${to.y}, ${f.width}, ${f.height}, ${t}, 400)
          if i > 0 then tell application "System Events" to set size of window i of p to {${to.width}, ${to.height}}
          set i to my locate(p, ${to.x}, ${to.y}, ${to.width}, ${to.height}, ${t}, 400)
          if i > 0 then
            tell application "System Events"
              set position of window i of p to {${to.x}, ${to.y}}
              set q to position of window i of p
              set z to size of window i of p
            end tell
            set out to out & "${m.id} " & (item 1 of q) & " " & (item 2 of q) & " " & (item 1 of z) & " " & (item 2 of z) & linefeed
          end if
        end try
      end if`;
    });
    return `
    try
      tell application "System Events" to set p to first process whose unix id is ${pid}
      ${steps.join("\n")}
    end try`;
  });
  const script = `
    on gap(a, b)
      if a > b then return a - b
      return b - a
    end gap

    on locate(p, fx, fy, fw, fh, t, limit)
      tell application "System Events"
        set ps to position of every window of p
        set ss to size of every window of p
        set ns to {}
        if t is not "" then set ns to name of every window of p
      end tell
      set best to 0
      set bestD to limit + 1
      repeat with i from 1 to count of ps
        try
          set {x, y} to item i of ps
          set {w, h} to item i of ss
          set d to (my gap(x, fx)) + (my gap(y, fy)) + (my gap(w, fw)) + (my gap(h, fh))
          if t is not "" then
            if (item i of ns) is not t then set d to d + 0.5
          end if
          if d < bestD then
            set best to i
            set bestD to d
          end if
        end try
      end repeat
      return best
    end locate

    set out to ""
    ${blocks.join("\n")}
    return out
  `;
  const raw = await osascript(script);
  const landed = new Map<number, Rect>();
  for (const line of raw.split("\n")) {
    const [id, x, y, width, height] = line.trim().split(/\s+/).map(Number);
    if (id !== undefined && height !== undefined && [id, x, y, width, height].every(Number.isFinite)) {
      landed.set(id, { x: x!, y: y!, width: width!, height: height! });
    }
  }
  return landed;
}

/**
 * Enumerate every display as an AX-space rect (top-left origin, excludes menu
 * bar and dock), in NSScreen.screens order.
 *
 * visibleFrame is in Cocoa coords (bottom-left origin, y-up, one global space).
 * We read each screen's visibleFrame plus the primary display's full frame
 * height, then flip in pure TS via cocoaFramesToAx. Secondary displays flip
 * against the *primary* height, which is why they land at negative AX y.
 */
export async function listScreens(): Promise<ScreenInfo[]> {
  const script = `
    ObjC.import('AppKit');
    ObjC.import('ColorSync');
    try {
      ObjC.bindFunction('CGDisplayCreateUUIDFromDisplayID', ['void*', ['unsigned int']]);
      ObjC.bindFunction('CFUUIDCreateString', ['id', ['void*', 'void*']]);
    } catch (e) {}
    const uuidOf = (id) => {
      try { return ObjC.unwrap($.CFUUIDCreateString($(), $.CGDisplayCreateUUIDFromDisplayID(id))) || ''; }
      catch (e) { return ''; }
    };
    const screens = $.NSScreen.screens;
    const main = $.NSScreen.mainScreen;
    let primaryH = 0;
    for (let i = 0; i < screens.count; i++) {
      const f = screens.objectAtIndex(i).frame;
      if (f.origin.x === 0 && f.origin.y === 0) { primaryH = f.size.height; break; }
    }
    if (primaryH === 0 && screens.count > 0) primaryH = screens.objectAtIndex(0).frame.size.height;
    const lines = [String(primaryH)];
    for (let i = 0; i < screens.count; i++) {
      const s = screens.objectAtIndex(i);
      const v = s.visibleFrame;
      const f = s.frame;
      const isMain = s.isEqual(main) ? 1 : 0;
      const isPrimary = (f.origin.x === 0 && f.origin.y === 0) ? 1 : 0;
      const did = s.deviceDescription.objectForKey("NSScreenNumber").js;
      lines.push([v.origin.x, v.origin.y, v.size.width, v.size.height, isMain, isPrimary, did,
                  f.origin.x, f.origin.y, f.size.width, f.size.height, uuidOf(did)].join('\\t'));
    }
    try {
      ObjC.import('CoreGraphics');
      const wins = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0));
      for (let i = 0; i < wins.count; i++) {
        const w = wins.objectAtIndex(i);
        if (w.objectForKey('kCGWindowLayer').js !== 24) continue;
        if (ObjC.unwrap(w.objectForKey('kCGWindowName')) !== 'Menubar') continue;
        const b = w.objectForKey('kCGWindowBounds');
        lines.push(['M', b.objectForKey('X').js, b.objectForKey('Y').js,
                    b.objectForKey('Width').js, b.objectForKey('Height').js].join('\\t'));
      }
    } catch (e) {}
    lines.join('\\n');
  `;
  const raw = await osascript(script, { language: "JavaScript" });
  const lines = raw.split("\n").filter((l) => l.length > 0);
  const primaryH = Number(lines[0] ?? 0);
  const num = (row: string[] | undefined, i: number): number => Number(row?.[i] ?? 0);
  const all = lines.slice(1).map((line) => line.split("\t"));
  const rows = all.filter((r) => r[0] !== "M");
  const menuBars = all
    .filter((r) => r[0] === "M")
    .map((r) => ({ x: num(r, 1), y: num(r, 2), width: num(r, 3), height: num(r, 4) }));
  const visibleFrames: CocoaRect[] = rows.map((r) => ({
    x: num(r, 0),
    y: num(r, 1),
    width: num(r, 2),
    height: num(r, 3),
  }));
  const fullFrames: CocoaRect[] = rows.map((r) => ({
    x: num(r, 7),
    y: num(r, 8),
    width: num(r, 9),
    height: num(r, 10),
  }));
  const rects = excludeMenuBars(cocoaFramesToAx(visibleFrames, primaryH), menuBars);
  const frames = cocoaFramesToAx(fullFrames, primaryH);
  return rects.map((rect, i) => ({
    index: i,
    displayId: num(rows[i], 6),
    uuid: rows[i]?.[11] ?? "",
    rect,
    frame: frames[i] ?? rect,
    isMain: rows[i]?.[4] === "1",
    isPrimary: rows[i]?.[5] === "1",
  }));
}

/**
 * Apply a parsed Ghostty palette to a single window via OSC sequences
 * written to its TTY. Per-window recoloring, no Ghostty config touched.
 *
 * Sequences:
 *   OSC 4;<n>;<color> ST   per palette index 0..15
 *   OSC 10;<color> ST       foreground
 *   OSC 11;<color> ST       background
 *   OSC 12;<color> ST       cursor
 *
 * ST is `\x1b\\`. One atomic write per TTY.
 */
export async function applyPaletteToTty(
  ttyPath: string,
  palette: ThemePalette,
): Promise<void> {
  const ST = "\x1b\\";
  const ESC = "\x1b]";
  const parts: string[] = [];
  for (let i = 0; i < 16; i++) parts.push(`${ESC}4;${i};${palette.ansi[i]}${ST}`);
  parts.push(`${ESC}10;${palette.foreground}${ST}`);
  parts.push(`${ESC}11;${palette.background}${ST}`);
  parts.push(`${ESC}12;${palette.cursor}${ST}`);
  await fs.writeFile(ttyPath, parts.join(""), { flag: "a" });
}

/**
 * Override just the background color of a window via OSC 11, written to its
 * TTY. Used to paint a per-group background on top of an applied theme.
 */
export async function applyBackgroundToTty(ttyPath: string, color: string): Promise<void> {
  await fs.writeFile(ttyPath, `\x1b]11;${color}\x1b\\`, { flag: "a" });
}

/**
 * Detect the active macOS appearance via `defaults read -g AppleInterfaceStyle`.
 * Returns "dark" when the key is "Dark", "light" when the key is absent
 * (defaults exits non-zero) or returns anything else.
 */
export async function currentAppearance(): Promise<Appearance> {
  try {
    const { stdout } = await execa("defaults", ["read", "-g", "AppleInterfaceStyle"], {
      reject: false,
    });
    return stdout.trim() === "Dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

/**
 * List available Ghostty theme names via the CLI.
 */
export async function listThemes(): Promise<string[]> {
  const { stdout } = await execa("ghostty", ["+list-themes"]);
  return stdout
    .split("\n")
    .map((s) => s.trim())
    .map((s) => s.replace(/\s*\([^)]*\)\s*$/, ""))
    .filter((s) => s.length > 0);
}

export interface WindowInfo {
  axIndex: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
}

/**
 * Snapshot every Ghostty top-level window via System Events.
 * Index is the AX 1-based position (z-order, frontmost first).
 */
/**
 * Every Ghostty window's title, frame and minimized flag in four bulk reads.
 * Walking the windows and asking each one for its properties costs a round
 * trip through Ghostty's accessibility tree per property per window, and with
 * busy panes that took about 17 s for 18 windows; the bulk form took 0.4 s.
 * Returns undefined if the bulk read fails or the lists disagree (a window
 * opened or closed between reads), so callers fall back to the loop.
 */
async function bulkWindowRows(): Promise<string[][] | undefined> {
  const script = `
    tell application "System Events"
      tell process "${GHOSTTY_APP_NAME}"
        set ns to name of every window
        set ps to position of every window
        set ss to size of every window
        set ms to value of attribute "AXMinimized" of every window
      end tell
    end tell
    set n to count of ns
    if (count of ps) is not n or (count of ss) is not n or (count of ms) is not n then error "window count changed"
    set out to ""
    repeat with i from 1 to n
      set t to item i of ns
      if t is missing value then set t to ""
      set p to item i of ps
      set sz to item i of ss
      set out to out & i & tab & t & tab & (item 1 of p) & tab & (item 2 of p) & tab & (item 1 of sz) & tab & (item 2 of sz) & tab & ((item i of ms) as string) & "\\n"
    end repeat
    return out
  `;
  try {
    return parseTsv(await osascript(script));
  } catch {
    return undefined;
  }
}

export async function listAllWindows(): Promise<WindowInfo[]> {
  const bulk = await bulkWindowRows();
  const rows = bulk ?? parseTsv(await osascript(LIST_WINDOWS_LOOP));
  return rows.map((row) => ({
    axIndex: Number(row[0]),
    title: row[1] ?? "",
    x: Number(row[2]),
    y: Number(row[3]),
    width: Number(row[4]),
    height: Number(row[5]),
    minimized: row[6] === "true",
  }));
}

const LIST_WINDOWS_LOOP = `
    tell application "System Events"
      tell process "${GHOSTTY_APP_NAME}"
        set out to ""
        set i to 0
        repeat with w in windows
          set i to i + 1
          set t to ""
          try
            set t to name of w
          end try
          set px to "?"
          set py to "?"
          try
            set p to position of w
            set px to (item 1 of p as string)
            set py to (item 2 of p as string)
          end try
          set sw to "?"
          set sh to "?"
          try
            set sz to size of w
            set sw to (item 1 of sz as string)
            set sh to (item 2 of sz as string)
          end try
          set m to "?"
          try
            set m to (value of attribute "AXMinimized" of w) as string
          end try
          set out to out & i & tab & t & tab & px & tab & py & tab & sw & tab & sh & tab & m & "\\n"
        end repeat
        return out
      end tell
    end tell
  `;

export interface ProbeRow {
  axIndex: number;
  /**
   * Ghostty's window id, when resolvable. Ghostty 1.3.x only exposes its key
   * window to AppleScript, so this is usually absent — targeting relies on
   * ttyPath + AX index, not this. Used opportunistically by `restore --rebind`.
   */
  ghosttyId?: string;
  ttyPath: string;
  command: string;
  cwd?: string;
}

/**
 * Brand every Ghostty child TTY with a unique sentinel title, then resolve
 * each Ghostty window's id, AX index, tty, and foreground command.
 *
 * Stamps temporarily clobber window titles; the shell or Claude Code resets
 * them on the next prompt redraw / title update.
 */
export async function probeWindows(): Promise<ProbeRow[]> {
  const pid = await ghosttyPid();
  if (pid === undefined) return [];

  const { stdout: psOut } = await execa("ps", ["-axo", "pid,ppid,tty,command"]);
  type Proc = { pid: number; ppid: number; tty: string; command: string };
  const procs: Proc[] = [];
  for (const line of psOut.split("\n").slice(1)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3]!, command: m[4]! });
  }

  const childTtys = new Set<string>();
  for (const p of procs) if (p.ppid === pid && /^ttys\d+/.test(p.tty)) childTtys.add(p.tty);

  const ttys = [...childTtys].sort();
  if (ttys.length === 0) return [];

  // Multi-round probe: in each round write sentinels to unmapped ttys, read AX
  // + Ghostty dict, accumulate. Other apps (Claude Code, shell prompts) race
  // with us writing their own OSC 2, so one pass often misses windows whose
  // owners are actively reasserting titles.
  const ttyToGhId = new Map<string, string>();
  const ttyToAx = new Map<string, number>();
  // Ghostty's scripting dict mirror of NSWindow.title can lag AX by a frame or
  // two; 300ms gives both updates time to propagate. 5 rounds = 1.5s max.
  const MAX_ROUNDS = 5;
  const ROUND_DELAY_MS = 300;
  const sentinelPattern = /⌬probe:(ttys\d+):/;

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const remaining = ttys.filter((t) => !ttyToGhId.has(t) || !ttyToAx.has(t));
      if (remaining.length === 0) break;

      const stamp = `${Date.now().toString(36)}r${round}`;
      // Burst: write the sentinel 3× per tty so we're more likely to be the
      // "last write" when titles are being contested (e.g. Claude Code reasserts
      // its title every few hundred ms).
      const payload = (t: string) =>
        `\x1b]2;⌬probe:${t}:${stamp}\x1b\\`.repeat(3);
      await Promise.all(
        remaining.map((t) =>
          fs.writeFile(`/dev/${t}`, payload(t), { flag: "a" }).catch(() => undefined),
        ),
      );
      await new Promise((r) => setTimeout(r, ROUND_DELAY_MS));

      const ghScript = `
        tell application id "${GHOSTTY_BUNDLE_ID}"
          set out to ""
          repeat with w in windows
            set nm to (name of w as string)
            if nm contains "⌬probe:" then
              set out to out & (id of w as string) & (ASCII character 9) & nm & "\\n"
            end if
          end repeat
          return out
        end tell
      `;
      const axScript = `
        tell application "System Events"
          tell process "${GHOSTTY_APP_NAME}"
            set out to ""
            set i to 0
            repeat with w in windows
              set i to i + 1
              set nm to ""
              try
                set nm to name of w
              end try
              if nm contains "⌬probe:" then
                set out to out & i & tab & nm & "\\n"
              end if
            end repeat
            return out
          end tell
        end tell
      `;
      const [ghRaw, axRaw] = await Promise.all([osascript(ghScript), osascript(axScript)]);
      for (const [id, name] of parseTsv(ghRaw)) {
        const m = sentinelPattern.exec(name ?? "");
        if (m && id) ttyToGhId.set(m[1]!, id);
      }
      for (const [idxStr, name] of parseTsv(axRaw)) {
        const m = sentinelPattern.exec(name ?? "");
        if (m && idxStr) ttyToAx.set(m[1]!, Number(idxStr));
      }
    }
  } catch (err) {
    await Promise.all(
      ttys.map((t) => fs.writeFile(`/dev/${t}`, `\x1b]2;${t}\x1b\\`, { flag: "a" }).catch(() => undefined)),
    );
    throw err;
  }

  // Deepest PID per tty = foreground command (latest fork).
  const deepest = new Map<string, Proc>();
  for (const p of procs) {
    if (!/^ttys\d+/.test(p.tty)) continue;
    const cur = deepest.get(p.tty);
    if (!cur || p.pid > cur.pid) deepest.set(p.tty, p);
  }

  const cwds = await cwdsForPids([...deepest.values()].map((p) => p.pid));

  // Cleanup: every tty we wrote a probe sentinel to gets a readable label
  // written back, so minimized-window Dock tooltips don't show "⌬probe:…".
  // Active shells / Claude will reassert their own titles within ms; idle
  // and minimized windows will see this label until something else writes.
  await Promise.all(
    ttys.map((tty) => {
      const proc = deepest.get(tty);
      const cwd = proc ? cwds.get(proc.pid) : undefined;
      const label = cwd ? basename(cwd) : tty;
      return fs
        .writeFile(`/dev/${tty}`, `\x1b]2;${label}\x1b\\`, { flag: "a" })
        .catch(() => undefined);
    }),
  );

  const rows: ProbeRow[] = [];
  for (const tty of ttys) {
    const ghId = ttyToGhId.get(tty);
    const axIdx = ttyToAx.get(tty);
    // The AX index (resolved via the System-Events sentinel match) is the
    // identity we actually target by. Ghostty 1.3.x only reports its key
    // window, so ghId is usually absent — don't drop a window for lacking it.
    if (axIdx === undefined) continue;
    const proc = deepest.get(tty);
    rows.push({
      axIndex: axIdx,
      ...(ghId ? { ghosttyId: ghId } : {}),
      ttyPath: `/dev/${tty}`,
      command: proc?.command ?? "",
      ...(proc && cwds.get(proc.pid) ? { cwd: cwds.get(proc.pid)! } : {}),
    });
  }
  return rows.sort((a, b) => a.axIndex - b.axIndex);
}

/**
 * Foreground command per TTY (the deepest / latest-forked process), e.g.
 * `claude --resume <uuid>` or `-/bin/zsh`. Used by `gather` to tell the user
 * how to recover a window that's stranded on another Space.
 */
export async function foregroundCommandsByTty(
  ttyPaths: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ttyPaths.length === 0) return out;
  const wanted = new Set(ttyPaths.map((p) => p.replace(/^\/dev\//, "")));
  const { stdout } = await execa("ps", ["-axo", "pid,tty,command"]);
  const deepest = new Map<string, { pid: number; command: string }>();
  for (const line of stdout.split("\n").slice(1)) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const tty = m[2]!;
    if (!wanted.has(tty)) continue;
    const pid = Number(m[1]);
    const cur = deepest.get(tty);
    if (!cur || pid > cur.pid) deepest.set(tty, { pid, command: m[3]! });
  }
  for (const [tty, v] of deepest) out.set(`/dev/${tty}`, v.command);
  return out;
}

async function cwdsForPids(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  try {
    // Absolute path: /usr/sbin is missing from sterile PATHs (Alfred, launchd
    // variants) and a silent lsof miss collapses every repo to "home".
    const { stdout } = await execa(
      "/usr/sbin/lsof",
      ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")],
      { reject: false },
    );
    let currentPid: number | undefined;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) {
        currentPid = Number(line.slice(1));
      } else if (line.startsWith("n") && currentPid !== undefined) {
        const path = line.slice(1);
        if (path.startsWith("/")) out.set(currentPid, path);
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export interface GhosttyWindowSnapshot {
  ghosttyId: string;
  title: string;
  cwd: string;
}

/**
 * Read each Ghostty window's id, title, and working directory via Ghostty's
 * own scripting dictionary. No OSC writes, no race — useful when probe is
 * losing to apps like Claude Code that aggressively re-assert OSC 2 titles.
 *
 * Returns the working directory of each window's *selected tab's focused
 * terminal* (Ghostty exposes `working directory` on the terminal surface).
 */
export async function listGhosttyWindowsNative(): Promise<GhosttyWindowSnapshot[]> {
  const script = `
    tell application id "${GHOSTTY_BUNDLE_ID}"
      set out to ""
      repeat with w in windows
        set wid to (id of w as string)
        set wname to (name of w as string)
        set wcwd to ""
        try
          set wcwd to (working directory of focused terminal of selected tab of w as string)
        end try
        set out to out & wid & (ASCII character 9) & wname & (ASCII character 9) & wcwd & "\\n"
      end repeat
      return out
    end tell
  `;
  const raw = await osascript(script);
  return parseTsv(raw).map((row) => ({
    ghosttyId: row[0] ?? "",
    title: row[1] ?? "",
    cwd: row[2] ?? "",
  }));
}

/**
 * Snapshot the set of Ghostty window ids (via Ghostty's own dictionary).
 * Useful for the spawn-and-diff pattern: capture before, spawn, diff after.
 */
export async function listGhosttyIds(): Promise<Set<string>> {
  const script = `
    tell application id "${GHOSTTY_BUNDLE_ID}"
      set out to ""
      repeat with w in windows
        set out to out & (id of w as string) & "\\n"
      end repeat
      return out
    end tell
  `;
  const raw = await osascript(script);
  return new Set(
    raw
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

/** Run an AppleScript file via osascript. */
export async function runScriptFile(path: string): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("seance: AppleScript execution requires macOS");
  }
  await execa("osascript", [path]);
}

export interface WindowState {
  rect: Rect;
  minimized: boolean;
  /** Stacking position as macOS lists it: 0 is the frontmost window. */
  order: number;
}

export async function currentRectsByTty(
  targets: Array<{ ttyPath: string; label?: string }>,
): Promise<Map<string, Rect>> {
  const states = await windowStatesByTty(targets);
  return new Map([...states].map(([ttyPath, state]) => [ttyPath, state.rect]));
}

/**
 * Read the current frame and minimized state of each window identified by
 * ttyPath. Uses the same sentinel-via-TTY trick as setWindowBounds, but only
 * reads instead of moves. Missing entries mean the window couldn't be located.
 *
 * Reading clobbers the title with a sentinel, so afterwards we restore a
 * readable label (the caller-supplied `label`, e.g. the repo, falling back to
 * the tty basename) — otherwise idle windows are left wearing "⎈seance-read:…".
 */
export async function windowStatesByTty(
  targets: Array<{ ttyPath: string; label?: string }>,
): Promise<Map<string, WindowState>> {
  const result = new Map<string, WindowState>();
  if (targets.length === 0) return result;

  const stamp = Date.now().toString(36);
  const stamped = targets.map((t, i) => ({
    ttyPath: t.ttyPath,
    label: t.label,
    sentinel: `⎈seance-read:${stamp}:${i}`,
  }));

  try {
    await Promise.all(
      stamped.map((s) =>
        fs.writeFile(s.ttyPath, `\x1b]2;${s.sentinel}\x1b\\`, { flag: "a" }).catch(() => undefined),
      ),
    );
    await new Promise((r) => setTimeout(r, 200));

    const script = `
      tell application "System Events"
        tell process "${GHOSTTY_APP_NAME}"
          set out to ""
          repeat with w in windows
            set nm to ""
            try
              set nm to name of w
            end try
            if nm contains "⎈seance-read:" then
              set px to "?"
              set py to "?"
              try
                set p to position of w
                set px to (item 1 of p as string)
                set py to (item 2 of p as string)
              end try
              set sw to "?"
              set sh to "?"
              try
                set sz to size of w
                set sw to (item 1 of sz as string)
                set sh to (item 2 of sz as string)
              end try
              set m to "?"
              try
                set m to (value of attribute "AXMinimized" of w) as string
              end try
              set out to out & nm & tab & px & tab & py & tab & sw & tab & sh & tab & m & "\\n"
            end if
          end repeat
          return out
        end tell
      end tell
    `;
    const bulk = await bulkWindowRows();
    const rows = bulk ? bulk.map((r) => r.slice(1)) : parseTsv(await osascript(script));
    const bySentinel = new Map(stamped.map((s) => [s.sentinel, s.ttyPath]));
    for (const [order, row] of rows.entries()) {
      const [name, x, y, w, h, m] = row;
      if (!name) continue;
      const idx = name.indexOf("⎈seance-read:");
      if (idx < 0) continue;
      const sent = name.slice(idx);
      const ttyPath = bySentinel.get(sent);
      if (!ttyPath) continue;
      const rect = { x: Number(x), y: Number(y), width: Number(w), height: Number(h) };
      // A minimized window can refuse `position of w`; the reads are wrapped in
      // `try` so one such window can't abort the whole enumeration and hand
      // `gather`/`save` an empty result. An unreadable frame means minimized.
      const readable = Object.values(rect).every(Number.isFinite);
      result.set(ttyPath, { rect, minimized: m === "true" || !readable, order });
    }
  } finally {
    // Restore a readable title — the sentinel must not linger on idle windows.
    await Promise.all(
      stamped.map((s) => {
        const label = s.label ?? s.ttyPath.replace(/^\/dev\//, "");
        return fs.writeFile(s.ttyPath, `\x1b]2;${label}\x1b\\`, { flag: "a" }).catch(() => undefined);
      }),
    );
  }

  return result;
}

/**
 * Heuristic: does this title look like a default shell prompt (cwd-derived)
 * rather than something meaningful the user set?
 *
 * If yes, don't fossilize it in saved state — restored windows should derive
 * fresh titles from the new shell rather than wearing the old cwd's name.
 */
export function looksLikeShellDefaultTitle(title: string | undefined, cwd?: string): boolean {
  if (!title) return true;
  const t = title.trim();
  if (!t) return true;
  // bare path or ~/path
  if (/^~?\/.+$/.test(t)) return true;
  // user@host:path
  if (/^[\w.-]+@[\w.-]+:.+$/.test(t)) return true;
  if (cwd) {
    const home = process.env.HOME ?? "";
    const tilde = home ? cwd.replace(new RegExp("^" + escapeRegExp(home)), "~") : cwd;
    const base = cwd.split("/").pop() ?? "";
    if (t === cwd || t === tilde || (base && t === base)) return true;
  }
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function ghosttyPid(): Promise<number | undefined> {
  try {
    const { stdout } = await execa("ps", ["-axo", "pid,command"]);
    for (const line of stdout.split("\n")) {
      if (line.includes("/Ghostty.app/Contents/MacOS/")) {
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (Number.isFinite(pid)) return pid;
      }
    }
  } catch {
    /* fall through */
  }
  return undefined;
}

function parseTsv(raw: string): string[][] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split("\t"));
}
