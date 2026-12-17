import { describe, expect, it } from "vitest";
import { ARROW, offsetPolygon, polygonArea, polygonBounds } from "../src/cursorShape";
import { placeBox } from "../src/layout";

const screen = { width: 1440, height: 900 };
const pill = { width: 200, height: 28 };

describe("placeBox", () => {
  it("sits to the bottom right of the anchor when there is room", () => {
    const p = placeBox({ x: 400, y: 300 }, pill, screen, { offsetX: 20, offsetY: 24 });
    expect(p).toEqual({ x: 420, y: 324, flippedX: false, flippedY: false });
  });

  it("flips left near the right edge and above near the bottom", () => {
    const p = placeBox({ x: 1400, y: 890 }, pill, screen, { offsetX: 20, offsetY: 24 });
    expect(p.flippedX).toBe(true);
    expect(p.flippedY).toBe(true);
    expect(p.x + pill.width).toBeLessThanOrEqual(1400);
    expect(p.y + pill.height).toBeLessThanOrEqual(890);
  });

  it("always stays on screen", () => {
    for (const anchor of [
      { x: 0, y: 0 },
      { x: 1440, y: 0 },
      { x: 0, y: 900 },
      { x: 1440, y: 900 },
      { x: 720, y: 450 },
    ]) {
      for (const centerX of [false, true]) {
        const p = placeBox(anchor, pill, screen, { centerX, margin: 12 });
        expect(p.x).toBeGreaterThanOrEqual(12);
        expect(p.y).toBeGreaterThanOrEqual(12);
        expect(p.x + pill.width).toBeLessThanOrEqual(screen.width - 12);
        expect(p.y + pill.height).toBeLessThanOrEqual(screen.height - 12);
      }
    }
  });

  it("centers under the anchor when asked", () => {
    const p = placeBox({ x: 700, y: 300 }, { width: 100, height: 46 }, screen, { centerX: true, offsetY: 40 });
    expect(p.x).toBe(650);
    expect(p.y).toBe(340);
  });
});

describe("cursor outline", () => {
  it("is about 30 px tall with its tip at the origin", () => {
    const b = polygonBounds(ARROW);
    expect(b.minX).toBe(0);
    expect(b.minY).toBe(0);
    expect(b.maxY).toBeGreaterThanOrEqual(28);
    expect(b.maxY).toBeLessThanOrEqual(34);
  });

  it("grows outward and shrinks inward when offset", () => {
    const area = Math.abs(polygonArea(ARROW));
    expect(Math.abs(polygonArea(offsetPolygon(ARROW, 1.5)))).toBeGreaterThan(area);
    expect(Math.abs(polygonArea(offsetPolygon(ARROW, -1)))).toBeLessThan(area);
  });
});
