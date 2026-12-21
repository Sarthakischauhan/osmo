import type { CaptureBridge, CaptureFrame, CaptureOptions } from "./captureBridge";

/**
 * The screen stream, in the hidden capture window (`/#capture`): Skydive's live video of the desktop, Osmo's way.
 *
 * Main asks for it while computer support is on. The page opens the primary display with getDisplayMedia (main hands
 * it that display, no picker), samples it `fps` times a second into a tiny grey probe, and compares each probe with
 * the last one sent: how much of the screen changed (`motion`). Only a sample that changed, or a keyframe of a still
 * screen every `keyframeMs`, is encoded (JPEG, at most `maxWidth` wide) and sent. So a still screen costs a keyframe
 * every couple of seconds, and a busy one a frame per sample.
 */

/** The probe: the screen shrunk to this many pixels a side (16:9 or close), compared in grey. */
export const PROBE_WIDTH = 96;
export const PROBE_HEIGHT = 54;
/** A probe pixel counts as changed past this much (0..255 grey); smaller is compression and cursor blink noise. */
export const PIXEL_THRESHOLD = 12;

/** How much of the screen changed between two grey probes (one byte a pixel): the share of pixels that moved. */
export function motionBetween(previous: Uint8Array | undefined, next: Uint8Array, threshold = PIXEL_THRESHOLD): number {
  if (previous === undefined || previous.length !== next.length || next.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i < next.length; i++) if (Math.abs((next[i] ?? 0) - (previous[i] ?? 0)) > threshold) changed++;
  return changed / next.length;
}

/** RGBA pixels (canvas ImageData) to one grey byte a pixel. */
export function grey(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) out[j] = ((rgba[i] ?? 0) * 77 + (rgba[i + 1] ?? 0) * 150 + (rgba[i + 2] ?? 0) * 29) >> 8;
  return out;
}

/** Whether a sample is sent: it changed, or the screen has been still for a keyframe's worth of time. */
export function shouldSend(motion: number, now: number, lastSentAt: number | undefined, keyframeMs: number, minMotion = 0.001): { send: boolean; keyframe: boolean } {
  if (lastSentAt === undefined) return { send: true, keyframe: true };
  if (motion >= minMotion) return { send: true, keyframe: false };
  if (now - lastSentAt >= keyframeMs) return { send: true, keyframe: true };
  return { send: false, keyframe: false };
}

/** The size a frame is encoded at: the screen's, scaled down to `maxWidth` at most. */
export function frameSize(width: number, height: number, maxWidth: number): { width: number; height: number } {
  if (width <= maxWidth) return { width, height };
  return { width: maxWidth, height: Math.max(1, Math.round((height * maxWidth) / width)) };
}

/** What the sampler needs from the page; a fake in tests. */
export interface CaptureRuntime {
  /** Opens the screen; resolves with its size once frames flow. */
  open(): Promise<{ width: number; height: number }>;
  close(): void;
  /** The current screen as a grey probe (PROBE_WIDTH × PROBE_HEIGHT bytes). */
  probe(): Uint8Array;
  /** The current screen as base64 JPEG at `width` × `height`. */
  encode(width: number, height: number, quality: number): Promise<string>;
  now(): number;
  every(callback: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

/** The stream for one run of computer support: start with `options`, stop when main says so. */
export function createSampler(bridge: Pick<CaptureBridge, "frame" | "failed">, runtime: CaptureRuntime) {
  let handle: unknown;
  let generation = 0;
  let encoding = false;
  let lastProbe: Uint8Array | undefined;
  let lastSentAt: number | undefined;
  let size = { width: 0, height: 0 };

  async function sample(options: CaptureOptions, mine: number) {
    // One encode at a time: a slow encode skips samples rather than queueing them up.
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

/** The page's own capture: getDisplayMedia into a video element, drawn into canvases. */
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

/** Runs the capture window: streams while main says so. */
export function runCaptureRenderer(bridge: CaptureBridge, runtime: CaptureRuntime): void {
  const sampler = createSampler(bridge, runtime);
  bridge.onStart((options) => void sampler.start(options));
  bridge.onStop(() => sampler.stop());
}
