import { describe, expect, it } from "vitest";
import { arcPoint, arcToCenter, nestSubpaths, parseSvgPath, pointInPolygon } from "../src/svgPath";
import type { Point } from "../src/types";

const last = (pts: Point[]) => pts[pts.length - 1]!;
const close = (a: Point, b: Point, digits = 6) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

describe("parseSvgPath: lines", () => {
  it("reads M, L, H, V and Z, absolute and relative", () => {
    const [s] = parseSvgPath("M10 10 L20 10 V20 H10 Z");
    expect(s!.closed).toBe(true);
    expect(s!.points).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
      { x: 20, y: 20 },
      { x: 10, y: 20 },
      { x: 10, y: 10 },
    ]);
    const [r] = parseSvgPath("m10 10 l10 0 v10 h-10 z");
    expect(r!.points).toEqual(s!.points);
  });

  it("treats extra pairs after M as line-tos (relative after m)", () => {
    expect(parseSvgPath("M0 0 10 0 10 10")[0]!.points).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]);
    expect(parseSvgPath("m5 5 10 0 0 10")[0]!.points).toEqual([
      { x: 5, y: 5 },
      { x: 15, y: 5 },
      { x: 15, y: 15 },
    ]);
  });

  it("repeats a command for extra parameters", () => {
    expect(parseSvgPath("M0 0 H10 20 30")[0]!.points.map((p) => p.x)).toEqual([0, 10, 20, 30]);
    expect(parseSvgPath("M0 0 l1 1 1 1 1 1")[0]!.points).toHaveLength(4);
  });

  it("reads every number form: signs as separators, leading dots, exponents, run-on decimals", () => {
    expect(parseSvgPath("M-1-2L.5.5")[0]!.points).toEqual([
      { x: -1, y: -2 },
      { x: 0.5, y: 0.5 },
    ]);
    expect(parseSvgPath("M1e1,2E-1 L+3,4")[0]!.points).toEqual([
      { x: 10, y: 0.2 },
      { x: 3, y: 4 },
    ]);
    expect(parseSvgPath("M1.5.5 2.25-.75")[0]!.points).toEqual([
      { x: 1.5, y: 0.5 },
      { x: 2.25, y: -0.75 },
    ]);
  });

  it("starts a new subpath on each M, and after Z continues from the subpath's start", () => {
    const subs = parseSvgPath("M0 0 L10 0 L10 10 Z l5 5 M50 50 L60 60");
    expect(subs).toHaveLength(3);
    expect(subs[0]!.closed).toBe(true);
    expect(subs[1]!.points).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 5 },
    ]);
    expect(subs[2]!.points[0]).toEqual({ x: 50, y: 50 });
  });

  it("draws what parsed before an error, and nothing from garbage", () => {
    const subs = parseSvgPath("M0 0 L10 0 L10 x L20 20");
    expect(subs).toHaveLength(1);
    expect(last(subs[0]!.points)).toEqual({ x: 10, y: 0 });
    expect(parseSvgPath("hello")).toEqual([]);
    expect(parseSvgPath("10 10 20 20")).toEqual([]);
    expect(parseSvgPath("")).toEqual([]);
    expect(parseSvgPath("M5 5")).toEqual([]); // a lone point draws nothing
  });
});

describe("parseSvgPath: curves", () => {
  it("samples cubics and quadratics, ending exactly on their endpoints", () => {
    const [c] = parseSvgPath("M0 0 C0 10 10 10 10 0", { curveSegments: 8 });
    expect(c!.points).toHaveLength(9);
    expect(last(c!.points)).toEqual({ x: 10, y: 0 });
    expect(c!.points[4]!.y).toBeCloseTo(7.5);
    const [q] = parseSvgPath("M0 0 Q5 10 10 0", { curveSegments: 4 });
    expect(q!.points).toHaveLength(5);
    expect(q!.points[2]!.y).toBeCloseTo(5);
  });

  it("reflects the previous control point for S and T, and uses the current point otherwise", () => {
    const a = parseSvgPath("M0 0 C0 10 10 10 10 0 S20 -10 20 0")[0]!.points;
    const b = parseSvgPath("M0 0 C0 10 10 10 10 0 C10 -10 20 -10 20 0")[0]!.points;
    a.forEach((p, i) => close(p, b[i]!));
    const t = parseSvgPath("M0 0 Q5 10 10 0 T20 0")[0]!.points;
    const q = parseSvgPath("M0 0 Q5 10 10 0 Q15 -10 20 0")[0]!.points;
    t.forEach((p, i) => close(p, q[i]!));
    // S with no cubic before it: the first control point is the current point.
    const s = parseSvgPath("M0 0 S10 10 20 0")[0]!.points;
    const c = parseSvgPath("M0 0 C0 0 10 10 20 0")[0]!.points;
    s.forEach((p, i) => close(p, c[i]!));
  });

  it("handles relative curves", () => {
    const abs = parseSvgPath("M10 10 C10 20 20 20 20 10")[0]!.points;
    const rel = parseSvgPath("M10 10 c0 10 10 10 10 0")[0]!.points;
    rel.forEach((p, i) => close(p, abs[i]!));
  });
});

describe("parseSvgPath: arcs", () => {
  it("draws a half circle through the right points", () => {
    const [s] = parseSvgPath("M0 50 A50 50 0 0 1 100 50");
    const pts = s!.points;
    expect(last(pts)).toEqual({ x: 100, y: 50 });
    // Sweep flag 1 goes clockwise on screen (y down): from the left, over the top.
    for (const p of pts) expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(50, 6);
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(0, 6);
  });

  it("chooses the arc by the large-arc and sweep flags", () => {
    const small = parseSvgPath("M0 0 A10 10 0 0 1 10 10")[0]!.points;
    const large = parseSvgPath("M0 0 A10 10 0 1 1 10 10")[0]!.points;
    const length = (pts: Point[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y) : 0), 0);
    expect(length(small)).toBeCloseTo((Math.PI * 10) / 2, 0);
    expect(length(large)).toBeCloseTo((3 * Math.PI * 10) / 2, 0);
  });

  it("reads compact flags that run into the next number", () => {
    const compact = parseSvgPath("M0 0a10 10 0 0110 10")[0]!.points;
    const spaced = parseSvgPath("M0 0 a10 10 0 0 1 10 10")[0]!.points;
    expect(compact).toEqual(spaced);
  });

  it("scales up radii too small to reach the endpoint", () => {
    const a = arcToCenter(0, 0, 1, 1, 0, 0, 1, 100, 0)!;
    expect(a.rx).toBeCloseTo(50);
    expect(a.cx).toBeCloseTo(50);
    expect(a.cy).toBeCloseTo(0);
  });

  it("rotates ellipses by the x-axis rotation", () => {
    const a = arcToCenter(0, 0, 20, 10, 90, 0, 1, 0, 40)!;
    expect(a.rx).toBeCloseTo(20);
    expect(a.cx).toBeCloseTo(0);
    expect(a.cy).toBeCloseTo(20);
    close(arcPoint(a, a.theta), { x: 0, y: 0 });
    close(arcPoint(a, a.theta + a.delta), { x: 0, y: 40 });
  });

  it("is a straight line for a zero radius, and nothing for the same point", () => {
    expect(parseSvgPath("M0 0 A0 10 0 0 1 10 10")[0]!.points).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
    ]);
    expect(arcToCenter(5, 5, 10, 10, 0, 0, 1, 5, 5)).toBeNull();
  });

  it("draws a full circle from two arcs (the usual icon idiom)", () => {
    const [s] = parseSvgPath("M40 50 a10 10 0 1 0 20 0 a10 10 0 1 0 -20 0 z");
    for (const p of s!.points) expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(10, 6);
    expect(s!.closed).toBe(true);
  });
});

describe("filling", () => {
  const square = (x: number, y: number, s: number): Point[] => [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
  ];

  it("tests points against polygons", () => {
    expect(pointInPolygon({ x: 5, y: 5 }, square(0, 0, 10))).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, square(0, 0, 10))).toBe(false);
  });

  it("nests holes inside the innermost outline round them, even-odd", () => {
    const polys = [square(0, 0, 100), square(10, 10, 80), square(20, 20, 20), square(200, 0, 10)];
    const shapes = nestSubpaths(polys);
    expect(shapes).toEqual([
      { outer: 0, holes: [1] },
      { outer: 2, holes: [] },
      { outer: 3, holes: [] },
    ]);
  });
});
