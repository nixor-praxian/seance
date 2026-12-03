import type { Rect } from "./types.js";
import { contrastRatio } from "./contrast.js";

export interface PanelScreen {
  index: number;
  label: string;
  frame: Rect;
}

export type PanelPaneState = "active" | "minimized" | "hidden";

export interface PanelPane {
  tty: string;
  repo: string;
  command: string;
  state: PanelPaneState;
  rect?: Rect;
  bg?: string;
  /** Stacking position, 0 frontmost. */
  order?: number;
}

export interface PanelModel {
  screens: PanelScreen[];
  panes: PanelPane[];
}

export interface PanelControls {
  status: string;
  arrangements: string[];
  pinned: string[];
  maxPaneWidth: number;
  minPaneWidth: number;
}

export const MAX_WIDTH_CHOICES = [0, 720, 840, 960, 1200, 1440];
export const MIN_WIDTH_CHOICES = [280, 320, 384, 440];

const FOCUS = "#focus=";

/** The tty a clicked map link points at, from the web view's URL. */
export function parseFocusUrl(url: string): string | undefined {
  const i = url.indexOf(FOCUS);
  if (i < 0) return undefined;
  const tty = decodeURIComponent(url.slice(i + FOCUS.length));
  return /^ttys?\d+$/.test(tty) ? tty : undefined;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function textOn(bg: string): string {
  return contrastRatio(bg, "#ffffff") >= contrastRatio(bg, "#111111") ? "#ffffff" : "#111111";
}

function ttyName(path: string): string {
  return path.replace(/^\/dev\//, "");
}

function shortCommand(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return first.split("/").pop() ?? first;
}

function centreOn(rect: Rect, screens: PanelScreen[]): PanelScreen | undefined {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return screens.find(
    (s) => cx >= s.frame.x && cx < s.frame.x + s.frame.width && cy >= s.frame.y && cy < s.frame.y + s.frame.height,
  );
}

function onMap(model: PanelModel): PanelPane[] {
  return model.panes.filter((p) => p.state === "active" && p.rect && centreOn(p.rect, model.screens));
}

/**
 * Panes almost entirely covered by windows in front of them: drawn where they
 * are, nobody could see or click them, so the panel lists them as well.
 * Coverage is sampled on an 8x8 grid, which is plenty to tell "buried" from
 * "peeking out".
 */
export function buriedPanes(model: PanelModel): Set<string> {
  const shown = onMap(model);
  const buried = new Set<string>();
  const N = 8;
  for (const p of shown) {
    const r = p.rect!;
    const z = p.order ?? Number.MAX_SAFE_INTEGER;
    const front = shown.filter((q) => q !== p && (q.order ?? Number.MAX_SAFE_INTEGER) < z);
    if (front.length === 0) continue;
    let covered = 0;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const x = r.x + ((i + 0.5) * r.width) / N;
        const y = r.y + ((j + 0.5) * r.height) / N;
        if (front.some((q) => x >= q.rect!.x && x < q.rect!.x + q.rect!.width && y >= q.rect!.y && y < q.rect!.y + q.rect!.height)) covered++;
      }
    }
    if (covered >= N * N * 0.9) buried.add(p.tty);
  }
  return buried;
}

/**
 * Every display drawn to scale where macOS has it, every visible pane on it in
 * its repo's painted background. A pane is a link: the panel focuses it.
 */
export function renderMapHtml(model: PanelModel): string {
  const { screens } = model;
  if (screens.length === 0) return page("<p class=empty>No displays found.</p>");
  const minX = Math.min(...screens.map((s) => s.frame.x));
  const minY = Math.min(...screens.map((s) => s.frame.y));
  const maxX = Math.max(...screens.map((s) => s.frame.x + s.frame.width));
  const maxY = Math.max(...screens.map((s) => s.frame.y + s.frame.height));
  const w = maxX - minX;
  const h = maxY - minY;
  const unit = Math.max(w / 640, h / 300);
  const fs = Math.round(12 * unit);
  const pad = Math.round(fs * 0.5);

  const out: string[] = [];
  for (const s of screens) {
    const f = s.frame;
    out.push(
      `<rect class="screen" x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}"><title>${esc(s.label)}</title></rect>`,
    );
  }
  const shown = onMap(model);
  const buried = buriedPanes(model);
  const backToFront = [...shown].sort((a, b) => (b.order ?? Number.MAX_SAFE_INTEGER) - (a.order ?? Number.MAX_SAFE_INTEGER));
  for (const p of backToFront) {
    const r = p.rect!;
    const bg = p.bg ?? "#808080";
    const fg = textOn(bg);
    const tty = ttyName(p.tty);
    out.push(
      `<a href="${FOCUS}${esc(tty)}"><title>${esc(`${p.repo} (${shortCommand(p.command)}, ${tty}): click to focus`)}</title>` +
        `<svg x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}">` +
        `<rect class="pane" width="100%" height="100%" fill="${esc(bg)}"/>` +
        `<text x="${pad}" y="${pad + fs}" font-size="${fs}" fill="${fg}" font-weight="600">${esc(p.repo)}</text>` +
        `<text x="${pad}" y="${pad + fs * 2.2}" font-size="${Math.round(fs * 0.85)}" fill="${fg}" opacity=".75">${esc(shortCommand(p.command))}</text>` +
        `</svg></a>`,
    );
  }
  for (const s of screens) {
    const f = s.frame;
    const label = esc(s.label);
    const bw = Math.round(fs * 0.62 * s.label.length + fs);
    out.push(
      `<g class="badge"><rect x="${f.x + pad}" y="${f.y + f.height - pad - fs * 1.5}" width="${bw}" height="${fs * 1.5}" rx="${fs * 0.4}"/>` +
        `<text x="${f.x + pad + fs * 0.5}" y="${f.y + f.height - pad - fs * 0.45}" font-size="${fs}">${label}</text></g>`,
    );
  }

  const offMap = model.panes.filter((p) => !shown.includes(p) || buried.has(p.tty));
  const reasonOf = (p: PanelPane): string =>
    buried.has(p.tty)
      ? "Behind other windows"
      : p.state === "minimized"
        ? "Minimized"
        : p.state === "hidden"
          ? "On another Space or in a tab"
          : "Off screen";
  const groups = new Map<string, Map<string, PanelPane[]>>();
  for (const p of offMap) {
    const byRepo = groups.get(reasonOf(p)) ?? new Map<string, PanelPane[]>();
    byRepo.set(p.repo, [...(byRepo.get(p.repo) ?? []), p]);
    groups.set(reasonOf(p), byRepo);
  }
  const chips = [...groups.entries()]
    .map(([reason, byRepo]) => {
      const items = [...byRepo.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([repo, panes]) => {
          const first = panes[0]!;
          const bg = first.bg ?? "#808080";
          const count = panes.length > 1 ? ` <span>×${panes.length}</span>` : "";
          return `<a class="chip" href="${FOCUS}${esc(ttyName(first.tty))}" style="background:${esc(bg)};color:${textOn(bg)}" title="click to focus">${esc(repo)}${count}</a>`;
        })
        .join("");
      return `<div class="off"><b>${esc(reason)}</b>${items}</div>`;
    })
    .join("");

  return page(
    `<svg viewBox="${minX} ${minY} ${w} ${h}" preserveAspectRatio="xMidYMid meet">${out.join("")}</svg>` +
      chips,
  );
}

function page(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:light dark}
html,body{margin:0;height:100%;background:transparent;font:12px -apple-system,system-ui,sans-serif;overflow:hidden;display:flex;flex-direction:column}
svg{flex:1;min-height:0;width:100%;display:block}
.screen{fill:rgba(127,127,127,.14);stroke:rgba(127,127,127,.6);stroke-width:1;vector-effect:non-scaling-stroke}
.pane{stroke:rgba(0,0,0,.45);stroke-width:1;vector-effect:non-scaling-stroke}
a:hover .pane{stroke:#0a84ff;stroke-width:3}
.badge rect{fill:rgba(0,0,0,.55)}
.badge text{fill:#fff}
text{font-family:-apple-system,system-ui,sans-serif;pointer-events:none}
.off{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:6px 2px 0}
.off b{font-weight:500;opacity:.7;margin-right:2px}
.chip{border-radius:10px;padding:2px 8px;text-decoration:none;font-weight:600}
.chip span{font-weight:400;opacity:.75}
.empty{margin:auto;opacity:.6}
</style></head><body>${body}</body></html>`;
}

function widthItems(choices: number[], current: number, off: string): Array<{ text: string; value: string }> {
  const values = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
  return values.map((v) => ({ text: v === 0 ? off : `${v}px`, value: String(v) }));
}

/** The JSON Actions an Alfred UI script prints to refresh the whole panel. */
export function panelUpdate(model: PanelModel, controls: PanelControls): object {
  const none = (text: string) => [{ text, value: "" }];
  return {
    update: {
      relayout: true,
      ids: {
        status: { text: controls.status },
        map: { text: renderMapHtml(model) },
        arrangements: {
          items: controls.arrangements.length > 0
            ? controls.arrangements.map((n) => ({ text: n, value: n }))
            : none("no saved arrangements"),
        },
        pinned: {
          items: controls.pinned.length > 0
            ? controls.pinned.map((r) => ({ text: r, value: r }))
            : none("no pinned repos"),
        },
        maxwidth: {
          items: widthItems(MAX_WIDTH_CHOICES, controls.maxPaneWidth, "no cap"),
          selected: String(controls.maxPaneWidth),
        },
        minwidth: {
          items: widthItems(MIN_WIDTH_CHOICES, controls.minPaneWidth, "none"),
          selected: String(controls.minPaneWidth),
        },
      },
    },
  };
}

/** The panel's one-line summary of what is on screen. */
export function panelSummary(model: PanelModel): string {
  const repos = new Set(model.panes.map((p) => p.repo)).size;
  const minimized = model.panes.filter((p) => p.state === "minimized").length;
  const hidden = model.panes.filter((p) => p.state === "hidden").length;
  const buried = buriedPanes(model).size;
  const parts = [
    `${model.panes.length} pane(s)`,
    `${repos} repo(s)`,
    `${model.screens.length} display(s)`,
    ...(minimized > 0 ? [`${minimized} minimized`] : []),
    ...(hidden > 0 ? [`${hidden} on another Space or tab`] : []),
    ...(buried > 0 ? [`${buried} behind other windows`] : []),
  ];
  return parts.join(" · ");
}
