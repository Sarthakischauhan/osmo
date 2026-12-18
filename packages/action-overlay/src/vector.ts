// Polylines for everything the overlay traces on (arrows, rings, sketches, SVG paths, diagram edges, chart lines).
// Pure math in CSS px, no three.js.

import type { Point } from "./types";

/** Total length of a polyline, px. */
export function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  return total;
}

/** The same path with no segment longer than `step` px (each long segment split evenly), so revealing it a segment at
 * a time looks continuous. Repeated points are dropped. */
export function resample(points: readonly Point[], step = 4): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = out[out.length - 1];
    if (!prev) {
      out.push({ x: p.x, y: p.y });
      continue;
    }
    const d = Math.hypot(p.x - prev.x, p.y - prev.y);
    if (d < 1e-6) continue;
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) out.push({ x: prev.x + ((p.x - prev.x) * k) / n, y: prev.y + ((p.y - prev.y) * k) / n });
  }
  return out;
}

/** The first `fraction` (0..1) of a polyline by length, ending exactly at that length (the last point interpolated). */
export function partial(points: readonly Point[], fraction: number): Point[] {
  if (points.length < 2 || fraction >= 1) return points.slice();
  if (fraction <= 0) return points.length ? [{ ...points[0]! }] : [];
  const want = polylineLength(points) * fraction;
  const out: Point[] = [{ ...points[0]! }];
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (run + d >= want) {
      const k = d === 0 ? 0 : (want - run) / d;
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
      return out;
    }
    run += d;
    out.push({ ...b });
  }
  return out;
}

/** Points along a quadratic curve, `segments` + 1 of them. */
export function quadratic(from: Point, control: Point, to: Point, segments = 24): Point[] {
  return Array.from({ length: segments + 1 }, (_, i) => {
    const u = i / segments;
    const a = (1 - u) * (1 - u);
    const b = 2 * (1 - u) * u;
    const c = u * u;
    return { x: a * from.x + b * control.x + c * to.x, y: a * from.y + b * control.y + c * to.y };
  });
}

/** Points along a cubic curve, `segments` + 1 of them. */
export function cubic(p0: Point, p1: Point, p2: Point, p3: Point, segments = 24): Point[] {
  return Array.from({ length: segments + 1 }, (_, i) => {
    const u = i / segments;
    const v = 1 - u;
    const a = v * v * v;
    const b = 3 * v * v * u;
    const c = 3 * v * u * u;
    const d = u * u * u;
    return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
  });
}

/** The radii of an ellipse that rings a `w` x `h` box without cutting its corners: the box's half sizes times √2 (the
 * smallest such ellipse of the box's own proportions), plus a little room. */
export function ringRadii(w: number, h: number): { rx: number; ry: number } {
  return { rx: (w / 2) * Math.SQRT2 + 6, ry: (h / 2) * Math.SQRT2 + 6 };
}

/** An ellipse round the box (x, y, w, h), drawn the way a hand rings something: it starts at the top left, goes round
 * a little more than once and ends just past where it began. `wobble` (0..1) breaks the perfect curve. */
export function handRing(x: number, y: number, w: number, h: number, wobble = 0.35, segments = 72): Point[] {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const { rx, ry } = ringRadii(w, h);
  const start = Math.PI * 1.15;
  const sweep = Math.PI * 2 * 1.08;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const u = i / segments;
    const a = start + sweep * u;
    // The pen drifts slowly outwards over the turn, so the end overshoots the start instead of closing on it.
    const drift = 1 + wobble * 0.06 * u + wobble * 0.015 * Math.sin(u * Math.PI * 5);
    return { x: cx + Math.cos(a) * rx * drift, y: cy + Math.sin(a) * ry * drift };
  });
}

/** An arrowhead (two short strokes) at `tip`, pointing along the direction from `from` to `tip`. */
export function arrowHead(from: Point, tip: Point, size = 14, spread = 0.5): [Point[], Point[]] {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  const wing = (s: number): Point => ({ x: tip.x - Math.cos(a + s * spread) * size, y: tip.y - Math.sin(a + s * spread) * size });
  return [
    [wing(1), tip],
    [wing(-1), tip],
  ];
}
