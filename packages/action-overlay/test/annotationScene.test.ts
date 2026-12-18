// The traced annotations' scene code, run in node: no WebGL is needed to build their geometry and step their frames
// (only label pills and chips need a 2D canvas, so these annotations have no labels).
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { ArrowEffect } from "../src/scene/arrow";
import { HighlightEffect } from "../src/scene/highlight";
import { SketchEffect } from "../src/scene/sketch";
import { cameraDistance, type Stage } from "../src/scene/stage";
import { SvgEffect } from "../src/scene/svg";
import type { TraceEffect } from "../src/scene/trace";
import { themeTokens } from "../src/theme";
import { ANNOTATION_FADE_MS } from "../src/timeline";

const stage = (reducedMotion = false): Stage => ({
  width: 1440,
  height: 900,
  dpr: 1,
  distance: cameraDistance(900),
  theme: themeTokens("dark"),
  reducedMotion,
  softDot: new THREE.Texture(),
});

/** The visible lines and meshes under an effect, and how many line segments show. */
function shown(effect: TraceEffect): { lines: number; segments: number; meshes: number } {
  let lines = 0;
  let segments = 0;
  let meshes = 0;
  effect.object.traverseVisible((o) => {
    const line = o as THREE.Mesh & { isLine2?: boolean; geometry: THREE.InstancedBufferGeometry };
    if (line.isLine2) {
      lines++;
      segments += line.geometry.instanceCount;
    } else if ((o as THREE.Mesh).isMesh) meshes++;
  });
  return { lines, segments, meshes };
}

const hold = 2000;

describe("traced annotations", () => {
  const cases: [string, (s: Stage) => TraceEffect][] = [
    ["arrow", (s) => new ArrowEffect(s, { kind: "arrow", from: { x: 0.2, y: 0.6 }, to: { x: 0.7, y: 0.3 } }, 1000, hold)],
    [
      "sketch",
      (s) =>
        new SketchEffect(s, { kind: "sketch", strokes: [[{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.2 }], [{ x: 0.3, y: 0.3 }, { x: 0.4, y: 0.5 }, { x: 0.5, y: 0.3 }]] }, 1000, hold),
    ],
    ["box", (s) => new HighlightEffect(s, { kind: "highlight", rect: { x: 0.3, y: 0.3, w: 0.2, h: 0.1 } }, 1000, hold)],
    ["circle", (s) => new HighlightEffect(s, { kind: "highlight", rect: { x: 0.3, y: 0.3, w: 0.2, h: 0.1 }, shape: "circle", accent: "amber" }, 1000, hold)],
    ["underline", (s) => new HighlightEffect(s, { kind: "highlight", rect: { x: 0.3, y: 0.3, w: 0.2, h: 0.05 }, shape: "underline" }, 1000, hold)],
    ["window", (s) => new HighlightEffect(s, { kind: "highlight", rect: { x: 0.3, y: 0.2, w: 0.5, h: 0.6 }, shape: "window" }, 1000, hold)],
    [
      "svg",
      (s) =>
        new SvgEffect(
          s,
          { kind: "svg", paths: [{ d: "M10 10 h80 v80 h-80 z M30 30 h40 v40 h-40 z", fill: true }, { d: "M50 5 a45 45 0 1 1 -0.01 0 z", accent: "red" }] },
          1000,
          hold,
        ),
    ],
  ];

  for (const [name, make] of cases) {
    it(`${name}: draws on, holds, fades and finishes`, () => {
      const e = make(stage());
      expect(e.update(900)).toBe(true); // not started yet
      expect(e.object.visible).toBe(false);
      e.update(1000 + 60);
      const early = shown(e).segments;
      e.update(1000 + 5000 - hold - ANNOTATION_FADE_MS); // well into the draw
      const later = shown(e).segments;
      expect(later).toBeGreaterThanOrEqual(early);
      // Fully drawn and holding: everything showing.
      expect(e.update(1000 + 2600)).toBe(true);
      const full = shown(e);
      expect(full.lines).toBeGreaterThan(0);
      if (name === "box" || name === "circle" || name === "window" || name === "svg") expect(full.meshes).toBeGreaterThan(0);
      // Long after: finished.
      expect(e.update(1000 + 2600 + hold + ANNOTATION_FADE_MS + 100)).toBe(false);
      e.dispose();
    });
  }

  it("is the same frame however often it is stepped", () => {
    const a = cases[0]![1](stage());
    const b = cases[0]![1](stage());
    for (let t = 1000; t < 1500; t += 16) a.update(t);
    b.update(1500);
    a.update(1500);
    expect(shown(a)).toEqual(shown(b));
  });

  it("fades out when cut (cleared or pushed off the stack)", () => {
    const e = cases[2]![1](stage());
    e.update(1500);
    e.cut(1500, 300);
    expect(e.update(1700)).toBe(true);
    expect(e.update(1801)).toBe(false);
  });

  it("is fully drawn at once with reduced motion", () => {
    const e = cases[0]![1](stage(true));
    e.update(1001);
    const s = shown(e);
    e.update(1400);
    expect(shown(e)).toEqual(s);
    expect(s.lines).toBeGreaterThan(0);
  });
});
