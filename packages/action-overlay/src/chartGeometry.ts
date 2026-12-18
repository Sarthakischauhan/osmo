// Where everything in a chart annotation goes, and when it draws. Pure math in CSS px, no three.js: the scene
// (scene/chart.ts) only draws what this returns.
//
// Axes get "nice" ticks (1, 2 or 5 times a power of ten) and bars always stand on zero, so negative values hang
// below the baseline. Several series make grouped bars or several lines; a pie uses the first series only, keeps its
// positive values, and folds the smallest into "Other" past eight slices. Numbers are shown compactly (1.2k, 3.4M)
// with the chart's unit as a prefix ($, €), a suffix (%) or a word after a space (ms, users).
//
// The board helpers at the end are shared with the diagram: both draw on the same translucent board.

import type { Box, Measure } from "./diagram";
import type { ChartSeries, Point } from "./types";
import { polylineLength } from "./vector";

/** Series colors, starting at Osmo's indigo. */
export const SERIES_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6"] as const;
export const seriesColor = (i: number): string => SERIES_COLORS[((i % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length]!;

/** Axis, legend and value label type size, px. */
export const CHART_FONT_SIZE = 11;

// ------------------------------------------------------------------------------------------------- numbers

/** The smallest of 1, 2, 5 or 10 times a power of ten that is at least `raw`. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const f = raw / base;
  const m = f <= 1 + 1e-9 ? 1 : f <= 2 + 1e-9 ? 2 : f <= 5 + 1e-9 ? 5 : 10;
  return roundTo(m * base, Math.max(0, -exp));
}

/** How many decimals `step` needs to be written exactly (at most 10). */
export function decimalsOf(step: number): number {
  const s = Math.abs(step);
  for (let d = 0; d <= 10; d++) {
    const k = s * Math.pow(10, d);
    if (Math.abs(k - Math.round(k)) < 1e-6 * Math.max(1, k)) return d;
  }
  return 10;
}

function roundTo(v: number, decimals: number): number {
  const r = Number(v.toFixed(Math.min(20, Math.max(0, decimals))));
  return r === 0 ? 0 : r; // no -0
}

export interface Ticks {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

/** Nice ticks covering lo..hi, about `target` intervals. A flat range is widened to include zero (or 0..1). */
export function niceTicks(lo: number, hi: number, target = 5): Ticks {
  let a = Number.isFinite(lo) ? lo : 0;
  let b = Number.isFinite(hi) ? hi : 0;
  if (a > b) [a, b] = [b, a];
  if (a === b) {
    if (a === 0) b = 1;
    else if (a > 0) a = 0;
    else b = 0;
  }
  const step = niceStep((b - a) / Math.max(1, target));
  const d = decimalsOf(step);
  const min = roundTo(Math.floor(a / step + 1e-9) * step, d);
  const max = roundTo(Math.ceil(b / step - 1e-9) * step, d);
  const count = Math.round((max - min) / step);
  const ticks = Array.from({ length: count + 1 }, (_, i) => roundTo(min + i * step, d));
  return { min, max, step, ticks };
}

/** Maps a value in d0..d1 to r0..r1 (either may run backwards: y goes down the screen). */
export function scaleLinear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const span = d1 - d0;
  if (span === 0) return () => r0;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

const PREFIX_UNITS = new Set(["$", "€", "£", "¥", "₹", "₩", "₽", "₺", "₦", "₪", "R$", "C$", "A$", "US$", "HK$"]);
const MINUS = "\u2212";

export interface FormatOptions {
  unit?: string;
  /** A tick step: every tick gets the decimals the step needs (0.25 → 2), so a column of ticks lines up. */
  step?: number;
  /** The value whose size picks the k / M / B suffix (the largest tick), so one axis uses one suffix. */
  ref?: number;
}

/** A number written compactly: 950, 1.2k, 12k, 3.4M, 0.25, with the unit where it belongs ($1.2k, 12%, 30 ms). */
export function formatNumber(v: number, opts: FormatOptions = {}): string {
  if (!Number.isFinite(v)) return "–";
  const ref = Math.abs(opts.ref ?? v);
  const [div, suffix] = ref >= 1e12 ? [1e12, "T"] : ref >= 1e9 ? [1e9, "B"] : ref >= 1e6 ? [1e6, "M"] : ref >= 1e3 ? [1e3, "k"] : [1, ""];
  const n = Math.abs(v) / div;
  let decimals: number;
  if (opts.step !== undefined && opts.step > 0) decimals = Math.min(4, decimalsOf(opts.step / div));
  else if (div > 1) decimals = n < 10 ? 1 : 0;
  else if (Number.isInteger(n) || n >= 100) decimals = 0;
  else if (n >= 1) decimals = 1;
  else if (n >= 0.01) decimals = 2;
  else decimals = Math.min(6, Math.ceil(-Math.log10(n)) + 1);
  let s = n.toFixed(decimals);
  if (opts.step === undefined && s.includes(".")) s = s.replace(/\.?0+$/, "");
  const sign = v < 0 && Number(s) !== 0 ? MINUS : "";
  const num = s + suffix;
  const unit = opts.unit?.trim();
  if (!unit) return sign + num;
  if (PREFIX_UNITS.has(unit)) return sign + unit + num;
  if (/^[^\p{L}\p{N}\s]{1,2}$/u.test(unit)) return sign + num + unit;
  return `${sign}${num} ${unit}`;
}

/** Whole percentages for `values` (shares of their sum) that add up to exactly 100, by largest remainder. A share that
 * is above zero but rounds to nothing reads "<1%". */
export function percentLabels(values: readonly number[]): string[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => "0%");
  const exact = values.map((v) => (Math.max(0, v) / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((s, v) => s + v, 0);
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i]!++;
    left--;
  }
  return floors.map((p, i) => (p === 0 && exact[i]! > 0 ? "<1%" : `${p}%`));
}

// ------------------------------------------------------------------------------------------------- axes

/** Category labels across all series, in order of first appearance. */
export function categoriesOf(series: readonly ChartSeries[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of series)
    for (const p of s.points) {
      if (seen.has(p.x)) continue;
      seen.add(p.x);
      out.push(p.x);
    }
  return out;
}

/** The value range an axis must show: bars always include zero; a line includes it when the data sits close to it. */
export function valueRange(series: readonly ChartSeries[], kind: "bar" | "line"): [number, number] {
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).filter(Number.isFinite);
  if (ys.length === 0) return [0, 1];
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (kind === "bar") return [Math.min(0, lo), Math.max(0, hi)];
  if (lo >= 0 && lo <= hi * 0.35) lo = 0;
  if (hi <= 0 && hi >= lo * 0.35) hi = 0;
  return [lo, hi];
}

/** Which of the labels centered at `centers` (with `widths`) to show so none overlap: every k-th from the first, k as
 * small as works, and the last too when it has room. */
export function thinLabels(centers: readonly number[], widths: readonly number[], gap = 8): boolean[] {
  const n = centers.length;
  const fits = (i: number, j: number): boolean => Math.abs(centers[j]! - centers[i]!) >= (widths[i]! + widths[j]!) / 2 + gap;
  let k = 1;
  for (; k < n; k++) {
    let ok = true;
    for (let i = 0; i + k < n; i += k) if (!fits(i, i + k)) ok = false;
    if (ok) break;
  }
  const show = centers.map((_, i) => i % k === 0);
  if (n > 1 && !show[n - 1]) {
    const lastShown = Math.floor((n - 1) / k) * k;
    if (fits(lastShown, n - 1)) show[n - 1] = true;
  }
  return show;
}

// ------------------------------------------------------------------------------------------------- bar and line

export interface AxisTick {
  value: number;
  y: number;
  label: string;
}

export interface XLabel {
  text: string;
  x: number;
  width: number;
  show: boolean;
}

export interface Bar {
  series: number;
  category: number;
  value: number;
  /** Left edge and width, px. */
  x: number;
  w: number;
  /** Where the bar stands (the zero line) and where its value is, px; `top`/`bottom` order them. */
  baseY: number;
  valueY: number;
  top: number;
  bottom: number;
  label: string;
  /** Center of the value label: above a positive bar, below a negative one. */
  labelAt: Point;
  showLabel: boolean;
}

export interface LinePoint extends Point {
  value: number;
  /** How far along the line this point is, 0..1 by length (when the tracing line reaches it). */
  at: number;
}

export interface LineEnd {
  label: string;
  /** The callout pill beside the last point. */
  pill: Box;
}

export interface ChartLine {
  series: number;
  points: LinePoint[];
  length: number;
  end?: LineEnd;
}

export interface CartesianLayout {
  kind: "bar" | "line";
  plot: Box;
  domain: [number, number];
  step: number;
  ticks: AxisTick[];
  /** The zero line, or the plot's bottom (top) edge when zero is below (above) the range. */
  baselineY: number;
  xLabels: XLabel[];
  /** Center line of the x labels. */
  xLabelY: number;
  bars: Bar[];
  lines: ChartLine[];
}

export interface CartesianOptions {
  measure: Measure;
  unit?: string;
}

const X_LABEL_H = 22;
const Y_LABEL_GAP = 8;
const PILL_H = 20;

/** Size of the callout pill for `label`, px. */
export const calloutWidth = (label: string, measure: Measure): number => Math.ceil(measure(label, CHART_FONT_SIZE)) + 30;

/** Lays out a bar or line chart in `content` (px). Never throws, whatever the data. */
export function layoutCartesian(kind: "bar" | "line", series: readonly ChartSeries[], content: Box, opts: CartesianOptions): CartesianLayout {
  const { measure, unit } = opts;
  const fs = CHART_FONT_SIZE;
  const [lo, hi] = valueRange(series, kind);
  const t = niceTicks(lo, hi, content.h < 220 ? 4 : 5);
  const ref = Math.max(Math.abs(t.min), Math.abs(t.max));
  const tickLabels = t.ticks.map((v) => formatNumber(v, { unit, step: t.step, ref }));
  const yLabelW = Math.ceil(Math.max(0, ...tickLabels.map((s) => measure(s, fs)))) + Y_LABEL_GAP;
  const cats = categoriesOf(series);
  const nCats = Math.max(1, cats.length);

  // Room on the right for line end callouts.
  const lastValues = series.map((s) => s.points[s.points.length - 1]);
  const endLabels = lastValues.map((p) => (p ? formatNumber(p.y, { unit }) : ""));
  const rightPad = kind === "line" ? Math.max(0, ...endLabels.map((l) => calloutWidth(l, measure))) + 14 : 4;

  const plot: Box = {
    x: content.x + yLabelW,
    y: content.y + (kind === "bar" ? 18 : 10),
    w: Math.max(24, content.w - yLabelW - rightPad),
    h: Math.max(24, content.h - X_LABEL_H - (kind === "bar" ? 18 : 10)),
  };
  const hasNeg = t.min < 0;
  // Room below the plot's value range for labels under negative bars.
  const bottomInset = kind === "bar" && hasNeg ? Math.min(16, plot.h * 0.1) : 0;
  const y = scaleLinear(t.min, t.max, plot.y + plot.h - bottomInset, plot.y);
  const zero = Math.min(t.max, Math.max(t.min, 0));
  const baselineY = y(zero);
  const ticks: AxisTick[] = t.ticks.map((v, i) => ({ value: v, y: y(v), label: tickLabels[i]! }));

  // x positions: band centers for bars; edge to edge (slightly inset) for lines.
  const band = plot.w / nCats;
  const inset = Math.min(12, plot.w * 0.03);
  const xAt = (i: number): number =>
    kind === "bar" ? plot.x + band * (i + 0.5) : nCats === 1 ? plot.x + plot.w / 2 : plot.x + inset + (i * (plot.w - 2 * inset)) / (nCats - 1);
  const centers = cats.map((_, i) => xAt(i));
  const widths = cats.map((c) => measure(c, fs));
  const show = thinLabels(centers, widths);
  const xLabels: XLabel[] = cats.map((text, i) => ({ text, x: centers[i]!, width: widths[i]!, show: show[i]! && text !== "" }));
  const catIndex = new Map(cats.map((c, i) => [c, i]));

  const bars: Bar[] = [];
  const lines: ChartLine[] = [];
  if (kind === "bar") {
    const nSeries = Math.max(1, series.length);
    const groupW = band * (nSeries > 1 ? 0.78 : 0.62);
    const inner = nSeries > 1 ? Math.min(4, (groupW / nSeries) * 0.15) : 0;
    const barW = Math.max(1, Math.min(64, (groupW - inner * (nSeries - 1)) / nSeries));
    const usedW = barW * nSeries + inner * (nSeries - 1);
    series.forEach((s, si) => {
      const seen = new Set<number>();
      for (const p of s.points) {
        const ci = catIndex.get(p.x)!;
        if (seen.has(ci)) continue; // a repeated category keeps its first value
        seen.add(ci);
        const x = centers[ci]! - usedW / 2 + si * (barW + inner);
        const vy = y(Math.min(t.max, Math.max(t.min, p.y)));
        const label = formatNumber(p.y, { unit });
        const neg = p.y < 0;
        bars.push({
          series: si,
          category: ci,
          value: p.y,
          x,
          w: barW,
          baseY: baselineY,
          valueY: vy,
          top: Math.min(baselineY, vy),
          bottom: Math.max(baselineY, vy),
          label,
          labelAt: { x: x + barW / 2, y: neg ? Math.max(baselineY, vy) + 9 : Math.min(baselineY, vy) - 9 },
          showLabel: false,
        });
      }
    });
    // Value labels only where every one fits over its own bar's slot.
    const slot = nSeries > 1 ? barW + inner : band;
    const fit = bars.length <= 16 && bars.every((b) => measure(b.label, fs) <= slot + 2);
    for (const b of bars) b.showLabel = fit;
  } else {
    series.forEach((s, si) => {
      const seen = new Set<number>();
      const raw: { x: number; y: number; value: number }[] = [];
      for (const p of s.points) {
        const ci = catIndex.get(p.x)!;
        if (seen.has(ci)) continue;
        seen.add(ci);
        raw.push({ x: centers[ci]!, y: y(Math.min(t.max, Math.max(t.min, p.y))), value: p.y });
      }
      const length = polylineLength(raw);
      let run = 0;
      const points: LinePoint[] = raw.map((p, i) => {
        if (i > 0) run += Math.hypot(p.x - raw[i - 1]!.x, p.y - raw[i - 1]!.y);
        return { ...p, at: length > 0 ? run / length : 1 };
      });
      lines.push({ series: si, points, length });
    });
    // End callouts beside each line's last point, nudged apart vertically and kept in the plot's height.
    const ends = lines
      .map((l, i) => ({ l, i, last: l.points[l.points.length - 1] }))
      .filter((e): e is { l: ChartLine; i: number; last: LinePoint } => !!e.last)
      .sort((a, b) => a.last.y - b.last.y);
    let floor = -Infinity;
    const placed = ends.map((e) => {
      const yTop = Math.max(floor, e.last.y - PILL_H / 2);
      floor = yTop + PILL_H + 4;
      return { e, yTop };
    });
    const overflow = Math.max(0, (placed[placed.length - 1]?.yTop ?? 0) + PILL_H - (plot.y + plot.h));
    for (const { e, yTop } of placed) {
      const label = endLabels[e.l.series]!;
      e.l.end = { label, pill: { x: e.last.x + 10, y: Math.max(plot.y - 8, yTop - overflow), w: calloutWidth(label, measure), h: PILL_H } };
    }
  }

  return {
    kind,
    plot,
    domain: [t.min, t.max],
    step: t.step,
    ticks,
    baselineY,
    xLabels,
    xLabelY: plot.y + plot.h + X_LABEL_H / 2 + 2,
    bars,
    lines,
  };
}

/** A soft fill under a line, down to `baseY`: a triangle strip as quads (line point, line point, base, base). */
export function areaQuads(points: readonly Point[], baseY: number): [Point, Point, Point, Point][] {
  const out: [Point, Point, Point, Point][] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    out.push([a, b, { x: b.x, y: baseY }, { x: a.x, y: baseY }]);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- pie

export interface PieSlice {
  /** Index into the series' points, or -1 for "Other". */
  index: number;
  label: string;
  value: number;
  fraction: number;
  /** Radians clockwise from 12 o'clock. */
  start: number;
  end: number;
  mid: number;
  percent: string;
}

/** Slices for the positive values of `series` (zero and negative values are left out). Past `maxSlices`, the smallest
 * are folded into one "Other" slice at the end. */
export function pieSlices(series: ChartSeries | undefined, maxSlices = 8): PieSlice[] {
  const items = (series?.points ?? []).map((p, i) => ({ index: i, label: p.x, value: p.y })).filter((p) => Number.isFinite(p.value) && p.value > 0);
  let kept = items;
  if (items.length > maxSlices) {
    const keep = new Set(
      items
        .slice()
        .sort((a, b) => b.value - a.value || a.index - b.index)
        .slice(0, maxSlices - 1)
        .map((p) => p.index),
    );
    const rest = items.filter((p) => !keep.has(p.index));
    kept = [...items.filter((p) => keep.has(p.index)), { index: -1, label: "Other", value: rest.reduce((s, p) => s + p.value, 0) }];
  }
  const total = kept.reduce((s, p) => s + p.value, 0);
  if (total <= 0) return [];
  const percents = percentLabels(kept.map((p) => p.value));
  let angle = 0;
  return kept.map((p, i) => {
    const fraction = p.value / total;
    const start = angle;
    angle = i === kept.length - 1 ? Math.PI * 2 : angle + fraction * Math.PI * 2;
    return { index: p.index, label: p.label, value: p.value, fraction, start, end: angle, mid: (start + angle) / 2, percent: percents[i]! };
  });
}

/** The screen point at `radius` from (cx, cy) at `angle` clockwise from 12 o'clock (y down). */
export function polar(cx: number, cy: number, radius: number, angle: number): Point {
  return { x: cx + radius * Math.sin(angle), y: cy - radius * Math.cos(angle) };
}

export interface PieLabel extends PieSlice {
  show: boolean;
  text: string;
  /** Leader line: from the ring's edge out to the elbow, then across to where the label starts. */
  leader: Point[];
  /** Where the label text starts (left aligned) or ends (right aligned), vertically centered. */
  labelAt: Point;
  align: "left" | "right";
}

export interface PieLayout {
  cx: number;
  cy: number;
  outer: number;
  inner: number;
  slices: PieLabel[];
  total: number;
  totalLabel: string;
}

const PIE_LABEL_SPACING = 17;

/** A donut in `content`, sized to leave room for outside labels ("Name 42%") with leader lines that never overlap. */
export function layoutPie(series: ChartSeries | undefined, content: Box, opts: CartesianOptions): PieLayout {
  const { measure, unit } = opts;
  const fs = CHART_FONT_SIZE;
  const slices = pieSlices(series);
  const total = slices.reduce((s, p) => s + p.value, 0);
  const cut = (s: string): string => (Array.from(s).length > 18 ? `${Array.from(s).slice(0, 17).join("")}…` : s);
  const texts = slices.map((s) => (s.label ? `${cut(s.label)} ${s.percent}` : s.percent));
  const show = slices.map((s) => s.fraction >= 0.03);
  const labelW = Math.max(0, ...texts.map((t, i) => (show[i] ? measure(t, fs) : 0)));
  const cx = content.x + content.w / 2;
  const cy = content.y + content.h / 2;
  const outer = Math.max(24, Math.min(content.h / 2 - 14, content.w / 2 - labelW - 40, 170));
  const inner = outer * 0.58;

  const labeled: PieLabel[] = slices.map((s, i) => {
    const right = Math.sin(s.mid) >= 0;
    const elbow = polar(cx, cy, outer + 14, s.mid);
    return {
      ...s,
      show: show[i]!,
      text: texts[i]!,
      leader: [polar(cx, cy, outer + 3, s.mid), elbow],
      labelAt: { x: cx + (right ? 1 : -1) * (outer + 30), y: elbow.y },
      align: right ? "left" : "right",
    };
  });
  // Spread each side's labels so no two are closer than a line apart, inside the content's height.
  for (const align of ["left", "right"] as const) {
    const side = labeled.filter((l) => l.show && l.align === align).sort((a, b) => a.labelAt.y - b.labelAt.y);
    let floor = content.y + PIE_LABEL_SPACING / 2;
    for (const l of side) {
      l.labelAt.y = Math.max(l.labelAt.y, floor);
      floor = l.labelAt.y + PIE_LABEL_SPACING;
    }
    const overflow = (side[side.length - 1]?.labelAt.y ?? 0) - (content.y + content.h - PIE_LABEL_SPACING / 2);
    if (overflow > 0) {
      let ceiling = content.y + content.h - PIE_LABEL_SPACING / 2;
      for (let i = side.length - 1; i >= 0; i--) {
        const l = side[i]!;
        l.labelAt.y = Math.min(l.labelAt.y, ceiling);
        ceiling = l.labelAt.y - PIE_LABEL_SPACING;
      }
    }
    for (const l of side) l.leader.push({ x: l.labelAt.x + (align === "left" ? -4 : 4), y: l.labelAt.y });
  }
  return { cx, cy, outer, inner, slices: labeled, total, totalLabel: formatNumber(total, { unit }) };
}

// ------------------------------------------------------------------------------------------------- timing

export interface ChartTiming {
  /** Gridlines and axes trace on from 0 over this long (each a little after the last). */
  gridMs: number;
  gridStagger: number;
  /** When the marks start (bars rising, lines tracing, the donut sweeping), ms after the content starts. */
  marksAt: number;
  /** Bars: the delay between neighbors and how long one takes to rise. */
  barStagger: number;
  barRiseMs: number;
  /** Lines: how long one takes to trace and the delay between series. */
  traceMs: number;
  seriesStagger: number;
  /** Pie: how long the sweep round takes. */
  sweepMs: number;
  /** Value labels, callouts and pie labels fade in over this long once their mark is drawn. */
  labelFadeMs: number;
  /** Everything drawn, ms after the content starts. */
  totalMs: number;
}

/** Draw-on timing for a chart of `marks` bars (or `series` lines); about 1.2 to 1.8 s in all. */
export function chartTiming(kind: "bar" | "line" | "pie", counts: { bars?: number; series?: number }, reducedMotion = false): ChartTiming {
  const r = reducedMotion;
  const gridMs = r ? 160 : 380;
  const gridStagger = r ? 0 : 40;
  const labelFadeMs = r ? 120 : 220;
  const bars = Math.max(1, counts.bars ?? 1);
  const nSeries = Math.max(1, counts.series ?? 1);
  const barStagger = r ? 0 : Math.min(70, 700 / bars);
  const barRiseMs = r ? 220 : 560;
  const traceMs = r ? 400 : 900;
  const seriesStagger = r ? 0 : nSeries > 1 ? Math.min(140, 400 / (nSeries - 1)) : 0;
  const sweepMs = r ? 360 : 1000;
  const marksAt = r ? 80 : kind === "line" ? 300 : 220;
  let totalMs: number;
  if (kind === "bar") totalMs = marksAt + barStagger * (bars - 1) + barRiseMs + labelFadeMs;
  else if (kind === "line") totalMs = marksAt + seriesStagger * (nSeries - 1) + traceMs + labelFadeMs;
  else totalMs = marksAt + sweepMs + labelFadeMs;
  return { gridMs, gridStagger, marksAt, barStagger, barRiseMs, traceMs, seriesStagger, sweepMs, labelFadeMs, totalMs: Math.max(totalMs, gridMs) };
}

// ------------------------------------------------------------------------------------------------- the board

/** The board's rect in px: the annotation's `rect` (0..1 of the screen), or centered at 62% x 58% of it. */
export function boardRect(rect: { x: number; y: number; w: number; h: number } | undefined, width: number, height: number): Box {
  const r = rect ?? { x: 0.19, y: 0.21, w: 0.62, h: 0.58 };
  const w = Math.max(120, r.w * width);
  const h = Math.max(90, r.h * height);
  return { x: Math.min(Math.max(0, r.x * width), Math.max(0, width - w)), y: Math.min(Math.max(0, r.y * height), Math.max(0, height - h)), w, h };
}

export interface LegendItem {
  name: string;
  color: string;
  /** Left of the swatch and the row's center line, px from the legend's top left. */
  x: number;
  y: number;
  w: number;
}

export const LEGEND_ROW_H = 18;
const SWATCH = 8;

/** Legend items (swatch + name) in rows no wider than `width`. */
export function layoutLegend(names: readonly string[], measure: Measure, width: number): { items: LegendItem[]; height: number } {
  const items: LegendItem[] = [];
  let x = 0;
  let row = 0;
  names.forEach((name, i) => {
    const w = SWATCH + 6 + Math.ceil(measure(name, CHART_FONT_SIZE));
    if (x > 0 && x + w > width) {
      x = 0;
      row++;
    }
    items.push({ name, color: seriesColor(i), x, y: row * LEGEND_ROW_H + LEGEND_ROW_H / 2, w });
    x += w + 14;
  });
  return { items, height: names.length ? (row + 1) * LEGEND_ROW_H : 0 };
}

export const BOARD_PAD = 18;
export const BOARD_TITLE_H = 30;

/** The parts of a board: the title row (if any), a legend row block of `legendHeight`, and the content box below. */
export function boardFrame(board: Box, hasTitle: boolean, legendHeight = 0): { title?: Box; legend?: Box; content: Box } {
  const inner = { x: board.x + BOARD_PAD, y: board.y + BOARD_PAD - 2, w: Math.max(1, board.w - BOARD_PAD * 2), h: board.h - BOARD_PAD * 2 + 2 };
  let y = inner.y;
  const out: { title?: Box; legend?: Box; content: Box } = { content: inner };
  if (hasTitle) {
    out.title = { x: inner.x, y, w: inner.w, h: BOARD_TITLE_H - 8 };
    y += BOARD_TITLE_H;
  }
  if (legendHeight > 0) {
    out.legend = { x: inner.x, y, w: inner.w, h: legendHeight };
    y += legendHeight + 8;
  }
  out.content = { x: inner.x, y, w: inner.w, h: Math.max(1, inner.y + inner.h - y) };
  return out;
}

/** Where a diagram draws inside its board's content area: a little in from the edges, so tiles and their shadows
 * never touch the board. */
export function diagramTarget(area: Box): Box {
  return { x: area.x + 6, y: area.y + 4, w: Math.max(1, area.w - 12), h: Math.max(1, area.h - 10) };
}

/** Room kept above and below a diagram when its board is fitted to it, px. */
export const DIAGRAM_FIT_MARGIN = 28;
/** The smallest a fitted diagram board gets, px. */
export const DIAGRAM_FIT_MIN_H = 180;

/** The board for a diagram. When the agent gave no rect, the default board's height is fitted to the drawing (a
 * one-row flow gets a short board, not a tall empty one), kept centered where the default board is. `drawingHeight`
 * lays the diagram out in a target box and says how tall it came out. */
export function diagramBoard(
  rect: { x: number; y: number; w: number; h: number } | undefined,
  width: number,
  height: number,
  hasTitle: boolean,
  drawingHeight: (target: Box) => number,
): Box {
  const board = boardRect(rect, width, height);
  if (rect) return board;
  const target = diagramTarget(boardFrame(board, hasTitle).content);
  const spare = target.h - drawingHeight(target);
  const h = Math.min(board.h, Math.max(DIAGRAM_FIT_MIN_H, board.h - spare + DIAGRAM_FIT_MARGIN * 2));
  return { x: board.x, y: board.y + (board.h - h) / 2, w: board.w, h };
}
