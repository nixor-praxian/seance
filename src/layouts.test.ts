import { describe, it, expect } from "vitest";
import {
  sizeTook,
  backoffSize,
  readableArea,
  growGridToFit,
  parseGrid,
  parseCustomColumns,
  tileGrid,
  tileCustomColumns,
  tile,
  cocoaFramesToAx,
  excludeMenuBars,
} from "./layouts.js";
import type { Rect } from "./types.js";

const screen: Rect = { x: 0, y: 0, width: 1000, height: 800 };

describe("readableArea", () => {
  const EXT = { x: 0, y: 0, width: 1920, height: 1050 };

  it("centres a lone pane at the readable width instead of filling the display", () => {
    expect(readableArea(EXT, 1, 960)).toEqual({ x: 480, y: 0, width: 960, height: 1050 });
    expect(readableArea({ x: 0, y: 33, width: 1728, height: 1044 }, 1, 960)).toEqual({
      x: 384,
      y: 33,
      width: 960,
      height: 1044,
    });
  });

  it("leaves the display alone once the columns are no wider than the cap", () => {
    expect(readableArea(EXT, 2, 960)).toEqual(EXT);
    expect(readableArea(EXT, 6, 960)).toEqual(EXT);
  });

  it("does nothing when the cap is off", () => {
    expect(readableArea(EXT, 1, 0)).toEqual(EXT);
  });
});

describe("backoffSize", () => {
  it("asks for the cell minus a growing multiple of a small overshoot", () => {
    expect(backoffSize(480, 9, 1)).toBe(471);
    expect(backoffSize(480, 9, 3)).toBe(453);
  });

  it("leaves a size that did not overshoot alone", () => {
    expect(backoffSize(480, 0, 3)).toBe(480);
    expect(backoffSize(480, 1, 3)).toBe(480);
  });

  it("never halves a column when the overshoot came from a stale read", () => {
    expect(backoffSize(480, 520, 1)).toBe(384);
    expect(backoffSize(384, 616, 3)).toBe(307);
  });
});

describe("growGridToFit", () => {
  it("leaves a grid that already holds the panes alone", () => {
    expect(growGridToFit({ cols: 3, rows: 2 }, 5)).toEqual({ cols: 3, rows: 2 });
    expect(growGridToFit({ cols: 5, rows: 1 }, 5)).toEqual({ cols: 5, rows: 1 });
    expect(growGridToFit({ cols: 4, rows: 1 }, 1)).toEqual({ cols: 4, rows: 1 });
  });

  it("grows along the long side, columns on a tie", () => {
    expect(growGridToFit({ cols: 5, rows: 1 }, 6)).toEqual({ cols: 6, rows: 1 });
    expect(growGridToFit({ cols: 1, rows: 5 }, 6)).toEqual({ cols: 1, rows: 6 });
    expect(growGridToFit({ cols: 3, rows: 2 }, 7)).toEqual({ cols: 4, rows: 2 });
    expect(growGridToFit({ cols: 2, rows: 2 }, 5)).toEqual({ cols: 3, rows: 2 });
    expect(growGridToFit({ cols: 1, rows: 1 }, 3)).toEqual({ cols: 3, rows: 1 });
  });
});

describe("parseGrid", () => {
  it("parses NxM", () => {
    expect(parseGrid("2x2")).toEqual({ cols: 2, rows: 2 });
    expect(parseGrid("2X4")).toEqual({ cols: 2, rows: 4 });
    expect(parseGrid("  3 x 1  ")).toEqual({ cols: 3, rows: 1 });
  });

  it("rejects bad input", () => {
    expect(() => parseGrid("2")).toThrow();
    expect(() => parseGrid("0x2")).toThrow();
    expect(() => parseGrid("2x0")).toThrow();
    expect(() => parseGrid("abc")).toThrow();
  });
});

describe("parseCustomColumns", () => {
  it("parses weights", () => {
    expect(parseCustomColumns("1,3")).toEqual([1, 3]);
    expect(parseCustomColumns("2, 1, 1")).toEqual([2, 1, 1]);
  });

  it("rejects non-positive weights", () => {
    expect(() => parseCustomColumns("1,0")).toThrow();
    expect(() => parseCustomColumns("-1,2")).toThrow();
    expect(() => parseCustomColumns("abc")).toThrow();
  });
});

describe("tileGrid", () => {
  it("tiles a 2x2 with no gap", () => {
    const rects = tileGrid(screen, { cols: 2, rows: 2 });
    expect(rects).toHaveLength(4);
    expect(rects[0]).toEqual({ x: 0, y: 0, width: 500, height: 400 });
    expect(rects[1]).toEqual({ x: 500, y: 0, width: 500, height: 400 });
    expect(rects[2]).toEqual({ x: 0, y: 400, width: 500, height: 400 });
    expect(rects[3]).toEqual({ x: 500, y: 400, width: 500, height: 400 });
  });

  it("tiles a 2x4 in row-major order", () => {
    const rects = tileGrid(screen, { cols: 2, rows: 4 });
    expect(rects).toHaveLength(8);
    expect(rects[0]?.y).toBe(0);
    expect(rects[1]?.y).toBe(0);
    expect(rects[2]?.y).toBe(200);
    expect(rects[7]).toEqual({ x: 500, y: 600, width: 500, height: 200 });
  });

  it("respects gap", () => {
    const rects = tileGrid(screen, { cols: 2, rows: 1 }, { gap: 10 });
    expect(rects[0]).toEqual({ x: 0, y: 0, width: 495, height: 800 });
    expect(rects[1]).toEqual({ x: 505, y: 0, width: 495, height: 800 });
  });

  it("respects padding", () => {
    const rects = tileGrid(screen, { cols: 1, rows: 1 }, { padding: 20 });
    expect(rects[0]).toEqual({ x: 20, y: 20, width: 960, height: 760 });
  });

  it("rounds to whole pixels", () => {
    const rects = tileGrid(screen, { cols: 3, rows: 1 });
    expect(rects.every((r) => Number.isInteger(r.x) && Number.isInteger(r.width))).toBe(true);
  });
});

describe("tileCustomColumns", () => {
  it("weights columns proportionally", () => {
    const rects = tileCustomColumns(screen, { cols: [1, 3] });
    expect(rects).toHaveLength(2);
    expect(rects[0]).toEqual({ x: 0, y: 0, width: 250, height: 800 });
    expect(rects[1]).toEqual({ x: 250, y: 0, width: 750, height: 800 });
  });

  it("supports multiple rows", () => {
    const rects = tileCustomColumns(screen, { cols: [1, 1], rows: 2 });
    expect(rects).toHaveLength(4);
    expect(rects[0]?.height).toBe(400);
    expect(rects[2]?.y).toBe(400);
  });
});

describe("tile dispatcher", () => {
  it("dispatches grid specs", () => {
    expect(tile(screen, { cols: 2, rows: 1 })).toHaveLength(2);
  });

  it("dispatches custom column specs", () => {
    expect(tile(screen, { cols: [1, 1, 1] })).toHaveLength(3);
  });
});

describe("cocoaFramesToAx", () => {
  // A 3-display arrangement: 1728x1117 Retina primary at Cocoa (0,0) with a 38px
  // menu bar, plus two 1920x1080 externals stacked above it in Cocoa space.
  const primaryFrameHeight = 1117;
  const visibleFrames = [
    { x: 0, y: 0, width: 1728, height: 1079 }, // primary (main), menu bar excluded
    { x: 829, y: 1117, width: 1920, height: 1080 }, // right external
    { x: -1091, y: 1117, width: 1920, height: 1080 }, // left external
  ];

  it("flips the primary against its full frame height (menu-bar offset)", () => {
    const [main] = cocoaFramesToAx(visibleFrames, primaryFrameHeight);
    expect(main).toEqual({ x: 0, y: 38, width: 1728, height: 1079 });
  });

  it("anchors secondary displays to the primary height, yielding negative y", () => {
    const out = cocoaFramesToAx(visibleFrames, primaryFrameHeight);
    expect(out[1]).toEqual({ x: 829, y: -1080, width: 1920, height: 1080 });
    expect(out[2]).toEqual({ x: -1091, y: -1080, width: 1920, height: 1080 });
  });

  it("preserves input order and length", () => {
    const out = cocoaFramesToAx(visibleFrames, primaryFrameHeight);
    expect(out).toHaveLength(3);
    expect(out.map((r) => r.x)).toEqual([0, 829, -1091]);
  });
});

describe("excludeMenuBars", () => {
  const main = { x: 0, y: 38, width: 1728, height: 1079 };
  const external = { x: 885, y: -1080, width: 1920, height: 1080 };
  const bars = [
    { x: 0, y: 0, width: 1728, height: 37 },
    { x: 885, y: -1080, width: 1920, height: 24 },
  ];

  it("shrinks an external whose visible frame still includes its menu bar", () => {
    expect(excludeMenuBars([external], bars)).toEqual([{ x: 885, y: -1056, width: 1920, height: 1056 }]);
  });

  it("leaves a display whose visible frame already excludes the bar", () => {
    expect(excludeMenuBars([main], bars)).toEqual([main]);
  });

  it("leaves a display with no menu bar", () => {
    expect(excludeMenuBars([external], [bars[0]!])).toEqual([external]);
  });
});

describe("sizeTook", () => {
  const want = { x: 0, y: 0, width: 640, height: 1050 };

  it("accepts Ghostty's cell snapping in either direction", () => {
    // Measured: 548x540 came back 548x602, and 432x1079 came back 443x1021.
    expect(sizeTook(want, { ...want, height: 1102 })).toBe(true);
    expect(sizeTook(want, { ...want, width: 611, height: 992 })).toBe(true);
  });

  it("rejects a window left at a fraction of its cell", () => {
    // A pane moved onto another display got its position but not its size:
    // six of sixteen panes sat at about a quarter height, reported as placed.
    expect(sizeTook(want, { ...want, height: 270 })).toBe(false);
    expect(sizeTook(want, { ...want, width: 300 })).toBe(false);
  });
});
