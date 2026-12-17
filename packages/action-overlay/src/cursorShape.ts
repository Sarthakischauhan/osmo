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
