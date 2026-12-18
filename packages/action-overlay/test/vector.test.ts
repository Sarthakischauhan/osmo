import { describe, expect, it } from "vitest";
import { arrowHead, cubic, handRing, partial, polylineLength, quadratic, resample } from "../src/vector";

describe("polylineLength", () => {
  it("sums the segments, and is 0 for a point or nothing", () => {
    expect(polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 10 }])).toBe(11);
    expect(polylineLength([{ x: 5, y: 5 }])).toBe(0);
    expect(polylineLength([])).toBe(0);
  });
});

describe("resample", () => {
  it("splits long segments evenly, keeps both ends and drops repeated points", () => {
    const out = resample([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }], 4);
    expect(out[0]).toEqual({ x: 0, y: 0 });
    expect(out[out.length - 1]).toEqual({ x: 10, y: 0 });
    expect(out).toHaveLength(4); // 0, 3.33, 6.67, 10
    for (let i = 1; i < out.length; i++) expect(out[i]!.x - out[i - 1]!.x).toBeLessThanOrEqual(4 + 1e-9);
    expect(polylineLength(out)).toBeCloseTo(10);
  });
});

describe("partial", () => {
  const line = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

  it("ends exactly at the fraction of the length", () => {
    const half = partial(line, 0.5);
    expect(half[half.length - 1]).toEqual({ x: 10, y: 0 });
    const q = partial(line, 0.75);
    expect(q[q.length - 1]).toEqual({ x: 10, y: 5 });
    expect(polylineLength(q)).toBeCloseTo(15);
  });

  it("gives the first point at 0 and the whole line at 1", () => {
    expect(partial(line, 0)).toEqual([{ x: 0, y: 0 }]);
    expect(partial(line, 1)).toEqual(line);
    expect(partial(line, 2)).toEqual(line);
  });
});

describe("curves", () => {
  it("quadratic and cubic start and end on their endpoints", () => {
    const q = quadratic({ x: 0, y: 0 }, { x: 50, y: -40 }, { x: 100, y: 0 }, 10);
    expect(q).toHaveLength(11);
    expect(q[0]).toEqual({ x: 0, y: 0 });
    expect(q[10]).toEqual({ x: 100, y: 0 });
    expect(q[5]!.y).toBeCloseTo(-20); // the middle of a quadratic is halfway to its control
    const c = cubic({ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 0 }, 8);
    expect(c[0]).toEqual({ x: 0, y: 0 });
    expect(c[8]).toEqual({ x: 100, y: 0 });
    expect(c[4]!.y).toBeCloseTo(37.5);
  });
});

describe("handRing", () => {
  it("goes round the box with room to spare and ends past where it began", () => {
    const ring = handRing(100, 100, 200, 80);
    for (const p of ring) {
      const inside = p.x > 100 && p.x < 300 && p.y > 100 && p.y < 180;
      expect(inside).toBe(false);
    }
    // More than one turn: the swept angle about the center exceeds 2π.
    let swept = 0;
    for (let i = 1; i < ring.length; i++) {
      const a = Math.atan2(ring[i - 1]!.y - 140, ring[i - 1]!.x - 200);
      const b = Math.atan2(ring[i]!.y - 140, ring[i]!.x - 200);
      let d = b - a;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      swept += d;
    }
    expect(Math.abs(swept)).toBeGreaterThan(2 * Math.PI);
  });
});

describe("arrowHead", () => {
  it("has two wings ending on the tip, behind it and either side of the shaft", () => {
    const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 14, 0.5);
    expect(a[1]).toEqual({ x: 100, y: 0 });
    expect(b[1]).toEqual({ x: 100, y: 0 });
    expect(a[0]!.x).toBeLessThan(100);
    expect(b[0]!.x).toBeLessThan(100);
    expect(Math.sign(a[0]!.y)).toBe(-Math.sign(b[0]!.y));
    expect(Math.hypot(a[0]!.x - 100, a[0]!.y)).toBeCloseTo(14);
  });
});
