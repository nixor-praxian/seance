import { describe, it, expect } from "vitest";
import {
  appTally,
  emptyMemory,
  frameNear,
  leaveSetup,
  parseWindowsLine,
  pickLayout,
  pinRestorePoint,
  planBack,
  recordLayout,
  signatureFrames,
  type Layout,
  type LiveWindow,
  type WindowRecord,
} from "./back.js";

const LAPTOP = "AAAA:0,0,1512,982";
const DESK = "AAAA:0,0,1512,982|BBBB:-400,-1080,1920,1080";
const DESK_NEW_UUID = "AAAA:0,0,1512,982|CCCC:-400,-1080,1920,1080";

const win = (id: number, x: number, y: number, app = "Safari", pid = 100): WindowRecord => ({
  id,
  pid,
  app,
  frame: { x, y, width: 800, height: 600 },
});
const layout = (at: string, ...windows: WindowRecord[]): Layout => ({ at, windows });
const live = (w: WindowRecord, onScreen = true, frame = w.frame): LiveWindow => ({ ...w, frame, onScreen });

describe("signatureFrames", () => {
  it("reads each display's frame, negative origins included", () => {
    expect(signatureFrames(DESK)).toEqual([
      { x: 0, y: 0, width: 1512, height: 982 },
      { x: -400, y: -1080, width: 1920, height: 1080 },
    ]);
  });
});

describe("restore points", () => {
  it("freezes the last layout of a setup when it is left", () => {
    let mem = recordLayout(emptyMemory(), DESK, layout("t1", win(1, -300, -900)));
    mem = leaveSetup(mem, DESK);
    mem = recordLayout(mem, LAPTOP, layout("t2", win(1, 10, 10)));
    // Reconnect: the piled-up layout is recorded under the desk again.
    mem = recordLayout(mem, DESK, layout("t3", win(1, 10, 10)));
    const picked = pickLayout(mem, DESK);
    expect(picked?.kind).toBe("restore point");
    expect(picked?.layout.windows[0]?.frame.x).toBe(-300);
  });

  it("leaving a setup it never recorded changes nothing", () => {
    const mem = emptyMemory();
    expect(leaveSetup(mem, DESK)).toBe(mem);
  });

  it("finds a restore point recorded under the same geometry with another display UUID", () => {
    let mem = recordLayout(emptyMemory(), DESK, layout("t1", win(1, -300, -900)));
    mem = leaveSetup(mem, DESK);
    const picked = pickLayout(mem, DESK_NEW_UUID);
    expect(picked?.sig).toBe(DESK);
  });

  it("falls back to the live snapshot when the setup was never left", () => {
    const mem = recordLayout(emptyMemory(), DESK, layout("t1", win(1, -300, -900)));
    expect(pickLayout(mem, DESK)?.kind).toBe("latest");
    expect(pickLayout(mem, LAPTOP)).toBeUndefined();
  });

  it("a manual save becomes the restore point at once", () => {
    const mem = pinRestorePoint(emptyMemory(), DESK, layout("t1", win(1, 5, 5)));
    expect(pickLayout(mem, DESK)?.kind).toBe("restore point");
  });

  it("keeps only the most recently used setups", () => {
    let mem = emptyMemory();
    for (let i = 0; i < 5; i++) mem = recordLayout(mem, `S${i}:0,0,${i},1`, layout(`t${i}`), 3);
    expect(Object.keys(mem.setups).sort()).toEqual(["S2:0,0,2,1", "S3:0,0,3,1", "S4:0,0,4,1"]);
  });
});

describe("planBack", () => {
  const screens = signatureFrames(DESK);

  it("moves a window macOS displaced and leaves one already in place", () => {
    const a = win(1, -300, -900);
    const b = win(2, 100, 100);
    const plan = planBack(layout("t", a, b), [live(a, true, { ...a.frame, x: 20, y: 30 }), live(b)], screens);
    expect(plan.moves).toEqual([
      { id: 1, pid: 100, app: "Safari", from: { ...a.frame, x: 20, y: 30 }, to: a.frame },
    ]);
    expect(plan.inPlace.map((w) => w.id)).toEqual([2]);
  });

  it("reports windows it cannot reach instead of moving them", () => {
    const closed = win(1, 0, 0);
    const relaunched = win(2, 0, 0);
    const otherSpace = win(3, 0, 0);
    const lostDisplay = win(4, 4000, 0);
    const plan = planBack(
      layout("t", closed, relaunched, otherSpace, lostDisplay),
      [{ ...live(relaunched), pid: 999 }, live(otherSpace, false, { ...otherSpace.frame, x: 50 }), live(lostDisplay, true, otherSpace.frame)],
      screens,
    );
    expect(plan.gone.map((w) => w.id)).toEqual([1, 2]);
    expect(plan.offScreen.map((w) => w.id)).toEqual([3]);
    expect(plan.noDisplay.map((w) => w.id)).toEqual([4]);
    expect(plan.moves).toEqual([]);
  });

  it("carries the live title so the mover can tell twin windows apart", () => {
    const a = win(1, -300, -900);
    const plan = planBack(layout("t", a), [{ ...live(a, true, { ...a.frame, x: 0 }), title: "Inbox" }], screens);
    expect(plan.moves[0]?.title).toBe("Inbox");
  });
});

describe("parseWindowsLine", () => {
  it("reads the helper's window line and skips malformed rows", () => {
    const line = `W ${JSON.stringify({ s: DESK, w: [[7, 100, "Notes", 1, 2, 3, 4], ["x"], [8, 1, "A", 1, 2, 3]] })}`;
    expect(parseWindowsLine(line)).toEqual({
      sig: DESK,
      windows: [{ id: 7, pid: 100, app: "Notes", frame: { x: 1, y: 2, width: 3, height: 4 } }],
    });
  });

  it("ignores display lines and broken JSON", () => {
    expect(parseWindowsLine(DESK)).toBeUndefined();
    expect(parseWindowsLine("W {nope")).toBeUndefined();
  });
});

describe("appTally", () => {
  it("counts windows per app, most first", () => {
    expect(appTally([{ app: "Notes" }, { app: "Safari" }, { app: "Safari" }])).toBe("Safari ×2, Notes");
  });
});

describe("frameNear", () => {
  const want = { x: 883, y: -2130, width: 640, height: 1050 };
  it("counts a window put back only when its size took as well as its origin", () => {
    expect(frameNear({ ...want, width: 346, height: 1043 }, want, 40)).toBe(false);
    expect(frameNear({ ...want, x: 890, height: 1031 }, want, 40)).toBe(true);
    expect(frameNear(undefined, want, 40)).toBe(false);
  });
});
