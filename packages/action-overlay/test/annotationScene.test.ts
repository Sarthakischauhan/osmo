// The traced annotations' scene code, run in node: no WebGL is needed to build their geometry and step their frames
// (only label pills and chips need a 2D canvas, so these annotations have no labels).
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArrowEffect } from "../src/scene/arrow";
import { HighlightEffect } from "../src/scene/highlight";
import { SketchEffect } from "../src/scene/sketch";
import { cameraDistance, type Stage } from "../src/scene/stage";
import { SvgEffect } from "../src/scene/svg";
import type { TraceEffect } from "../src/scene/trace";
import { themeTokens } from "../src/theme";
import { ANNOTATION_FADE_MS } from "../src/timeline";
import { FakeCanvas, type FakeContext } from "./support/fakeCanvas";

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
      if (name === "box" || name === "circle" || name === "window") expect(full.meshes).toBeGreaterThan(0);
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

describe("a drawing written as SVG code", () => {
  afterEach(() => vi.unstubAllGlobals());

  const still = '<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="gold"/><circle cx="50" cy="50" r="20" fill="red"/></svg>';
  const moving = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"><animate attributeName="r" values="20;40" dur="1s" repeatCount="indefinite"/></circle></svg>';

  function draw(code: string, reducedMotion = false) {
    const canvases: FakeCanvas[] = [];
    vi.stubGlobal(
      "OffscreenCanvas",
      class extends FakeCanvas {
        constructor(width: number, height: number) {
          super(width, height);
          canvases.push(this);
        }
      },
    );
    const effect = new SvgEffect(stage(reducedMotion), { kind: "svg", code, height: 0.5 }, 1000, hold);
    const ctx: FakeContext = canvases[0]!.context;
    return { effect, ctx, canvas: canvases[0]!, frames: () => ctx.named("clearRect").length };
  }

  it("draws on, holds without repainting, fades and finishes", () => {
    const { effect, ctx, frames } = draw(still);
    effect.update(900);
    expect(effect.object.visible).toBe(false);
    expect(frames()).toBe(0);
    effect.update(1200);
    expect(effect.object.visible).toBe(true);
    effect.update(1000 + 3000);
    const drawn = frames();
    expect(ctx.named("fill").at(-1)!.state).toMatchObject({ fillStyle: "red", globalAlpha: 1 });
    effect.update(1000 + 3100);
    effect.update(1000 + 3200);
    expect(frames()).toBe(drawn);
    expect(effect.update(1000 + 2400 + hold + ANNOTATION_FADE_MS)).toBe(false);
    effect.dispose();
  });

  it("keeps painting while it moves, and stands still with reduced motion", () => {
    const live = draw(moving);
    live.effect.update(3000);
    const before = live.frames();
    live.effect.update(3016);
    expect(live.frames()).toBe(before + 1);
    const calm = draw(moving, true);
    calm.effect.update(1300);
    calm.effect.update(1900);
    expect(calm.frames()).toBe(1);
  });

  it("keeps a full-screen drawing's canvas to a size the GPU can take every frame", () => {
    const big = { ...stage(), width: 5120, height: 2880, dpr: 2 };
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const effect = new SvgEffect(big, { kind: "svg", code: still, rect: { x: 0, y: 0, w: 1, h: 1 } }, 0, hold);
    const picture = effect.object.children.at(-1) as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
    const { width, height } = picture.material.map!.image as FakeCanvas;
    expect(width * height).toBeLessThan(3_100_000);
    expect(picture.geometry.parameters).toMatchObject({ width: 2880, height: 2880 });
  });

  it("refuses to start for code it cannot draw or a place off the screen", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    expect(() => new SvgEffect(stage(), { kind: "svg", code: "<svg>" }, 0, hold)).toThrow();
    expect(() => new SvgEffect(stage(), { kind: "svg", code: still, at: { x: 0, y: 0 }, anchor: [500, 500] }, 0, hold)).toThrow();
  });
});
