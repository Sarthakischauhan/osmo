import { describe, expect, it } from "vitest";
import {
  annotationAlpha,
  annotationEnd,
  arrowShape,
  boundsOf,
  intersect,
  placeDrawing,
  handBox,
  placeLabel,
  placeTailLabel,
  placeWindowChip,
  roundedRectPath,
  traceEnd,
  traceProgress,
  traceSchedule,
  underlinePath,
  windowFramePath,
} from "../src/annotate";
import { ANNOTATION_FADE_MS } from "../src/timeline";
import { polylineLength } from "../src/vector";

const screen = { width: 1440, height: 900 };

describe("traceSchedule", () => {
  it("draws strokes one after another, longer strokes for longer", () => {
    const steps = traceSchedule([100, 400], { pxPerMs: 1, minMs: 50, maxMs: 1000, totalMs: 5000, gapMs: 20 });
    expect(steps).toEqual([
      { at: 0, ms: 100 },
      { at: 120, ms: 400 },
    ]);
    expect(traceEnd(steps)).toBe(520);
  });

  it("keeps each stroke within its min and max, and the whole within the total", () => {
    const steps = traceSchedule([1, 100000, 500, 500, 500], { pxPerMs: 1, minMs: 80, maxMs: 900, totalMs: 1600, gapMs: 50 });
    expect(steps[0]!.ms).toBeGreaterThan(0);
    expect(traceEnd(steps)).toBeCloseTo(1600);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!.at).toBeGreaterThan(steps[i - 1]!.at);
  });

  it("overlaps strokes when asked", () => {
    const steps = traceSchedule([200, 200], { pxPerMs: 1, gapMs: 0, overlap: 0.5, totalMs: 9999 });
    expect(steps[1]!.at).toBe(100);
  });

  it("shows everything at once with reduced motion", () => {
    expect(traceSchedule([100, 900], {}, true)).toEqual([
      { at: 0, ms: 0 },
      { at: 0, ms: 0 },
    ]);
  });
});

describe("traceProgress and annotationAlpha", () => {
  it("runs 0 to 1 over the step, monotonically", () => {
    const step = { at: 100, ms: 400 };
    expect(traceProgress(50, step)).toBe(0);
    expect(traceProgress(500, step)).toBe(1);
    let prev = 0;
    for (let t = 100; t <= 520; t += 10) {
      const p = traceProgress(t, step);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
    expect(traceProgress(0, { at: 0, ms: 0 })).toBe(1);
  });

  it("holds after it is drawn, then fades", () => {
    expect(annotationAlpha(10, 800, 4000)).toBe(1);
    expect(annotationAlpha(4800, 800, 4000)).toBe(1);
    expect(annotationAlpha(4800 + ANNOTATION_FADE_MS / 2, 800, 4000)).toBeCloseTo(0.5);
    expect(annotationAlpha(annotationEnd(800, 4000), 800, 4000)).toBe(0);
    // Reduced motion fades in instead of tracing.
    expect(annotationAlpha(0, 0, 4000, true)).toBe(0);
    expect(annotationAlpha(400, 0, 4000, true)).toBe(1);
  });
});

describe("shapes", () => {
  const r = { x: 200, y: 300, w: 240, h: 60 };

  it("rounded rects start after the top-left corner, go clockwise and close", () => {
    const path = roundedRectPath(r, 10, 4);
    expect(path[0]).toEqual({ x: 210, y: 300 });
    const end = path[path.length - 1]!;
    expect(end.x).toBeCloseTo(210);
    expect(end.y).toBeCloseTo(300);
    // Clockwise on screen: the next corner reached is the top right.
    expect(path[1]!.x).toBeGreaterThan(400);
    expect(polylineLength(path)).toBeCloseTo(2 * (240 + 60) - 8 * 10 + 2 * Math.PI * 10, -1);
  });

  it("a hand box stays outside the region, overshoots its start, and is the same every time", () => {
    const box = handBox(r);
    for (const p of box) {
      const inside = p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
      expect(inside).toBe(false);
    }
    expect(box[box.length - 1]!.x).toBeGreaterThan(box[0]!.x + 10);
    expect(handBox(r)).toEqual(box);
  });

  it("underlines sit under the region and span it", () => {
    const line = underlinePath(r);
    for (const p of line) expect(p.y).toBeGreaterThan(r.y + r.h);
    expect(line[0]!.x).toBeLessThan(r.x);
    expect(line[line.length - 1]!.x).toBeGreaterThan(r.x + r.w);
  });

  it("window frames are just outside the window", () => {
    const frame = windowFramePath(r);
    const b = boundsOf([frame]);
    expect(b.x).toBeCloseTo(r.x - 4);
    expect(b.w).toBeCloseTo(r.w + 8);
  });

  it("arrows bow upward, end on the target, and point their head at it", () => {
    const from = { x: 100, y: 500 };
    const to = { x: 700, y: 500 };
    const a = arrowShape(from, to);
    expect(a.shaft[0]).toEqual(from);
    expect(a.shaft[a.shaft.length - 1]).toEqual(to);
    expect(a.control.y).toBeLessThan(500);
    expect(a.heads[0][1]).toEqual(to);
    expect(a.heads[0][0]!.x).toBeLessThan(to.x);
    // Bowing the same way whichever way it goes.
    expect(arrowShape(to, from).control.y).toBeLessThan(500);
    // Straight with reduced motion.
    expect(arrowShape(from, to, true).control).toEqual({ x: 400, y: 500 });
  });
});

describe("placing a drawing", () => {
  const box = [0, 0, 200, 100] as const;

  it("is 40% of the screen's height in the middle when nothing says where", () => {
    expect(placeDrawing({}, box, false, screen)).toEqual({ x: 360, y: 270, w: 720, h: 360 });
  });

  it("puts the anchor exactly on the point, whatever the screen's shape", () => {
    const place = placeDrawing({ at: { x: 0.25, y: 0.5 }, anchor: [150, 100], height: 0.2 }, box, false, screen);
    expect(place).toEqual({ x: 360 - 150 * 1.8, y: 450 - 180, w: 360, h: 180 });
    const shifted = placeDrawing({ at: { x: 0, y: 0 }, anchor: [10, 10], height: 1 }, [10, 10, 100, 100], false, screen);
    expect(shifted).toEqual({ x: 0, y: 0, w: 900, h: 900 });
  });

  it("fits a rect like xMidYMid meet, and fills it when the drawing says to stretch", () => {
    const rect = { x: 0, y: 0, w: 0.5, h: 1 };
    expect(placeDrawing({ rect }, box, false, screen)).toEqual({ x: 0, y: 270, w: 720, h: 360 });
    expect(placeDrawing({ rect }, box, true, screen)).toEqual({ x: 0, y: 0, w: 720, h: 900 });
  });

  it("keeps only what is on the screen", () => {
    expect(intersect({ x: -10, y: 5, w: 30, h: 10 }, { x: 0, y: 0, w: 100, h: 100 })).toEqual({ x: 0, y: 5, w: 20, h: 10 });
    expect(intersect({ x: -10, y: 5, w: 10, h: 10 }, { x: 0, y: 0, w: 100, h: 100 })).toBeNull();
  });
});

describe("label placement", () => {
  const size = { width: 160, height: 28 };

  it("goes below the region, above near the bottom, and stays on screen", () => {
    expect(placeLabel({ x: 100, y: 100, w: 200, h: 50 }, size, screen)).toEqual({ x: 100, y: 162 });
    const low = placeLabel({ x: 100, y: 820, w: 200, h: 60 }, size, screen);
    expect(low.y + size.height).toBeLessThanOrEqual(820);
    const right = placeLabel({ x: 1400, y: 100, w: 30, h: 30 }, size, screen);
    expect(right.x + size.width).toBeLessThanOrEqual(screen.width - 12);
  });

  it("puts an arrow's label behind its tail", () => {
    // An arrow heading right: the label ends left of the tail.
    const p = placeTailLabel({ x: 600, y: 400 }, { x: 1, y: 0 }, size, screen);
    expect(p.x + size.width).toBeLessThanOrEqual(600);
    expect(p.y + size.height / 2).toBeCloseTo(400);
    // Heading down: the label sits above the tail.
    const q = placeTailLabel({ x: 600, y: 400 }, { x: 0, y: 1 }, size, screen);
    expect(q.y + size.height).toBeLessThanOrEqual(400);
  });

  it("sits a window's chip on the frame's top edge, or inside when the window touches the top", () => {
    const chip = placeWindowChip({ x: 300, y: 200, w: 600, h: 400 }, { width: 120, height: 22 }, screen);
    expect(chip.y + 22).toBeGreaterThan(200);
    expect(chip.y).toBeLessThan(200);
    expect(chip.x).toBe(316);
    const top = placeWindowChip({ x: 300, y: 2, w: 600, h: 400 }, { width: 120, height: 22 }, screen);
    expect(top.y).toBeGreaterThan(2);
  });
});
