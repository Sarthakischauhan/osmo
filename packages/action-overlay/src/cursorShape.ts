// The classic arrow pointer's outline, in CSS px with the tip at (0, 0) and y pointing down the screen.

import type { Point } from "./types";

/** Scale from the 12x19 design grid to on-screen px: about 31 px tall, a little larger than a real pointer. */
export const CURSOR_SCALE = 1.62;

const ARROW_GRID: readonly Point[] = [
  { x: 0, y: 0 },
  { x: 0, y: 16.2 },
  { x: 3.9, y: 12.6 },
  { x: 6.5, y: 18.6 },
  { x: 9.1, y: 17.5 },
  { x: 6.6, y: 11.7 },
  { x: 11.7, y: 11.7 },
];

export const ARROW: readonly Point[] = ARROW_GRID.map((p) => ({ x: p.x * CURSOR_SCALE, y: p.y * CURSOR_SCALE }));

export function polygonArea(points: readonly Point[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function polygonCentroid(points: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

export function polygonBounds(points: readonly Point[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** Grows a simple polygon outward by `d` px with mitred corners (miters capped so sharp tips don't spike). Used for the
 * cursor's rim, which sits just behind the body. */
export function offsetPolygon(points: readonly Point[], d: number, miterLimit = 2.5): Point[] {
  const n = points.length;
  // Outward normal of edge a->b depends on the winding.
  const sign = polygonArea(points) > 0 ? 1 : -1;
  const normal = (a: Point, b: Point): Point => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: (sign * dy) / len, y: (-sign * dx) / len };
  };
  return points.map((p, i) => {
    const prev = points[(i - 1 + n) % n]!;
    const next = points[(i + 1) % n]!;
    const n1 = normal(prev, p);
    const n2 = normal(p, next);
    const mx = n1.x + n2.x;
    const my = n1.y + n2.y;
    const mlen = Math.hypot(mx, my);
    if (mlen < 1e-6) return { x: p.x + n1.x * d, y: p.y + n1.y * d };
    // Length along the bisector that keeps both edges `d` away: d / cos(half angle).
    const cosHalf = mlen / 2;
    const k = Math.min(miterLimit, 1 / Math.max(cosHalf, 1e-3)) * d;
    return { x: p.x + (mx / mlen) * k, y: p.y + (my / mlen) * k };
  });
}

/** A polygon with its corners rounded to `radius` (one for all corners, or one per corner; each corner an arc of
 * `segments` + 1 points), clockwise or not. */
export function roundedPolygon(points: readonly Point[], radius: number | readonly number[], segments = 6): Point[] {
  const n = points.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n]!;
    const p = points[i]!;
    const next = points[(i + 1) % n]!;
    const ax = prev.x - p.x;
    const ay = prev.y - p.y;
    const bx = next.x - p.x;
    const by = next.y - p.y;
    const la = Math.hypot(ax, ay) || 1;
    const lb = Math.hypot(bx, by) || 1;
    const ua = { x: ax / la, y: ay / la };
    const ub = { x: bx / lb, y: by / lb };
    const half = Math.acos(Math.max(-1, Math.min(1, ua.x * ub.x + ua.y * ub.y))) / 2;
    // Distance along each edge where the arc meets it, kept within half of each edge.
    const rad = typeof radius === "number" ? radius : (radius[i] ?? 0);
    const t = Math.min(rad / Math.tan(half), la / 2, lb / 2);
    const r = t * Math.tan(half);
    const a = { x: p.x + ua.x * t, y: p.y + ua.y * t };
    const b = { x: p.x + ub.x * t, y: p.y + ub.y * t };
    // The arc's center is along the bisector, r / sin(half) from the corner.
    const bis = { x: ua.x + ub.x, y: ua.y + ub.y };
    const bl = Math.hypot(bis.x, bis.y) || 1;
    const c = { x: p.x + (bis.x / bl) * (r / Math.sin(half)), y: p.y + (bis.y / bl) * (r / Math.sin(half)) };
    const a0 = Math.atan2(a.y - c.y, a.x - c.x);
    let sweep = Math.atan2(b.y - c.y, b.x - c.x) - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    for (let k = 0; k <= segments; k++) {
      const ang = a0 + (sweep * k) / segments;
      out.push({ x: c.x + Math.cos(ang) * r, y: c.y + Math.sin(ang) * r });
    }
  }
  return out;
}

/** The point of `points` furthest along the direction `heading` (radians, y down). */
export function extremePoint(points: readonly Point[], heading: number): Point {
  const dx = Math.cos(heading);
  const dy = Math.sin(heading);
  let best = points[0]!;
  let bestDot = -Infinity;
  for (const p of points) {
    const d = p.x * dx + p.y * dy;
    if (d > bestDot) {
      bestDot = d;
      best = p;
    }
  }
  return best;
}

/** The direction the resting arrow points, from the middle of its body to its tip, radians with y down. */
export const ARROW_HEADING = Math.atan2(-polygonCentroid(ARROW).y, -polygonCentroid(ARROW).x);

/**
 * The "buddy" cursor (Clicky-style): a rounded, slightly slim triangle about 30 px long, pointing the same way as the
 * arrow at rest. Built pointing straight up, turned to the arrow's heading, then moved so its rounded tip (its furthest
 * point that way) sits on (0, 0), the target pixel.
 */
export const BUDDY: readonly Point[] = (() => {
  const up: Point[] = [
    { x: 0, y: 0 },
    { x: 11.5, y: 27 },
    { x: -11.5, y: 27 },
  ];
  // A softly rounded tip that still reads as a point, and rounder back corners.
  const rounded = roundedPolygon(up, [2.6, 4.6, 4.6], 7);
  const turn = ARROW_HEADING + Math.PI / 2; // up (-π/2) to the arrow's heading
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const turned = rounded.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
  const tip = extremePoint(turned, ARROW_HEADING);
  return turned.map((p) => ({ x: p.x - tip.x, y: p.y - tip.y }));
})();
