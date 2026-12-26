// The shapes and timing of the annotations the agent draws to explain something (Clicky-style): a box, ring,
// underline or window frame round a region, a hand-drawn arrow, freehand sketches and SVG paths. Pure math in CSS px,
// no three.js: every stroke is a polyline plus a slot in a schedule, and what shows at time t follows from those alone.

import { ANNOTATION_FADE_MS, clamp, easeInOutCubic, envelope, quadraticPoint, travelControl } from "./timeline";
import type { Point } from "./types";
import { arrowHead, polylineLength, quadratic } from "./vector";
import type { Size } from "./layout";

/** A rectangle in CSS px (x, y is its top left). */
export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ------------------------------------------------------------------------------------------------- timing

/** When one stroke draws on: `at` ms after the annotation starts, over `ms`. */
export interface TraceStep {
  at: number;
  ms: number;
}

export interface ScheduleOptions {
  /** Pen speed, px per ms. */
  pxPerMs?: number;
  minMs?: number;
  /** No one stroke takes longer than this. */
  maxMs?: number;
  /** Everything is drawn by this long after the start (strokes are sped up to fit). */
  totalMs?: number;
  /** Pause between one stroke and the next. */
  gapMs?: number;
  /** 0..1: how much of a stroke's time the next one overlaps (0 = strictly one after another). */
  overlap?: number;
}

/** Schedules strokes of the given lengths in order, each taking time in proportion to its length (within min/max),
 * the whole sped up to fit `totalMs`. With reduced motion everything is there at once (it fades in instead). */
export function traceSchedule(lengths: readonly number[], opts: ScheduleOptions = {}, reducedMotion = false): TraceStep[] {
  if (reducedMotion) return lengths.map(() => ({ at: 0, ms: 0 }));
  const { pxPerMs = 1.6, minMs = 120, maxMs = 900, totalMs = 1600, gapMs = 60, overlap = 0 } = opts;
  const durations = lengths.map((len) => clamp(Math.max(0, len) / pxPerMs, minMs, maxMs));
  const steps: TraceStep[] = [];
  let at = 0;
  for (const ms of durations) {
    steps.push({ at, ms });
    at += ms * (1 - overlap) + gapMs;
  }
  const end = traceEnd(steps);
  if (end > totalMs && end > 0) {
    const k = totalMs / end;
    for (const s of steps) {
      s.at *= k;
      s.ms *= k;
    }
  }
  return steps;
}

/** When the last stroke of a schedule is fully drawn, ms after the start. */
export function traceEnd(steps: readonly TraceStep[]): number {
  return steps.reduce((end, s) => Math.max(end, s.at + s.ms), 0);
}

/** How much of a stroke shows `elapsed` ms after the annotation started, 0..1 (eased like a hand: slow off and on). */
export function traceProgress(elapsed: number, step: TraceStep): number {
  if (elapsed < step.at) return 0;
  if (step.ms <= 0) return 1;
  const k = (elapsed - step.at) / step.ms;
  return k >= 1 ? 1 : 0.3 * k + 0.7 * easeInOutCubic(k);
}

/** REDUCED_FADE_IN_MS: with reduced motion an annotation fades in whole instead of being traced. */
const REDUCED_FADE_IN_MS = 180;

/** An annotation's opacity: there as soon as it is being traced (or fading in with reduced motion), held `holdMs` after
 * it is fully drawn at `drawnMs`, then fading over ANNOTATION_FADE_MS. */
export function annotationAlpha(elapsed: number, drawnMs: number, holdMs: number, reducedMotion = false): number {
  return envelope(elapsed, reducedMotion ? REDUCED_FADE_IN_MS : 0, drawnMs + holdMs, ANNOTATION_FADE_MS);
}

/** When an annotation has finished fading, ms after its start. */
export const annotationEnd = (drawnMs: number, holdMs: number): number => drawnMs + holdMs + ANNOTATION_FADE_MS;

/** A fill or a label that comes in after the trace: 0..1 over `ms` from `at`. */
export function fadeInAfter(elapsed: number, at: number, ms: number): number {
  if (elapsed < at) return 0;
  return ms <= 0 ? 1 : Math.min(1, (elapsed - at) / ms);
}

// ------------------------------------------------------------------------------------------------- shapes

export const toPx = (r: { x: number; y: number; w: number; h: number }, viewport: Size): PxRect => ({
  x: r.x * viewport.width,
  y: r.y * viewport.height,
  w: r.w * viewport.width,
  h: r.h * viewport.height,
});

export const inflate = (r: PxRect, d: number): PxRect => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });

/** A deterministic 0..1 hash of a few numbers: the "hand" of a hand-drawn shape is the same every time it is drawn. */
function seeded(...values: number[]): number {
  let h = 2166136261;
  for (const v of values) {
    h ^= Math.round(v * 97) | 0;
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10007) / 10007;
}

/** A rounded rectangle's outline, from the end of its top-left corner, clockwise all the way round and closed. */
export function roundedRectPath(r: PxRect, radius: number, cornerSegments = 6): Point[] {
  const rr = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  const corners = [
    { cx: r.x + r.w - rr, cy: r.y + rr, a0: -Math.PI / 2 }, // top right
    { cx: r.x + r.w - rr, cy: r.y + r.h - rr, a0: 0 }, // bottom right
    { cx: r.x + rr, cy: r.y + r.h - rr, a0: Math.PI / 2 }, // bottom left
    { cx: r.x + rr, cy: r.y + rr, a0: Math.PI }, // top left
  ];
  const out: Point[] = [{ x: r.x + rr, y: r.y }];
  for (const c of corners) {
    for (let i = 0; i <= cornerSegments; i++) {
      const a = c.a0 + (Math.PI / 2) * (i / cornerSegments);
      out.push({ x: c.cx + Math.cos(a) * rr, y: c.cy + Math.sin(a) * rr });
    }
  }
  return out;
}

/** A box round a region as a hand draws it: a rounded rectangle a little outside the region, traced from the top left
 * clockwise, the line wavering slightly, and running a short way past where it began instead of closing exactly. */
export function handBox(r: PxRect, wobble = 1): Point[] {
  const box = inflate(r, 6);
  const path = roundedRectPath(box, Math.min(12, box.w / 4, box.h / 4), 5);
  const seed = seeded(r.x, r.y, r.w, r.h);
  const total = polylineLength(path);
  const out: Point[] = [];
  let run = 0;
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!;
    if (i > 0) run += Math.hypot(p.x - path[i - 1]!.x, p.y - path[i - 1]!.y);
    const u = total > 0 ? run / total : 0;
    // A slow waver outwards and back, plus the pen drifting out a little as it goes round.
    const d = wobble * (1.6 * Math.sin(u * Math.PI * 3 + seed * 6.28) + 2.2 * u);
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const len = Math.hypot(p.x - cx, p.y - cy) || 1;
    out.push({ x: p.x + ((p.x - cx) / len) * d, y: p.y + ((p.y - cy) / len) * d });
  }
  // The overshoot: on along the top edge past the start.
  const first = out[0]!;
  out.push({ x: first.x + Math.min(26, box.w * 0.2), y: first.y - 2.5 * wobble });
  return out;
}

/** An underline below a region: a slight smile, starting a touch left of it and finishing a touch higher at the right. */
export function underlinePath(r: PxRect): Point[] {
  const y = r.y + r.h + 7;
  return quadratic({ x: r.x - 4, y: y + 1 }, { x: r.x + r.w / 2, y: y + 6 }, { x: r.x + r.w + 6, y: y - 2 }, 28);
}

/** The frame round a window or widget: an exact rounded rectangle just outside it (the window's own corner radius). */
export function windowFramePath(r: PxRect): Point[] {
  return roundedRectPath(inflate(r, 4), 14, 8);
}

export interface ArrowShape {
  shaft: Point[];
  heads: [Point[], Point[]];
  control: Point;
}

/** A hand-drawn arrow: a quadratic curve that always bows the same way (upward on the screen, like the cursor's moves)
 * from `from` to `to`, and an arrowhead sized to the arrow. Straight with reduced motion. */
export function arrowShape(from: Point, to: Point, reducedMotion = false): ArrowShape {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  let control = travelControl(from, to, reducedMotion);
  if (!reducedMotion && dist > 1) {
    // A stronger bow than the cursor's: travelControl's bend is 0.12 of the distance; an arrow reads better at ~0.2.
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const k = Math.min(dist * 0.2, 110) / Math.max(1e-6, Math.hypot(control.x - mid.x, control.y - mid.y));
    control = { x: mid.x + (control.x - mid.x) * k, y: mid.y + (control.y - mid.y) * k };
  }
  const shaft = quadratic(from, control, to, Math.max(12, Math.min(48, Math.round(dist / 12))));
  const size = clamp(dist * 0.09, 10, 18);
  const heads = arrowHead(quadraticPoint(from, control, to, 0.9), to, size, 0.5);
  return { shaft, heads, control };
}

/** Bounds of a set of polylines (empty: a zero rect at the origin). */
export function boundsOf(lines: readonly (readonly Point[])[]): PxRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const line of lines) {
    for (const p of line) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// ------------------------------------------------------------------------------------------------- SVG placement

export interface DrawingPlace {
  rect?: { x: number; y: number; w: number; h: number };
  at?: Point;
  anchor?: readonly [number, number];
  height?: number;
}

export const DRAWING_HEIGHT = 0.4;

export function placeDrawing(place: DrawingPlace, viewBox: readonly [number, number, number, number], stretch: boolean, viewport: Size): PxRect {
  const [vx, vy, vw, vh] = viewBox;
  if (place.rect) {
    const rect = toPx(place.rect, viewport);
    if (stretch) return rect;
    const fit = Math.min(rect.w / vw, rect.h / vh);
    return { x: rect.x + (rect.w - vw * fit) / 2, y: rect.y + (rect.h - vh * fit) / 2, w: vw * fit, h: vh * fit };
  }
  const at = place.at ?? { x: 0.5, y: 0.5 };
  const [ax, ay] = place.anchor ?? [vx + vw / 2, vy + vh / 2];
  const scale = ((place.height ?? DRAWING_HEIGHT) * viewport.height) / vh;
  return { x: at.x * viewport.width - (ax - vx) * scale, y: at.y * viewport.height - (ay - vy) * scale, w: vw * scale, h: vh * scale };
}

export function intersect(a: PxRect, b: PxRect): PxRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

// ------------------------------------------------------------------------------------------------- label placement

/** Where an annotation's label pill goes: below the region, left-aligned with it; above when below has no room; else
 * just inside its top. Always on screen. Returns the pill's top-left. */
export function placeLabel(region: PxRect, size: Size, viewport: Size, gap = 12, margin = 12): Point {
  let y = region.y + region.h + gap;
  if (y + size.height > viewport.height - margin) {
    y = region.y - gap - size.height;
    if (y < margin) y = region.y + gap;
  }
  const x = clamp(region.x, margin, Math.max(margin, viewport.width - margin - size.width));
  return { x, y: clamp(y, margin, Math.max(margin, viewport.height - margin - size.height)) };
}

/** Where an arrow's label goes: behind its tail, so the arrow reads as coming out of the label. `heading` is the
 * direction the arrow leaves its tail in. Returns the pill's top-left, kept on screen. */
export function placeTailLabel(tail: Point, heading: Point, size: Size, viewport: Size, gap = 8, margin = 12): Point {
  const len = Math.hypot(heading.x, heading.y) || 1;
  const ux = heading.x / len;
  const uy = heading.y / len;
  // Back off along the heading far enough that the box's nearest edge is `gap` from the tail.
  const back = Math.abs(ux) * (size.width / 2) + Math.abs(uy) * (size.height / 2) + gap;
  const cx = tail.x - ux * back;
  const cy = tail.y - uy * back;
  return {
    x: clamp(cx - size.width / 2, margin, Math.max(margin, viewport.width - margin - size.width)),
    y: clamp(cy - size.height / 2, margin, Math.max(margin, viewport.height - margin - size.height)),
  };
}

/** Where a window frame's title chip sits: on the frame's top edge near its left, like a window's title tab; inside
 * the frame when the window touches the top of the screen. Returns the chip's top-left. */
export function placeWindowChip(frame: PxRect, size: Size, viewport: Size, margin = 6): Point {
  let y = frame.y - size.height + 2;
  if (y < margin) y = frame.y + 6;
  const x = clamp(frame.x + 16, margin, Math.max(margin, viewport.width - margin - size.width));
  return { x, y };
}
