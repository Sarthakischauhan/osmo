import { describe, expect, it } from "vitest";
import { createActionOverlay, fromDesktopAction, CLICK_LEAD_MS } from "../src/index";
import { CursorTrack, entryPoint } from "../src/track";
import { motionPoint, planMotion } from "../src/timeline";

describe("createActionOverlay without WebGL", () => {
  it("returns an unsupported overlay whose methods are harmless no-ops", () => {
    const canvas = { getContext: () => null, width: 0, height: 0 } as unknown as HTMLCanvasElement;
    const overlay = createActionOverlay(canvas, { autoRender: false, now: () => 0 });
    expect(overlay.supported).toBe(false);
    expect(() => {
      overlay.play({ kind: "click", x: 0.5, y: 0.5, label: "the Send button" });
      overlay.play({ kind: "look" });
      overlay.play(fromDesktopAction({ action: "type", text: "hi" })!);
      overlay.play({ kind: "point", x: 0.5, y: 0.5, label: "Send is here" });
      overlay.play({ kind: "highlight", rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }, shape: "window", label: "Safari" });
      overlay.play({ kind: "chart", chart: "bar", series: [{ name: "a", points: [{ x: "Mon", y: 3 }] }] });
      overlay.clear();
      overlay.resize(1440, 900, 2);
      overlay.renderAt(100);
      overlay.dispose();
    }).not.toThrow();
  });

  it("never throws when the canvas itself throws", () => {
    const canvas = {
      getContext: () => {
        throw new Error("no gl");
      },
    } as unknown as HTMLCanvasElement;
    expect(createActionOverlay(canvas).supported).toBe(false);
  });
});

describe("CursorTrack", () => {
  const viewport = { width: 1440, height: 900 };

  it("lands a click at its target by the click lead", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 10, y: 10 }, 0, { viewport });
    const arrival = track.moveTo({ x: 1430, y: 890 }, 1000, { viewport });
    expect(arrival - 1000).toBeLessThanOrEqual(CLICK_LEAD_MS);
    expect(track.position(arrival)).toEqual({ x: 1430, y: 890 });
  });

  it("takes over from where it is mid-move, without a jump", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 100, y: 100 }, 0, { viewport });
    track.moveTo({ x: 1300, y: 800 }, 1000, { viewport });
    const before = track.position(1100)!;
    track.moveTo({ x: 200, y: 700 }, 1100, { viewport });
    expect(track.position(1100)).toEqual(before);
  });

  it("starts from the reported pointer when it is not on screen yet", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 800, y: 400 }, 0, { from: { x: 20, y: 30 }, viewport });
    expect(track.position(0)).toEqual({ x: 20, y: 30 });
  });

  it("enters from close to the nearest edge when nothing says where the pointer is", () => {
    expect(entryPoint({ x: 1400, y: 450 }, viewport)).toEqual({ x: 1440, y: 450 });
    expect(entryPoint({ x: 700, y: 600 }, viewport)).toEqual({ x: 700, y: 740 });
  });

  it("fades in, idles out after 2.5 s, and fades on clear", () => {
    const track = new CursorTrack();
    const arrival = track.moveTo({ x: 500, y: 500 }, 0, { viewport });
    expect(track.alpha(0)).toBe(0);
    expect(track.alpha(arrival)).toBe(1);
    expect(track.alpha(arrival + 2400)).toBe(1);
    expect(track.alpha(arrival + 4000)).toBe(0);

    const t2 = new CursorTrack();
    t2.moveTo({ x: 500, y: 500 }, 0, { viewport });
    t2.hide(1000);
    expect(t2.alpha(1150)).toBeCloseTo(0.5);
    expect(t2.alpha(1300)).toBe(0);
  });

  it("is deterministic: the same moves give the same frame however often it is sampled", () => {
    const run = (samples: number[]) => {
      const track = new CursorTrack();
      track.moveTo({ x: 100, y: 100 }, 0, { viewport });
      for (const s of samples) track.frame(s);
      track.moveTo({ x: 900, y: 600 }, 500, { viewport });
      track.press(900);
      return track.frame(760);
    };
    expect(run([])).toEqual(run([10, 50, 120, 300, 499]));
  });

  it("leans into a move and settles after", () => {
    const track = new CursorTrack();
    track.moveTo({ x: 100, y: 450 }, 0, { viewport });
    const arrival = track.moveTo({ x: 1300, y: 450 }, 1000, { viewport });
    expect(track.frame(1000 + (arrival - 1000) / 2).tiltY).toBeGreaterThan(0.05);
    expect(Math.abs(track.frame(arrival + 2000).tiltY)).toBeLessThan(1e-6);
  });
});

describe("motion", () => {
  it("is continuous", () => {
    const m = planMotion({ x: 0, y: 0 }, { x: 1000, y: 500 }, 0);
    let prev = motionPoint(m, 0);
    for (let t = 4; t <= m.duration; t += 4) {
      const p = motionPoint(m, t);
      expect(Math.hypot(p.x - prev.x, p.y - prev.y)).toBeLessThan(40);
      prev = p;
    }
  });
});
