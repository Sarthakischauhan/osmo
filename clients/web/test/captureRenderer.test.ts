import { describe, expect, it } from "vitest";
import { createSampler, frameSize, grey, motionBetween, PROBE_HEIGHT, PROBE_WIDTH, shouldSend, type CaptureRuntime } from "../src/desktop/captureRenderer";
import type { CaptureFrame, CaptureOptions } from "../src/desktop/captureBridge";

const OPTIONS: CaptureOptions = { fps: 10, keyframeMs: 2000, maxWidth: 1280, quality: 0.6 };
const probeOf = (value: number) => new Uint8Array(PROBE_WIDTH * PROBE_HEIGHT).fill(value);

function fakeRuntime() {
  let time = 0;
  let tick: (() => void) | undefined;
  let screen: Uint8Array = probeOf(10);
  const runtime: CaptureRuntime & { closes: number; encodes: Array<[number, number]> } = {
    closes: 0,
    encodes: [],
    open: async () => ({ width: 2880, height: 1800 }),
    close() { this.closes++; },
    probe: () => screen,
    encode: async (width, height) => { runtime.encodes.push([width, height]); return "anBlZw=="; },
    now: () => time,
    every: (callback) => { tick = callback; return "h"; },
    cancel: () => { tick = undefined; },
  };
  return {
    runtime,
    set screen(value: Uint8Array) { screen = value; },
    at(ms: number) { time = ms; },
    async tick() { tick?.(); await new Promise((resolve) => setTimeout(resolve, 0)); },
    get ticking() { return tick !== undefined; },
  };
}

describe("the screen stream's sampler", () => {
  it("measures motion as the share of probe pixels that changed past the noise", () => {
    expect(motionBetween(undefined, probeOf(0))).toBe(1);
    expect(motionBetween(probeOf(0), probeOf(5))).toBe(0);
    expect(motionBetween(probeOf(0), probeOf(200))).toBe(1);
    const half = probeOf(0);
    half.fill(255, 0, half.length / 2);
    expect(motionBetween(probeOf(0), half)).toBeCloseTo(0.5);
  });

  it("turns RGBA into one grey byte a pixel", () => {
    expect(Array.from(grey(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255])))).toEqual([255, 0]);
  });

  it("sends the first sample, every change, and a keyframe of a still screen", () => {
    expect(shouldSend(0, 0, undefined, 2000)).toEqual({ send: true, keyframe: true });
    expect(shouldSend(0.2, 100, 0, 2000)).toEqual({ send: true, keyframe: false });
    expect(shouldSend(0, 100, 0, 2000)).toEqual({ send: false, keyframe: false });
    expect(shouldSend(0, 2000, 0, 2000)).toEqual({ send: true, keyframe: true });
  });

  it("scales frames down to the widest allowed, keeping the shape", () => {
    expect(frameSize(2880, 1800, 1280)).toEqual({ width: 1280, height: 800 });
    expect(frameSize(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });

  it("streams only what changed, plus keyframes, until main says stop", async () => {
    const frames: CaptureFrame[] = [];
    const failures: string[] = [];
    const fake = fakeRuntime();
    const sampler = createSampler({ frame: async (frame) => { frames.push(frame); }, failed: async (reason) => { failures.push(reason); } }, fake.runtime);
    await sampler.start(OPTIONS);
    expect(fake.ticking).toBe(true);
    await fake.tick();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ width: 1280, height: 800, keyframe: true, motion: 1 });
    fake.at(100);
    await fake.tick();
    expect(frames).toHaveLength(1);
    fake.screen = probeOf(200);
    fake.at(200);
    await fake.tick();
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({ keyframe: false, motion: 1 });
    fake.at(2300);
    await fake.tick();
    expect(frames[2]).toMatchObject({ keyframe: true, motion: 0 });
    sampler.stop();
    expect(fake.ticking).toBe(false);
    expect(fake.runtime.closes).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  it("says why when the screen cannot be opened", async () => {
    const failures: string[] = [];
    const fake = fakeRuntime();
    fake.runtime.open = async () => { throw new Error("Permission denied"); };
    const sampler = createSampler({ frame: async () => undefined, failed: async (reason) => { failures.push(reason); } }, fake.runtime);
    await sampler.start(OPTIONS);
    expect(failures).toEqual(["Permission denied"]);
    expect(fake.ticking).toBe(false);
  });
});
