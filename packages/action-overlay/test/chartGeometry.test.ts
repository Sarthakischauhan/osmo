import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  areaQuads,
  boardFrame,
  boardRect,
  diagramBoard,
  DIAGRAM_FIT_MIN_H,
  categoriesOf,
  chartTiming,
  decimalsOf,
  formatNumber,
  layoutCartesian,
  layoutLegend,
  layoutPie,
  niceStep,
  niceTicks,
  percentLabels,
  pieSlices,
  polar,
  scaleLinear,
  seriesColor,
  thinLabels,
  valueRange,
} from "../src/chartGeometry";
import type { Box } from "../src/diagram";
import { ChartEffect, ringSegmentGeometry } from "../src/scene/chart";
import { cameraDistance, FOV_DEGREES, type Stage } from "../src/scene/stage";
import { THEMES } from "../src/theme";
import { ANNOTATION_FADE_MS, ANNOTATION_HOLD_MS } from "../src/timeline";
import type { Annotation, ChartSeries } from "../src/types";

// There is no browser here: a 2D canvas that draws nothing and measures 6.5 px a character is enough to build the
// scene, and three's geometry, lines and math all run in node.
function stubContext(): unknown {
  return new Proxy({} as Record<string | symbol, unknown>, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === "measureText") return (s: string) => ({ width: String(s).length * 6.5 });
      if (typeof p === "string" && p.startsWith("create")) return () => ({ addColorStop() {} });
      return () => {};
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
}
vi.stubGlobal(
  "OffscreenCanvas",
  class {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext(): unknown {
      return stubContext();
    }
  },
);

const measure = (text: string, size: number): number => text.length * size * 0.55;
const content: Box = { x: 200, y: 150, w: 760, h: 380 };
const s = (name: string, ys: number[], xs?: string[]): ChartSeries => ({ name, points: ys.map((y, i) => ({ x: xs?.[i] ?? `Q${i + 1}`, y })) });

function within(b: { x: number; y: number; w: number; h: number }, box: Box, eps = 0.5): boolean {
  return b.x >= box.x - eps && b.y >= box.y - eps && b.x + b.w <= box.x + box.w + eps && b.y + b.h <= box.y + box.h + eps;
}

describe("nice numbers", () => {
  it("rounds a step up to 1, 2 or 5 times a power of ten", () => {
    expect(niceStep(0.7)).toBe(1);
    expect(niceStep(1.3)).toBe(2);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(7)).toBe(10);
    expect(niceStep(23)).toBe(50);
    expect(niceStep(0.013)).toBe(0.02);
    expect(niceStep(1800)).toBe(2000);
    expect(niceStep(0)).toBe(1);
  });

  it("knows how many decimals a step needs", () => {
    expect(decimalsOf(5)).toBe(0);
    expect(decimalsOf(0.2)).toBe(1);
    expect(decimalsOf(0.25)).toBe(2);
    expect(decimalsOf(0.05)).toBe(2);
  });

  it("covers the data with evenly spaced nice ticks", () => {
    const t = niceTicks(3, 97);
    expect(t.min).toBeLessThanOrEqual(3);
    expect(t.max).toBeGreaterThanOrEqual(97);
    expect(t.ticks[0]).toBe(t.min);
    expect(t.ticks[t.ticks.length - 1]).toBe(t.max);
    for (let i = 1; i < t.ticks.length; i++) expect(t.ticks[i]! - t.ticks[i - 1]!).toBeCloseTo(t.step);
    expect(t.ticks.length).toBeGreaterThanOrEqual(3);
    expect(t.ticks.length).toBeLessThanOrEqual(11);
  });

  it("spans negatives through zero", () => {
    const t = niceTicks(-42, 80);
    expect(t.min).toBeLessThanOrEqual(-42);
    expect(t.ticks).toContain(0);
  });

  it("writes decimal ticks without float noise", () => {
    const t = niceTicks(0, 0.7);
    expect(t.ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(niceTicks(0, 0.3, 3).ticks).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it("widens a flat range", () => {
    expect(niceTicks(0, 0)).toMatchObject({ min: 0, max: 1 });
    expect(niceTicks(5, 5).min).toBe(0);
    expect(niceTicks(-5, -5).max).toBe(0);
    expect(niceTicks(Number.NaN, Number.POSITIVE_INFINITY).ticks.length).toBeGreaterThan(1);
  });

  it("maps values linearly, either way round", () => {
    const y = scaleLinear(0, 100, 400, 100);
    expect(y(0)).toBe(400);
    expect(y(100)).toBe(100);
    expect(y(50)).toBe(250);
    expect(scaleLinear(3, 3, 7, 9)(3)).toBe(7);
  });
});

describe("formatNumber", () => {
  it("writes numbers compactly", () => {
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(950)).toBe("950");
    expect(formatNumber(1234)).toBe("1.2k");
    expect(formatNumber(12_400)).toBe("12k");
    expect(formatNumber(3_400_000)).toBe("3.4M");
    expect(formatNumber(2_000_000_000)).toBe("2B");
    expect(formatNumber(12.34)).toBe("12.3");
    expect(formatNumber(0.125)).toBe("0.13");
    expect(formatNumber(0.0042)).toBe("0.0042");
  });

  it("uses a true minus for negatives and never writes -0", () => {
    expect(formatNumber(-1500)).toBe("\u22121.5k");
    expect(formatNumber(-0.0000001, { step: 1 })).toBe("0");
  });

  it("puts the unit where it belongs", () => {
    expect(formatNumber(1200, { unit: "$" })).toBe("$1.2k");
    expect(formatNumber(-30, { unit: "$" })).toBe("\u2212$30");
    expect(formatNumber(42, { unit: "%" })).toBe("42%");
    expect(formatNumber(21, { unit: "°" })).toBe("21°");
    expect(formatNumber(320, { unit: "ms" })).toBe("320 ms");
  });

  it("gives every tick of an axis the same decimals and suffix", () => {
    const labels = [0, 0.25, 0.5, 0.75, 1].map((v) => formatNumber(v, { step: 0.25 }));
    expect(labels).toEqual(["0.00", "0.25", "0.50", "0.75", "1.00"]);
    const big = [0, 500, 1000, 1500].map((v) => formatNumber(v, { step: 500, ref: 1500 }));
    expect(big).toEqual(["0.0k", "0.5k", "1.0k", "1.5k"]);
  });

  it("copes with infinities", () => {
    expect(formatNumber(Number.NaN)).toBe("–");
  });
});

describe("percentLabels", () => {
  it("adds up to exactly 100", () => {
    const labels = percentLabels([1, 1, 1]);
    expect(labels.map((l) => parseInt(l, 10)).reduce((a, b) => a + b, 0)).toBe(100);
    expect(labels).toEqual(["34%", "33%", "33%"]);
  });

  it("marks tiny shares and ignores negatives", () => {
    expect(percentLabels([1000, 1])).toEqual(["100%", "<1%"]);
    expect(percentLabels([0, 0])).toEqual(["0%", "0%"]);
    expect(percentLabels([-5, 5])).toEqual(["0%", "100%"]);
  });
});

describe("axes", () => {
  it("collects categories in order of first appearance", () => {
    expect(categoriesOf([s("a", [1, 2], ["x", "y"]), s("b", [1, 2], ["y", "z"])])).toEqual(["x", "y", "z"]);
  });

  it("puts bars on zero and lets lines float when the data is far from it", () => {
    expect(valueRange([s("a", [5, 9])], "bar")).toEqual([0, 9]);
    expect(valueRange([s("a", [-5, -9])], "bar")).toEqual([-9, 0]);
    expect(valueRange([s("a", [150, 170])], "line")).toEqual([150, 170]);
    expect(valueRange([s("a", [2, 170])], "line")).toEqual([0, 170]);
    expect(valueRange([], "line")).toEqual([0, 1]);
  });

  it("thins labels so none overlap, keeping the first", () => {
    const centers = Array.from({ length: 30 }, (_, i) => i * 20);
    const widths = centers.map(() => 50);
    const show = thinLabels(centers, widths);
    expect(show[0]).toBe(true);
    const shown = centers.filter((_, i) => show[i]);
    for (let i = 1; i < shown.length; i++) expect(shown[i]! - shown[i - 1]!).toBeGreaterThanOrEqual(50 + 8);
    expect(thinLabels([0, 100, 200], [20, 20, 20])).toEqual([true, true, true]);
    expect(thinLabels([], [])).toEqual([]);
  });
});

describe("layoutCartesian: bars", () => {
  it("stands bars on the baseline, inside the plot, without overlapping", () => {
    const l = layoutCartesian("bar", [s("Revenue", [12, 30, 7, 22])], content, { measure });
    expect(l.bars).toHaveLength(4);
    for (const b of l.bars) {
      expect(b.bottom).toBeCloseTo(l.baselineY);
      expect(within({ x: b.x, y: b.top, w: b.w, h: b.bottom - b.top }, l.plot)).toBe(true);
    }
    const sorted = l.bars.slice().sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.x).toBeGreaterThan(sorted[i - 1]!.x + sorted[i - 1]!.w);
    // Taller value, taller bar.
    expect(l.bars[1]!.bottom - l.bars[1]!.top).toBeGreaterThan(l.bars[0]!.bottom - l.bars[0]!.top);
    expect(l.bars.every((b) => b.showLabel)).toBe(true);
    expect(within(l.plot, content)).toBe(true);
  });

  it("hangs negative bars below the zero line with labels under them", () => {
    const l = layoutCartesian("bar", [s("Change", [8, -5, 3])], content, { measure });
    const neg = l.bars[1]!;
    expect(neg.baseY).toBeCloseTo(l.baselineY);
    expect(neg.valueY).toBeGreaterThan(l.baselineY);
    expect(neg.top).toBeCloseTo(l.baselineY);
    expect(neg.labelAt.y).toBeGreaterThan(neg.bottom);
    expect(l.bars[0]!.labelAt.y).toBeLessThan(l.bars[0]!.top);
    expect(l.ticks.some((t) => t.value === 0 && Math.abs(t.y - l.baselineY) < 1e-6)).toBe(true);
  });

  it("groups bars of several series side by side in each category", () => {
    const l = layoutCartesian("bar", [s("2025", [3, 4, 5]), s("2026", [4, 6, 2]), s("2027", [1, 2, 3])], content, { measure });
    expect(l.bars).toHaveLength(9);
    for (let c = 0; c < 3; c++) {
      const group = l.bars.filter((b) => b.category === c).sort((a, b) => a.series - b.series);
      expect(group.map((b) => b.series)).toEqual([0, 1, 2]);
      for (let i = 1; i < group.length; i++) expect(group[i]!.x).toBeGreaterThanOrEqual(group[i - 1]!.x + group[i - 1]!.w);
      const mid = (group[0]!.x + group[2]!.x + group[2]!.w) / 2;
      expect(mid).toBeCloseTo(l.xLabels[c]!.x);
    }
  });

  it("copes with all zeros, a single bar and many bars", () => {
    const zeros = layoutCartesian("bar", [s("none", [0, 0, 0])], content, { measure });
    expect(zeros.domain).toEqual([0, 1]);
    for (const b of zeros.bars) expect(b.bottom - b.top).toBeCloseTo(0);
    const one = layoutCartesian("bar", [s("one", [5])], content, { measure });
    expect(one.bars).toHaveLength(1);
    expect(one.bars[0]!.x + one.bars[0]!.w / 2).toBeCloseTo(one.plot.x + one.plot.w / 2);
    expect(one.bars[0]!.w).toBeLessThanOrEqual(64);
    const many = layoutCartesian("bar", Array.from({ length: 5 }, (_, i) => s(`s${i}`, Array.from({ length: 48 }, (_, k) => k - 20))), content, { measure });
    expect(many.bars).toHaveLength(240);
    expect(many.bars.some((b) => b.showLabel)).toBe(false);
    for (const b of many.bars) expect(b.w).toBeGreaterThan(0);
  });

  it("labels the y axis with formatted ticks and thins x labels", () => {
    const xs = Array.from({ length: 40 }, (_, i) => `Week ${i + 1}`);
    const l = layoutCartesian("bar", [s("Users", xs.map((_, i) => 1000 + i * 250), xs)], content, { measure, unit: "$" });
    expect(l.ticks[0]!.label.startsWith("$")).toBe(true);
    expect(l.ticks.every((t) => t.label.endsWith("k"))).toBe(true);
    const shown = l.xLabels.filter((x) => x.show);
    expect(shown.length).toBeLessThan(40);
    for (let i = 1; i < shown.length; i++) expect(shown[i]!.x - shown[i - 1]!.x).toBeGreaterThanOrEqual((shown[i]!.width + shown[i - 1]!.width) / 2);
    // Ticks run from the bottom of the plot up.
    for (let i = 1; i < l.ticks.length; i++) expect(l.ticks[i]!.y).toBeLessThan(l.ticks[i - 1]!.y);
  });
});

describe("layoutCartesian: lines", () => {
  const l = layoutCartesian("line", [s("Signups", [120, 180, 150, 260, 310]), s("Churn", [40, 35, 60, 30, 20])], content, { measure });

  it("spreads points across the plot with fractions along the line", () => {
    const line = l.lines[0]!;
    expect(line.points).toHaveLength(5);
    expect(line.points[0]!.at).toBe(0);
    expect(line.points[4]!.at).toBe(1);
    for (let i = 1; i < 5; i++) {
      expect(line.points[i]!.x).toBeGreaterThan(line.points[i - 1]!.x);
      expect(line.points[i]!.at).toBeGreaterThan(line.points[i - 1]!.at);
    }
    for (const p of line.points) {
      expect(p.x).toBeGreaterThanOrEqual(l.plot.x);
      expect(p.x).toBeLessThanOrEqual(l.plot.x + l.plot.w);
      expect(p.y).toBeGreaterThanOrEqual(l.plot.y - 0.5);
      expect(p.y).toBeLessThanOrEqual(l.plot.y + l.plot.h + 0.5);
    }
    // Higher value, higher on screen.
    expect(line.points[4]!.y).toBeLessThan(line.points[0]!.y);
  });

  it("calls out each line's last value beside it, without the callouts overlapping", () => {
    const [a, b] = l.lines.map((x) => x.end!);
    expect(a!.label).toBe("310");
    expect(b!.label).toBe("20");
    const ya = [a!.pill.y, a!.pill.y + a!.pill.h];
    const yb = [b!.pill.y, b!.pill.y + b!.pill.h];
    expect(ya[1]! <= yb[0]! || yb[1]! <= ya[0]!).toBe(true);
    for (const e of [a!, b!]) expect(e.pill.x + e.pill.w).toBeLessThanOrEqual(content.x + content.w + 0.5);
  });

  it("nudges callouts of lines ending at the same value apart", () => {
    const same = layoutCartesian("line", [s("a", [1, 5]), s("b", [2, 5]), s("c", [3, 5])], content, { measure });
    const pills = same.lines.map((x) => x.end!.pill).sort((p, q) => p.y - q.y);
    for (let i = 1; i < pills.length; i++) expect(pills[i]!.y).toBeGreaterThanOrEqual(pills[i - 1]!.y + pills[i - 1]!.h);
  });

  it("handles a single point and negative values", () => {
    const one = layoutCartesian("line", [s("x", [4])], content, { measure });
    expect(one.lines[0]!.points[0]!.x).toBeCloseTo(one.plot.x + one.plot.w / 2);
    const neg = layoutCartesian("line", [s("t", [-3, 2, -1])], content, { measure });
    expect(neg.domain[0]).toBeLessThan(0);
    expect(neg.lines[0]!.points[0]!.y).toBeGreaterThan(neg.baselineY);
  });

  it("builds the area fill down to the baseline", () => {
    const pts = l.lines[0]!.points;
    const quads = areaQuads(pts, l.baselineY);
    expect(quads).toHaveLength(pts.length - 1);
    expect(quads[0]![2].y).toBe(l.baselineY);
    expect(areaQuads(pts.slice(0, 1), 0)).toEqual([]);
  });
});

describe("pie", () => {
  it("sweeps clockwise from 12 o'clock over the positive values", () => {
    const slices = pieSlices(s("Share", [30, 0, -4, 50, 20], ["A", "B", "C", "D", "E"]));
    expect(slices.map((x) => x.label)).toEqual(["A", "D", "E"]);
    expect(slices[0]!.start).toBe(0);
    expect(slices[slices.length - 1]!.end).toBeCloseTo(Math.PI * 2);
    for (let i = 1; i < slices.length; i++) expect(slices[i]!.start).toBeCloseTo(slices[i - 1]!.end);
    expect(slices[1]!.end - slices[1]!.start).toBeCloseTo(Math.PI);
    expect(slices.map((x) => x.percent)).toEqual(["30%", "50%", "20%"]);
  });

  it("folds the smallest slices into Other past eight", () => {
    const slices = pieSlices(s("Many", Array.from({ length: 12 }, (_, i) => i + 1)));
    expect(slices).toHaveLength(8);
    expect(slices[7]!.label).toBe("Other");
    expect(slices[7]!.index).toBe(-1);
    expect(slices[7]!.value).toBe(1 + 2 + 3 + 4 + 5);
  });

  it("has no slices for nothing to show", () => {
    expect(pieSlices(s("zero", [0, 0]))).toEqual([]);
    expect(pieSlices(undefined)).toEqual([]);
  });

  it("measures angles clockwise from the top on a y-down screen", () => {
    const top = polar(0, 0, 10, 0);
    expect(top.x).toBeCloseTo(0);
    expect(top.y).toBeCloseTo(-10);
    const right = polar(0, 0, 10, Math.PI / 2);
    expect(right.x).toBeCloseTo(10);
    expect(right.y).toBeCloseTo(0);
  });

  it("lays out a donut with outside labels that fit and never overlap", () => {
    const p = layoutPie(s("Traffic", [40, 25, 15, 10, 5, 3, 1, 1], ["Search", "Direct", "Social", "Email", "Referral", "Ads", "Other A", "Other B"]), content, {
      measure,
      unit: "$",
    });
    expect(p.inner).toBeLessThan(p.outer);
    expect(p.cx - p.outer).toBeGreaterThanOrEqual(content.x);
    expect(p.cy + p.outer).toBeLessThanOrEqual(content.y + content.h);
    expect(p.totalLabel).toBe("$100");
    const shown = p.slices.filter((x) => x.show);
    expect(shown.length).toBe(6);
    for (const align of ["left", "right"] as const) {
      const side = shown.filter((x) => x.align === align).sort((a, b) => a.labelAt.y - b.labelAt.y);
      for (let i = 1; i < side.length; i++) expect(side[i]!.labelAt.y - side[i - 1]!.labelAt.y).toBeGreaterThanOrEqual(16.9);
      for (const x of side) {
        expect(x.labelAt.y).toBeGreaterThanOrEqual(content.y);
        expect(x.labelAt.y).toBeLessThanOrEqual(content.y + content.h);
        const w = measure(x.text, 11);
        if (align === "left") expect(x.labelAt.x + w).toBeLessThanOrEqual(content.x + content.w + 0.5);
        else expect(x.labelAt.x - w).toBeGreaterThanOrEqual(content.x - 0.5);
        expect(x.leader.length).toBe(3);
      }
    }
  });

  it("keeps a sensible donut for no data", () => {
    const p = layoutPie(s("none", [0]), content, { measure });
    expect(p.slices).toEqual([]);
    expect(p.outer).toBeGreaterThan(0);
    expect(p.totalLabel).toBe("0");
  });
});

describe("timing", () => {
  it("draws a chart on in about 1.2 to 1.8 seconds", () => {
    for (const t of [chartTiming("bar", { bars: 1 }), chartTiming("bar", { bars: 240 }), chartTiming("line", { series: 5 }), chartTiming("pie", {})]) {
      expect(t.totalMs).toBeGreaterThanOrEqual(1000);
      expect(t.totalMs).toBeLessThanOrEqual(2000);
    }
    expect(chartTiming("bar", { bars: 12 }).totalMs).toBeGreaterThanOrEqual(1200);
  });

  it("is quicker with reduced motion", () => {
    for (const k of ["bar", "line", "pie"] as const) expect(chartTiming(k, { bars: 8, series: 2 }, true).totalMs).toBeLessThan(chartTiming(k, { bars: 8, series: 2 }).totalMs);
  });
});

describe("board", () => {
  it("defaults to the middle of the screen", () => {
    const b = boardRect(undefined, 1440, 900);
    expect(b.w).toBeCloseTo(1440 * 0.62);
    expect(b.h).toBeCloseTo(900 * 0.58);
    expect(b.x + b.w / 2).toBeCloseTo(720);
    expect(b.y + b.h / 2).toBeCloseTo(450);
  });

  it("keeps a given rect on screen", () => {
    const b = boardRect({ x: 0.9, y: 0.9, w: 0.05, h: 0.05 }, 1000, 800);
    expect(b.x + b.w).toBeLessThanOrEqual(1000);
    expect(b.y + b.h).toBeLessThanOrEqual(800);
  });

  it("stacks the title, legend and content inside the board", () => {
    const board = { x: 100, y: 100, w: 600, h: 400 };
    const f = boardFrame(board, true, 18);
    expect(f.title).toBeDefined();
    expect(f.legend!.y).toBeGreaterThan(f.title!.y);
    expect(f.content.y).toBeGreaterThan(f.legend!.y + f.legend!.h);
    expect(within(f.content, board)).toBe(true);
    expect(boardFrame(board, false).title).toBeUndefined();
  });

  it("wraps legend items into rows", () => {
    const { items, height } = layoutLegend(["Revenue", "Costs", "Profit", "Forecast", "Target"], measure, 150);
    expect(height).toBeGreaterThan(18);
    for (const it of items) expect(it.x + it.w).toBeLessThanOrEqual(150 + 0.5);
    expect(items[0]!.color).toBe(seriesColor(0));
    expect(seriesColor(0)).toBe("#6366f1");
    expect(seriesColor(7)).toBe(seriesColor(2));
  });
});

// ------------------------------------------------------------------------------------------------- the scene

const W = 1440;
const H = 900;
function testStage(reducedMotion = false, theme: "dark" | "light" = "dark"): Stage {
  return { width: W, height: H, dpr: 2, distance: cameraDistance(H), theme: THEMES[theme], reducedMotion, softDot: new THREE.Texture() };
}

function project(stage: Stage, v: THREE.Vector3): { x: number; y: number } {
  const cam = new THREE.PerspectiveCamera(FOV_DEGREES, W / H, 1, stage.distance * 4);
  cam.position.set(0, 0, stage.distance);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const p = v.clone().project(cam);
  return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H };
}

type ChartAnnotation = Extract<Annotation, { kind: "chart" }>;
const chart = (kind: "bar" | "line" | "pie", series: ChartSeries[], extra: Partial<ChartAnnotation> = {}): ChartAnnotation => ({ kind: "chart", chart: kind, series, ...extra });
const internals = (e: ChartEffect): { contentDelay: number; drawnMs: number; area: Box } => e as unknown as { contentDelay: number; drawnMs: number; area: Box };

/** Runs an effect from start to finish; returns the last time it was still alive. */
function runThrough(e: ChartEffect, until = 15000): number {
  let last = -1;
  for (let t = 0; t < until; t += 41) if (e.update(t)) last = t;
  return last;
}

function extruded(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry.type === "ExtrudeGeometry") out.push(m);
  });
  return out;
}

describe("ChartEffect", () => {
  it("raises each bar's top to its value's pixel", () => {
    const stage = testStage();
    const series = [s("Revenue", [3, 10, -4], ["Q1", "Q2", "Q3"])];
    const e = new ChartEffect(stage, chart("bar", series, { title: "Revenue", unit: "$" }), 0);
    const d = internals(e);
    e.update(d.contentDelay + d.drawnMs + 50);
    e.object.updateMatrixWorld(true);
    const l = layoutCartesian("bar", series, d.area, { measure: (t) => t.length * 6.5, unit: "$" });
    const bars = extruded(e.object);
    expect(bars).toHaveLength(3);
    bars.forEach((m, i) => {
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox!;
      const b = l.bars[i]!;
      const far = m.localToWorld(new THREE.Vector3(0, b.value < 0 ? bb.min.y : bb.max.y, bb.max.z));
      const p = project(stage, far);
      expect(p.x).toBeCloseTo(b.x + b.w / 2, 3);
      expect(p.y).toBeCloseTo(b.valueY, 2);
    });
    e.dispose();
  });

  it("draws on within about 1.8 s, holds and fades, for every kind", () => {
    const series = [s("a", [3, 5, 4, 8]), s("b", [1, 2, 6, 3])];
    for (const kind of ["bar", "line", "pie"] as const) {
      const e = new ChartEffect(testStage(), chart(kind, series), 0);
      const d = internals(e);
      expect(d.contentDelay + d.drawnMs).toBeLessThanOrEqual(2000);
      const last = runThrough(e);
      expect(last).toBeGreaterThanOrEqual(d.contentDelay + d.drawnMs + ANNOTATION_HOLD_MS.chart - 41);
      expect(last).toBeLessThanOrEqual(d.contentDelay + d.drawnMs + ANNOTATION_HOLD_MS.chart + ANNOTATION_FADE_MS);
      e.dispose();
    }
  });

  it("never throws on awkward data", () => {
    const cases: ChartAnnotation[] = [
      chart("bar", [s("zero", [0, 0, 0])]),
      chart("bar", [s("one", [7])]),
      chart("bar", [s("neg", [-3, -9])], { unit: "%" }),
      chart("bar", Array.from({ length: 5 }, (_, i) => s(`s${i}`, Array.from({ length: 48 }, (_, k) => Math.sin(k + i) * 100)))),
      chart("line", [s("one", [4])]),
      chart("line", [s("flat", [2, 2, 2]), s("neg", [-1, -5, 3])], { rect: { x: 0.7, y: 0.7, w: 0.3, h: 0.3 } }),
      chart("line", [s("long", Array.from({ length: 48 }, (_, k) => k * k))]),
      chart("pie", [s("none", [0, -2])]),
      chart("pie", [s("whole", [5])]),
      chart("pie", [s("many", Array.from({ length: 20 }, (_, k) => k + 1))], { title: "Many slices", unit: "$" }),
    ];
    for (const a of cases) {
      for (const reduced of [false, true]) {
        const e = new ChartEffect(testStage(reduced, reduced ? "light" : "dark"), a, 0);
        expect(runThrough(e)).toBeGreaterThan(0);
        let bad = 0;
        e.object.traverse((o) => {
          if (![o.position.x, o.position.y, o.position.z, o.scale.x, o.scale.y, o.scale.z].every(Number.isFinite)) bad++;
        });
        expect(bad).toBe(0);
        e.dispose();
      }
    }
  });

  it("sweeps the donut round: each slice shows more of itself as time goes on", () => {
    const e = new ChartEffect(testStage(), chart("pie", [s("share", [50, 30, 20], ["A", "B", "C"])]), 0);
    const d = internals(e);
    const slices: THREE.Mesh[] = [];
    e.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry.type === "BufferGeometry" && m.geometry.getIndex()) slices.push(m);
    });
    expect(slices).toHaveLength(3);
    let prev = slices.map(() => -1);
    for (let t = 0; t <= d.contentDelay + d.drawnMs; t += 50) {
      e.update(t);
      const counts = slices.map((m) => (e.object.visible && m.parent!.visible ? m.geometry.drawRange.count : 0));
      counts.forEach((c, i) => expect(c).toBeGreaterThanOrEqual(prev[i]!));
      prev = counts;
    }
    slices.forEach((m) => expect(m.geometry.drawRange.count).toBe(m.geometry.getIndex()!.count));
    e.dispose();
  });

  it("builds ring segments in angular order with both caps", () => {
    const { geometry, steps, capIndices, stepIndices } = ringSegmentGeometry(40, 70, 0, Math.PI, 10);
    expect(capIndices).toBe(6);
    expect(stepIndices).toBe(24);
    expect(geometry.getIndex()!.count).toBe(capIndices * 2 + steps * stepIndices);
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox!;
    // Clockwise from 12 o'clock through 3 o'clock to 6: the right half (y up).
    expect(bb.min.x).toBeCloseTo(0, 5);
    expect(bb.max.x).toBeCloseTo(70, 0);
    expect(bb.max.y).toBeCloseTo(70, 5);
    expect(bb.min.y).toBeCloseTo(-70, 5);
    expect(bb.min.z).toBe(-10);
    expect(bb.max.z).toBe(0);
    geometry.dispose();
  });
});

describe("diagramBoard", () => {
  it("fits the default board's height to a short drawing and keeps it centered", () => {
    const full = boardRect(undefined, 1440, 900);
    const fitted = diagramBoard(undefined, 1440, 900, true, () => 60);
    expect(fitted.w).toBe(full.w);
    expect(fitted.h).toBeLessThan(full.h);
    expect(fitted.h).toBeGreaterThanOrEqual(DIAGRAM_FIT_MIN_H);
    expect(fitted.y + fitted.h / 2).toBeCloseTo(full.y + full.h / 2, 5);
  });

  it("keeps the agent's own rect, and never grows past the default", () => {
    const rect = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
    expect(diagramBoard(rect, 1440, 900, false, () => 10)).toEqual(boardRect(rect, 1440, 900));
    expect(diagramBoard(undefined, 1440, 900, false, (t) => t.h)).toEqual(boardRect(undefined, 1440, 900));
  });
});
