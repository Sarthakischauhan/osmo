import { describe, expect, it } from "vitest";
import { MOODS, PRESETS, initialFrame, motionOf, orbMode, step, voiceEnvelope } from "../src/orbVisual";

describe("orbMode", () => {
  it("is amber only while connected, not busy, and a choice is pending", () => {
    expect(orbMode("connected", "listening", true)).toBe("awaiting");
    expect(orbMode("connected", "idle", true)).toBe("awaiting");
    expect(orbMode("connected", "listening", false)).toBe("listening");
    expect(orbMode("disconnected", "idle", true)).toBe("idle");
    expect(orbMode("connected", "speaking", true)).toBe("speaking");
    expect(orbMode("connected", "thinking", true)).toBe("thinking");
    expect(orbMode("connected", "working", false)).toBe("thinking");
    expect(orbMode("connecting", "idle", false)).toBe("connecting");
  });

  it("uses distinct colors and glow for each state while preserving state-specific motion", () => {
    expect(PRESETS.idle.colors[1]).not.toEqual(PRESETS.listening.colors[1]);
    expect(PRESETS.awaiting.colors[1]).toEqual([251, 191, 36]);
    expect(PRESETS.speaking.glow).toBeGreaterThan(PRESETS.idle.glow);
    expect(PRESETS.thinking.speed).not.toBe(PRESETS.speaking.speed);
  });
});

describe("step", () => {
  it("follows the voice in every state, with fast attack and slower release", () => {
    const frame = initialFrame("speaking");
    step(frame, "speaking", 1, 0.05, false);
    const attacked = frame.level;
    expect(attacked).toBeGreaterThan(0.5);
    step(frame, "speaking", 0, 0.05, false);
    expect(frame.level).toBeGreaterThan(attacked * 0.6);
    expect(frame.level).toBeLessThan(attacked);
    const listening = initialFrame("listening");
    step(listening, "listening", 1, 0.05, false);
    expect(listening.level).toBeGreaterThan(0.5);
  });

  it("freezes motion when reduced motion is requested", () => {
    const frame = initialFrame("speaking");
    step(frame, "speaking", 0, 1, true);
    expect(frame.time).toBe(0);
    expect(frame.preset.colors).toEqual(PRESETS.speaking.colors);
    expect(frame.preset.glow).toBe(PRESETS.speaking.glow);
  });
});

describe("moods", () => {
  const settle = (mood: Parameters<typeof initialFrame>[0], seconds: number, from: Parameters<typeof initialFrame>[0] = "idle") => {
    const frame = initialFrame(from);
    for (let t = 0; t < seconds; t += 1 / 60) step(frame, mood, 0, 1 / 60, false);
    return frame;
  };

  it("has a preset for every mood, and the session states keep their motion still", () => {
    for (const mood of MOODS) expect(PRESETS[mood]).toBeDefined();
    for (const mode of ["idle", "listening", "connecting", "awaiting", "thinking", "speaking"] as const) {
      const { lift, pulse, shake, squash, orbit, dim } = PRESETS[mode];
      expect([lift, pulse, shake, squash, orbit, dim]).toEqual([0, 0, 0, 0, 0, 0]);
    }
  });

  it("happy hops twice and lands, error shakes and stops", () => {
    const hopping = settle("happy", 0.25);
    expect(motionOf(hopping).dy).toBeGreaterThan(0.02);
    expect(motionOf(settle("happy", 1.5)).dy).toBe(0);
    const shaking = settle("error", 0.05);
    expect(Math.abs(motionOf(shaking).dx)).toBeGreaterThan(0.005);
    expect(Math.abs(motionOf(settle("error", 2)).dx)).toBeLessThan(0.0005);
  });

  it("a hop plays again only when the mood changes", () => {
    const frame = settle("happy", 1.5);
    step(frame, "happy", 0, 0.2, false);
    expect(motionOf(frame).dy).toBe(0);
    step(frame, "idle", 0, 0.01, false);
    step(frame, "happy", 0, 0.2, false);
    expect(motionOf(frame).dy).toBeGreaterThan(0);
  });

  it("attention beats a ring, working circles a satellite, sleepy dims and flattens", () => {
    expect(motionOf(settle("attention", 2)).ringAlpha).toBeGreaterThan(0);
    expect(motionOf(settle("idle", 2)).ringAlpha).toBe(0);
    const working = settle("working", 2);
    const before = motionOf(working).orbit;
    step(working, "working", 0, 0.1, false);
    expect(motionOf(working).orbitAlpha).toBeCloseTo(1, 2);
    expect(motionOf(working).orbit).toBeGreaterThan(before);
    const sleepy = motionOf(settle("sleepy", 3));
    expect(sleepy.dim).toBeGreaterThan(0.25);
    expect(sleepy.sy).toBeLessThan(1);
  });

  it("holds every mood still under reduced motion", () => {
    const frame = initialFrame("idle");
    step(frame, "happy", 0, 1, true);
    step(frame, "happy", 0, 1, true);
    expect(frame.clock).toBe(0);
    expect(motionOf(frame).dy).toBe(0);
  });

  it("a made-up voice stays in the range real speech drives the orb", () => {
    const samples = Array.from({ length: 600 }, (_, i) => voiceEnvelope(i / 60));
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...samples)).toBeLessThan(0.5);
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(0.2);
  });
});
