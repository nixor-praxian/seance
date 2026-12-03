import { describe, it, expect } from "vitest";
import { buriedPanes, parseFocusUrl, renderMapHtml, panelUpdate, panelSummary, type PanelModel } from "./panel.js";

const MODEL: PanelModel = {
  screens: [
    { index: 0, label: "1 main", frame: { x: 0, y: 0, width: 1512, height: 982 } },
    { index: 1, label: "2", frame: { x: 0, y: -1440, width: 2560, height: 1440 } },
  ],
  panes: [
    { tty: "/dev/ttys007", repo: "zephyr", command: "claude --resume x", state: "active", rect: { x: 0, y: 30, width: 756, height: 950 }, bg: "#1e1e2e" },
    { tty: "/dev/ttys008", repo: "maple", command: "-zsh", state: "active", rect: { x: 0, y: -1410, width: 960, height: 1400 }, bg: "#fdf6e3" },
    { tty: "/dev/ttys009", repo: "mercury", command: "zsh", state: "minimized", bg: "#282828" },
    { tty: "/dev/ttys010", repo: "<b>", command: "zsh", state: "active", rect: { x: 9000, y: 9000, width: 10, height: 10 } },
  ],
};

describe("parseFocusUrl", () => {
  it("reads the tty from a clicked pane link", () => {
    expect(parseFocusUrl("about:blank#focus=ttys007")).toBe("ttys007");
  });
  it("ignores anything that is not a pane link", () => {
    expect(parseFocusUrl("about:blank")).toBeUndefined();
    expect(parseFocusUrl("about:blank#focus=../../etc")).toBeUndefined();
  });
});

describe("renderMapHtml", () => {
  const html = renderMapHtml(MODEL);
  it("spans every display in one view box", () => {
    expect(html).toContain('viewBox="0 -1440 2560 2422"');
  });
  it("draws each visible pane in its painted background, linked to focus it", () => {
    expect(html).toContain('href="#focus=ttys007"');
    expect(html).toContain('fill="#1e1e2e"');
    expect(html).toContain('fill="#fdf6e3"');
  });
  it("picks readable label text for light and dark panes", () => {
    expect(html).toMatch(/fill="#1e1e2e"\/><text[^>]*fill="#ffffff"/);
    expect(html).toMatch(/fill="#fdf6e3"\/><text[^>]*fill="#111111"/);
  });
  it("lists panes it cannot draw, and says why", () => {
    expect(html).toMatch(/<b>Minimized<\/b><a[^>]*>mercury<\/a>/);
    expect(html).toMatch(/<b>Off screen<\/b><a[^>]*>&lt;b&gt;<\/a>/);
    expect(html).not.toMatch(/<a[^>]*><b><\/a>/);
  });
  it("still renders with no displays", () => {
    expect(renderMapHtml({ screens: [], panes: [] })).toContain("No displays found");
  });
});

describe("panelUpdate", () => {
  it("fills every control, keeping a custom width selectable", () => {
    const u = panelUpdate(MODEL, {
      status: "ok",
      arrangements: ["desk"],
      pinned: [],
      maxPaneWidth: 1000,
      minPaneWidth: 320,
    }) as { update: { ids: Record<string, any> } };
    const ids = u.update.ids;
    expect(ids.status.text).toBe("ok");
    expect(ids.arrangements.items).toEqual([{ text: "desk", value: "desk" }]);
    expect(ids.pinned.items[0].text).toBe("no pinned repos");
    expect(ids.maxwidth.selected).toBe("1000");
    expect(ids.maxwidth.items.map((i: { value: string }) => i.value)).toContain("1000");
    expect(ids.maxwidth.items[0].text).toBe("no cap");
  });
});

describe("panelSummary", () => {
  it("counts panes, repos, displays and what is off the map", () => {
    expect(panelSummary(MODEL)).toBe("4 pane(s) · 4 repo(s) · 2 display(s) · 1 minimized");
  });
});

describe("buriedPanes", () => {
  const screen = { index: 0, label: "0 main", frame: { x: 0, y: 0, width: 1000, height: 800 } };
  const pane = (tty: string, order: number, rect: { x: number; y: number; width: number; height: number }) => ({
    tty, repo: tty, command: "zsh", state: "active" as const, rect, order,
  });
  it("lists a pane hidden under the window in front of it, and draws the front one last", () => {
    const model = {
      screens: [screen],
      panes: [
        pane("/dev/ttys001", 1, { x: 100, y: 100, width: 300, height: 300 }),
        pane("/dev/ttys002", 0, { x: 0, y: 0, width: 1000, height: 800 }),
      ],
    };
    expect([...buriedPanes(model)]).toEqual(["/dev/ttys001"]);
    const html = renderMapHtml(model);
    expect(html.indexOf("#focus=ttys001")).toBeLessThan(html.indexOf("#focus=ttys002"));
    expect(html).toMatch(/<b>Behind other windows<\/b><a[^>]*>\/dev\/ttys001<\/a>/);
    expect(panelSummary(model)).toContain("1 behind other windows");
  });
  it("leaves side-by-side columns alone", () => {
    const model = {
      screens: [screen],
      panes: [
        pane("/dev/ttys001", 1, { x: 0, y: 0, width: 500, height: 800 }),
        pane("/dev/ttys002", 0, { x: 500, y: 0, width: 500, height: 800 }),
      ],
    };
    expect(buriedPanes(model).size).toBe(0);
  });
});

describe("off-map chips", () => {
  it("groups a repo's panes into one chip with a count", () => {
    const html = renderMapHtml({
      screens: [{ index: 0, label: "0", frame: { x: 0, y: 0, width: 100, height: 100 } }],
      panes: [1, 2, 3].map((n) => ({ tty: `/dev/ttys00${n}`, repo: "metis", command: "zsh", state: "minimized" as const })),
    });
    expect(html.match(/class="chip"/g)).toHaveLength(1);
    expect(html).toContain("metis <span>×3</span>");
  });
});
