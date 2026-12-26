import type { CaptureBridge, CaptureFrame, CaptureOptions } from "./captureBridge";

export const PROBE_WIDTH = 96;
export const PROBE_HEIGHT = 54;
const PIXEL_THRESHOLD = 12;

export function motionBetween(previous: Uint8Array | undefined, next: Uint8Array, threshold = PIXEL_THRESHOLD): number {
  if (previous === undefined || previous.length !== next.length || next.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i < next.length; i++) if (Math.abs((next[i] ?? 0) - (previous[i] ?? 0)) > threshold) changed++;
  return changed / next.length;
}

export function grey(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) out[j] = ((rgba[i] ?? 0) * 77 + (rgba[i + 1] ?? 0) * 150 + (rgba[i + 2] ?? 0) * 29) >> 8;
  return out;
}

export function shouldSend(motion: number, now: number, lastSentAt: number | undefined, keyframeMs: number, minMotion = 0.001): { send: boolean; keyframe: boolean } {
  if (lastSentAt === undefined) return { send: true, keyframe: true };
  if (motion >= minMotion) return { send: true, keyframe: false };
  if (now - lastSentAt >= keyframeMs) return { send: true, keyframe: true };
  return { send: false, keyframe: false };
}

export function frameSize(width: number, height: number, maxWidth: number): { width: number; height: number } {
  if (width <= maxWidth) return { width, height };
  return { width: maxWidth, height: Math.max(1, Math.round((height * maxWidth) / width)) };
}

export interface CaptureRuntime {
  open(): Promise<{ width: number; height: number }>;
  close(): void;
  probe(): Uint8Array;
  encode(width: number, height: number, quality: number): Promise<string>;
  now(): number;
  every(callback: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

export function createSampler(bridge: Pick<CaptureBridge, "frame" | "failed">, runtime: CaptureRuntime) {
  let handle: unknown;
  let generation = 0;
  let encoding = false;
  let lastProbe: Uint8Array | undefined;
  let lastSentAt: number | undefined;
  let size = { width: 0, height: 0 };

  async function sample(options: CaptureOptions, mine: number) {
    if (encoding || mine !== generation) return;
    const probe = runtime.probe();
    const motion = motionBetween(lastProbe, probe);
    const now = runtime.now();
    const decision = shouldSend(motion, now, lastSentAt, options.keyframeMs);
    if (!decision.send) return;
    encoding = true;
    try {
      const out = frameSize(size.width, size.height, options.maxWidth);
      const image = await runtime.encode(out.width, out.height, options.quality);
      if (mine !== generation || !image) return;
      lastProbe = probe;
      lastSentAt = now;
      const frame: CaptureFrame = { image, width: out.width, height: out.height, motion: Math.min(1, motion), keyframe: decision.keyframe };
      await bridge.frame(frame);
    } catch (error) {
      if (mine === generation) void bridge.failed(String(error instanceof Error ? error.message : error));
    } finally {
      encoding = false;
    }
  }

  return {
    async start(options: CaptureOptions) {
      this.stop();
      const mine = ++generation;
      try {
        size = await runtime.open();
      } catch (error) {
        if (mine === generation) void bridge.failed(String(error instanceof Error ? error.message : error));
        return;
      }
      if (mine !== generation) { runtime.close(); return; }
      handle = runtime.every(() => void sample(options, mine), Math.max(33, Math.round(1000 / options.fps)));
    },
    stop() {
      generation++;
      if (handle !== undefined) runtime.cancel(handle);
      handle = undefined;
      lastProbe = undefined;
      lastSentAt = undefined;
      runtime.close();
    },
  };
}

export function browserCaptureRuntime(): CaptureRuntime {
  let stream: MediaStream | undefined;
  const video = document.createElement("video");
  video.muted = true;
  const probeCanvas = document.createElement("canvas");
  probeCanvas.width = PROBE_WIDTH;
  probeCanvas.height = PROBE_HEIGHT;
  const probeContext = probeCanvas.getContext("2d", { willReadFrequently: true });
  const frameCanvas = document.createElement("canvas");
  const frameContext = frameCanvas.getContext("2d");
  return {
    async open() {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
      video.srcObject = stream;
      await video.play();
      return { width: video.videoWidth, height: video.videoHeight };
    },
    close() {
      for (const track of stream?.getTracks() ?? []) track.stop();
      stream = undefined;
      video.srcObject = null;
    },
    probe() {
      if (!probeContext) return new Uint8Array(PROBE_WIDTH * PROBE_HEIGHT);
      probeContext.drawImage(video, 0, 0, PROBE_WIDTH, PROBE_HEIGHT);
      return grey(probeContext.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT).data);
    },
    async encode(width, height, quality) {
      if (!frameContext) return "";
      if (frameCanvas.width !== width) frameCanvas.width = width;
      if (frameCanvas.height !== height) frameCanvas.height = height;
      frameContext.drawImage(video, 0, 0, width, height);
      const url = frameCanvas.toDataURL("image/jpeg", quality);
      return url.slice(url.indexOf(",") + 1);
    },
    now: () => performance.now(),
    every: (callback, ms) => window.setInterval(callback, ms),
    cancel: (handle) => window.clearInterval(handle as number),
  };
}

export function runCaptureRenderer(bridge: CaptureBridge, runtime: CaptureRuntime): void {
  const sampler = createSampler(bridge, runtime);
  bridge.onStart((options) => void sampler.start(options));
  bridge.onStop(() => sampler.stop());
}
