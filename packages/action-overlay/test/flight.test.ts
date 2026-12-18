import { describe, expect, it } from "vitest";
import { ARROW, ARROW_HEADING, BUDDY, extremePoint, polygonArea, polygonBounds, roundedPolygon } from "../src/cursorShape";
import { BUBBLE_TAIL_INSET, placeBubble } from "../src/layout";
import { plainLabel, wrapText } from "../src/text";
import {
  CLICK_LEAD_MS,
  FLIGHT_MAX_MS,
  FLIGHT_MIN_MS,
  POINTER_HEADING,
  SWOOP_SCALE,
  TRAVEL_MAX_MS,
  arrivalTime,
  flightControl,
  flightDuration,
  flightSpin,
  headingAt,
  motionPoint,
  planFlight,
  planMotion,
  swoopScale,
  travelDuration,
  wrapAngle,
} from "../src/timeline";
import { CursorTrack } from "../src/track";

const viewport = { width: 1440, height: 900 };

describe("flight timing", () => {
  it("takes 450 to 900 ms, longer for longer, and nothing for no move", () => {
    expect(flightDuration(0)).toBe(0);
    expect(flightDuration(20)).toBe(FLIGHT_MIN_MS);
    expect(flightDuration(5000)).toBe(FLIGHT_MAX_MS);
    expect(flightDuration(900)).toBeGreaterThan(flightDuration(300));
    for (const d of [50, 300, 900, 1600]) expect(flightDuration(d)).toBeGreaterThan(travelDuration(d));
  });

  it("is short with reduced motion", () => {
    expect(flightDuration(1200, true)).toBeLessThan(300);
  });

  it("leaves the click's travel and lead untouched", () => {
    expect(CLICK_LEAD_MS).toBe(420);
    expect(TRAVEL_MAX_MS).toBeLessThan(CLICK_LEAD_MS);
    const m = planMotion({ x: 0, y: 0 }, { x: 1400, y: 880 }, 0);
    expect(m.flight).toBeUndefined();
    expect(arrivalTime(m)).toBeLessThanOrEqual(CLICK_LEAD_MS);
  });
});

describe("flight arc", () => {
  it("lifts higher than a click's travel, and runs straight with reduced motion", () => {
    const from = { x: 100, y: 600 };
    const to = { x: 1100, y: 600 };
    const c = flightControl(from, to);
    expect(c.y).toBeLessThan(600 - 150);
    expect(flightControl(from, to, true)).toEqual({ x: 600, y: 600 });
  });

  it("loops a little even when flying straight down", () => {
    const c = flightControl({ x: 500, y: 100 }, { x: 500, y: 700 });
    expect(c.x).not.toBe(500);
    expect(c.y).toBeLessThan(400);
  });

  it("keeps the peak of the arc on screen", () => {
    const m = planFlight({ x: 100, y: 40 }, { x: 1300, y: 30 }, 0, false, viewport);
    for (let t = 0; t <= m.duration; t += 10) expect(motionPoint(m, t).y).toBeGreaterThan(5);
  });

  it("starts and lands exactly on its endpoints", () => {
    const m = planFlight({ x: 10, y: 800 }, { x: 1200, y: 200 }, 500);
    expect(motionPoint(m, 500)).toEqual({ x: 10, y: 800 });
    expect(motionPoint(m, arrivalTime(m))).toEqual({ x: 1200, y: 200 });
  });
});

describe("heading and spin", () => {
  it("measures the direction of travel along the curve", () => {
    const m = { from: { x: 0, y: 0 }, control: { x: 50, y: 0 }, to: { x: 100, y: 0 } };
    expect(headingAt(m, 0.5)).toBeCloseTo(0);
    const up = { from: { x: 0, y: 100 }, control: { x: 0, y: 50 }, to: { x: 0, y: 0 } };
    expect(headingAt(up, 0.3)).toBeCloseTo(-Math.PI / 2);
  });

  it("wraps angles into -π..π", () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(-Math.PI);
    expect(wrapAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
    expect(wrapAngle(7)).toBeCloseTo(7 - 2 * Math.PI);
  });

  it("faces the direction of travel mid-flight and is upright at both ends", () => {
    const m = planFlight({ x: 200, y: 700 }, { x: 1200, y: 300 }, 0);
    expect(flightSpin(m, 0)).toBe(0);
    expect(flightSpin(m, m.duration)).toBe(0);
    const mid = m.duration * 0.45;
    // At the middle the pointer's own heading plus its spin is the heading of travel.
    const facing = POINTER_HEADING + flightSpin(m, mid);
    const travel = headingAt(m, 0.5);
    expect(Math.abs(wrapAngle(facing - travel))).toBeLessThan(0.6);
  });

  it("never jumps, even when the turn is near half a circle", () => {
    // Heading down and right: almost opposite the resting pointer.
    const m = planFlight({ x: 100, y: 100 }, { x: 900, y: 800 }, 0);
    let prev = flightSpin(m, 0);
    for (let t = 5; t <= m.duration; t += 5) {
      const s = flightSpin(m, t);
      expect(Math.abs(s - prev)).toBeLessThan(0.2);
      prev = s;
    }
  });

  it("does not spin a click's travel or with reduced motion", () => {
    const travel = planMotion({ x: 100, y: 100 }, { x: 900, y: 800 }, 0);
    expect(flightSpin(travel, travel.duration / 2)).toBe(0);
    const flight = planFlight({ x: 100, y: 100 }, { x: 900, y: 800 }, 0, true);
    expect(flightSpin(flight, flight.duration / 2, true)).toBe(0);
  });
});

describe("swoop", () => {
  it("grows to about 1.26x mid-flight on a long move and is 1 at both ends", () => {
    const m = planFlight({ x: 100, y: 500 }, { x: 1300, y: 500 }, 0);
    expect(swoopScale(m, 0)).toBe(1);
    expect(swoopScale(m, m.duration)).toBe(1);
    expect(swoopScale(m, m.duration / 2)).toBeCloseTo(SWOOP_SCALE);
  });

  it("swoops less on a short move, not at all with reduced motion or for a click", () => {
    const short = planFlight({ x: 100, y: 500 }, { x: 160, y: 500 }, 0);
    expect(swoopScale(short, short.duration / 2)).toBeLessThan(1.05);
    const m = planFlight({ x: 100, y: 500 }, { x: 1300, y: 500 }, 0, true);
    expect(swoopScale(m, m.duration / 2, true)).toBe(1);
    const click = planMotion({ x: 100, y: 500 }, { x: 1300, y: 500 }, 0);
    expect(swoopScale(click, click.duration / 2)).toBe(1);
  });
});

describe("CursorTrack.flyTo", () => {
  it("lands on the target, upright and at normal size, with spin and swoop in between", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 100, y: 700 }, 0, { viewport });
    const arrival = track.flyTo({ x: 1200, y: 250 }, 1000, { viewport });
    expect(arrival - 1000).toBeGreaterThan(CLICK_LEAD_MS);
    expect(arrival - 1000).toBeLessThanOrEqual(FLIGHT_MAX_MS);
    const end = track.frame(arrival);
    expect([end.x, end.y, end.spin, end.scale]).toEqual([1200, 250, 0, 1]);
    const mid = track.frame(1000 + (arrival - 1000) / 2);
    expect(Math.abs(mid.spin)).toBeGreaterThan(0.2);
    expect(mid.scale).toBeGreaterThan(1.1);
  });

  it("is deterministic however often it is sampled", () => {
    const run = (samples: number[]) => {
      const track = new CursorTrack();
      track.flyTo({ x: 400, y: 400 }, 0, { viewport });
      for (const s of samples) track.frame(s);
      track.flyTo({ x: 1000, y: 200 }, 900, { viewport });
      return track.frame(1200);
    };
    expect(run([])).toEqual(run([16, 33, 100, 400, 850]));
  });

  it("leaves a click's move unturned and unscaled", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 100, y: 700 }, 0, { viewport });
    const arrival = track.moveTo({ x: 1200, y: 250 }, 1000, { viewport });
    const mid = track.frame(1000 + (arrival - 1000) / 2);
    expect(mid.spin).toBe(0);
    expect(mid.scale).toBe(1);
  });
});

describe("cursor shapes", () => {
  it("the resting pointer's heading is the arrow's, up and a little left", () => {
    expect(POINTER_HEADING).toBe(ARROW_HEADING);
    expect(ARROW_HEADING).toBeLessThan(-Math.PI / 2);
    expect(ARROW_HEADING).toBeGreaterThan(-Math.PI * 0.75);
  });

  it("the buddy's rounded tip is on the target pixel and it points the arrow's way", () => {
    // (0, 0) is on the outline, and nothing reaches further in the pointing direction (to float rounding).
    expect(BUDDY.some((p) => p.x === 0 && p.y === 0)).toBe(true);
    const tip = extremePoint(BUDDY, ARROW_HEADING);
    expect(tip.x * Math.cos(ARROW_HEADING) + tip.y * Math.sin(ARROW_HEADING)).toBeLessThan(0.01);
    const b = polygonBounds(BUDDY);
    expect(b.maxY - b.minY).toBeGreaterThan(22);
    expect(b.maxY - b.minY).toBeLessThan(34);
    // Like the arrow, the body hangs down and to the right of the tip.
    expect(b.minX).toBeGreaterThan(-12);
    expect(b.minY).toBeGreaterThan(-1);
    expect(Math.abs(polygonArea(BUDDY))).toBeGreaterThan(Math.abs(polygonArea(ARROW)) * 0.5);
  });

  it("rounds polygon corners without moving the edges' middles", () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const r = roundedPolygon(sq, 2, 4);
    expect(r).toHaveLength(4 * 5);
    expect(Math.abs(polygonArea(r))).toBeLessThan(100);
    expect(Math.abs(polygonArea(r))).toBeGreaterThan(100 - 4 * 4 + Math.PI * 4 - 0.5);
  });
});

describe("speech bubble", () => {
  const size = { width: 220, height: 56 };

  it("sits right of the cursor, centered on its body, with the tail pointing back", () => {
    const p = placeBubble({ x: 500, y: 400 }, size, viewport);
    expect(p.tailSide).toBe("left");
    expect(p.x).toBeGreaterThan(500 + 19); // clear of the cursor's body
    expect(p.y + p.tailY).toBeCloseTo(413);
  });

  it("flips left of the cursor near the right edge and stays on screen near the bottom", () => {
    const p = placeBubble({ x: 1400, y: 880 }, size, viewport);
    expect(p.tailSide).toBe("right");
    expect(p.x + size.width).toBeLessThan(1400);
    expect(p.y + size.height).toBeLessThanOrEqual(viewport.height - 12);
    expect(p.tailY).toBeGreaterThanOrEqual(BUBBLE_TAIL_INSET);
    expect(p.tailY).toBeLessThanOrEqual(size.height - BUBBLE_TAIL_INSET);
  });
});

describe("wrapText", () => {
  const measure = (s: string) => s.length * 7;

  it("wraps on words within the width", () => {
    const lines = wrapText("This is where you add a new card to the board", 140, measure);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(measure(l)).toBeLessThanOrEqual(140);
    expect(lines.join(" ")).toBe("This is where you add a new card to the board");
  });

  it("stops at the line limit with an ellipsis", () => {
    const lines = wrapText("one two three four five six seven eight nine ten eleven twelve", 70, measure, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith("…")).toBe(true);
    expect(measure(lines[1]!)).toBeLessThanOrEqual(70);
  });

  it("breaks a word too long for one line", () => {
    const lines = wrapText("https://example.com/a/very/long/path", 70, measure, 5);
    for (const l of lines) expect(measure(l)).toBeLessThanOrEqual(70);
    expect(lines.join("")).toBe("https://example.com/a/very/long/path");
  });

  it("collapses whitespace and gives nothing for nothing", () => {
    expect(wrapText("  a \n b  ", 1000, measure)).toEqual(["a b"]);
    expect(wrapText("   ", 1000, measure)).toEqual([]);
    expect(plainLabel("  the\nSend   button ")).toBe("the Send button");
    expect(plainLabel("   ")).toBeNull();
  });
});
