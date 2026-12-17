import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLICK_LEAD_MS,
  INPUT_LEAD_MS,
  RIPPLE_MS,
  caretVisible,
  easeInOutCubic,
  envelope,
  keyPress,
  keyTiming,
  lookFrame,
  motionPoint,
  planMotion,
  pressDepth,
  revealedCount,
  rippleFrame,
  scrollFrame,
  travelControl,
  travelDuration,
  typingTiming,
} from "../src/timeline";

describe("lead times", () => {
  it("are the numbers the desktop app hard-codes, as plain constants", () => {
    expect(CLICK_LEAD_MS).toBe(420);
    expect(INPUT_LEAD_MS).toBe(120);
    const src = readFileSync(new URL("../src/timeline.ts", import.meta.url), "utf8");
    expect(src).toMatch(/^export const CLICK_LEAD_MS = 420;$/m);
    expect(src).toMatch(/^export const INPUT_LEAD_MS = 120;$/m);
  });
});

describe("travel", () => {
  it("arrives before the real click however far the move", () => {
    for (const d of [1, 10, 100, 500, 1500, 4000, 10000]) {
      expect(travelDuration(d)).toBeLessThan(CLICK_LEAD_MS);
      expect(travelDuration(d, true)).toBeLessThan(CLICK_LEAD_MS);
    }
  });

  it("takes longer for longer moves, and no time for none", () => {
    expect(travelDuration(0)).toBe(0);
    expect(travelDuration(400)).toBeGreaterThan(travelDuration(50));
    expect(travelDuration(5000)).toBe(travelDuration(9000)); // capped
  });

  it("starts and ends exactly on its endpoints", () => {
    const m = planMotion({ x: 10, y: 900 }, { x: 1700, y: 120 }, 1000);
    expect(motionPoint(m, 1000)).toEqual({ x: 10, y: 900 });
    expect(motionPoint(m, 1000 + m.duration)).toEqual({ x: 1700, y: 120 });
    expect(motionPoint(m, 99999)).toEqual({ x: 1700, y: 120 });
    expect(motionPoint(m, 0)).toEqual({ x: 10, y: 900 });
    expect(1000 + m.duration).toBeLessThanOrEqual(1000 + CLICK_LEAD_MS);
  });

  it("curves upward on the screen, and runs straight with reduced motion", () => {
    const from = { x: 100, y: 500 };
    const to = { x: 900, y: 500 };
    expect(travelControl(from, to).y).toBeLessThan(500);
    expect(travelControl(from, to, true)).toEqual({ x: 500, y: 500 });
    expect(travelControl(to, from).y).toBeLessThan(500);
  });

  it("eases monotonically from 0 to 1", () => {
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const v = easeInOutCubic(i / 100);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(-3)).toBe(0);
    expect(easeInOutCubic(7)).toBe(1);
  });
});

describe("effects over time", () => {
  it("envelope rises, holds and falls", () => {
    expect(envelope(-1, 100, 500, 100)).toBe(0);
    expect(envelope(50, 100, 500, 100)).toBeCloseTo(0.5);
    expect(envelope(300, 100, 500, 100)).toBe(1);
    expect(envelope(550, 100, 500, 100)).toBeCloseTo(0.5);
    expect(envelope(700, 100, 500, 100)).toBe(0);
  });

  it("presses in and comes back out", () => {
    expect(pressDepth(-10)).toBe(0);
    expect(pressDepth(100)).toBe(1);
    expect(pressDepth(1000)).toBe(0);
  });

  it("ripples with three rings, or one with reduced motion, and ends", () => {
    expect(rippleFrame(200).rings.length).toBe(3);
    expect(rippleFrame(200, true).rings.length).toBe(1);
    expect(rippleFrame(RIPPLE_MS).done).toBe(true);
    const r1 = rippleFrame(150).rings[0]!.radius;
    const r2 = rippleFrame(300).rings[0]!.radius;
    expect(r2).toBeGreaterThan(r1);
  });

  it("reveals typed text at ~30 ms a character, capped at 1.2 s", () => {
    const short = typingTiming(10);
    expect(short.msPerChar).toBe(30);
    expect(short.revealMs).toBe(300);
    const long = typingTiming(1000);
    expect(long.revealMs).toBeCloseTo(1200);
    expect(revealedCount(10, 0, short)).toBe(0);
    expect(revealedCount(10, 1, short)).toBe(1);
    expect(revealedCount(10, 5000, short)).toBe(10);
  });

  it("keeps the caret solid while typing and blinks it after", () => {
    const t = typingTiming(10);
    expect(caretVisible(100, t)).toBe(true);
    expect(caretVisible(t.revealMs + 10, t)).toBe(true);
    expect(caretVisible(t.revealMs + 600, t)).toBe(false);
    expect(caretVisible(t.revealMs + 1100, t)).toBe(true);
  });

  it("presses keys in order and releases them together", () => {
    const t = keyTiming(3);
    expect(keyPress(t.downAt[1]! - 1, 1, t)).toBe(0);
    expect(keyPress(t.downAt[1]! + 200, 1, t)).toBe(1);
    expect(keyPress(t.downAt[0]! + 30, 0, t)).toBeGreaterThan(keyPress(t.downAt[0]! + 30, 1, t));
    const after = t.releaseAt + 500;
    expect([0, 1, 2].map((i) => keyPress(after, i, t))).toEqual([0, 0, 0]);
  });

  it("scrolls chevrons down for negative amounts, more of them for bigger scrolls", () => {
    expect(scrollFrame(200, -3).direction).toBe(1);
    expect(scrollFrame(200, 3).direction).toBe(-1);
    expect(scrollFrame(200, -10).chevrons.length).toBeGreaterThan(scrollFrame(200, -1).chevrons.length);
    expect(scrollFrame(99999, -3).done).toBe(true);
  });

  it("keeps the look cue brief", () => {
    expect(lookFrame(250).alpha).toBeGreaterThan(0);
    expect(lookFrame(600).done).toBe(true);
    expect(lookFrame(100, true).sweep).toBeLessThan(0);
  });
});
