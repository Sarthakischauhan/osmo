import type { OsmoState } from "./protocol";

/**
 * Canvas orb: a solid blob whose wobble and size follow the assistant's output level.
 * The idea (state presets plus a live 0..1 volume that adds speed and distortion) follows
 * assistant-ui's VoiceOrb (https://www.assistant-ui.com/elements/orb, MIT); this 2D-canvas version
 * is Osmo's own code, with no dependency and no copied source.
 */
export type OrbMode = "connecting" | "idle" | "listening" | "awaiting" | "thinking" | "speaking";

export function orbMode(connection: "disconnected" | "connecting" | "connected", state: OsmoState, awaitingChoice: boolean): OrbMode {
  if (connection === "connecting") return "connecting";
  if (connection === "disconnected") return "idle";
  if (state === "speaking") return "speaking";
  if (state === "thinking" || state === "working") return "thinking";
  return awaitingChoice ? "awaiting" : state === "idle" ? "idle" : "listening";
}

/**
 * The orb's mood: a session state (`OrbMode`), or how the work around it is going when nobody is talking. The floating
 * orb shows these, since it has no transcript: a satellite while a background task runs, a heartbeat while an approval
 * waits, a hop when a task finishes, a shake when one fails, and slow, dim breathing after a long quiet.
 */
export type OrbMood = OrbMode | "working" | "attention" | "happy" | "error" | "sleepy";

export const MOODS: readonly OrbMood[] = ["idle", "listening", "connecting", "awaiting", "thinking", "speaking", "working", "attention", "happy", "error", "sleepy"];

type Rgb = readonly [number, number, number];

interface Preset {
  colors: readonly [Rgb, Rgb, Rgb];
  wobble: number;
  speed: number;
  breathe: number;
  glow: number;
  /** How high the orb hops when the mood starts (happy). */
  lift: number;
  /** A ring that beats outward (attention). */
  pulse: number;
  /** A short sideways shake when the mood starts (error). */
  shake: number;
  /** Flattened this much (a sigh: error, sleepy). */
  squash: number;
  /** A small satellite circling the orb (working). */
  orbit: number;
  /** Darkened this much (sleepy). */
  dim: number;
}

const STILL = { lift: 0, pulse: 0, shake: 0, squash: 0, orbit: 0, dim: 0 };

/** Brand colors shift with the session state; speech adds the strongest glow. */
export const PRESETS: Record<OrbMood, Preset> = {
  idle: { colors: [[226, 230, 255], [140, 150, 240], [62, 58, 170]], wobble: 0.12, speed: 0.35, breathe: 0.01, glow: 0.25, ...STILL },
  listening: { colors: [[230, 236, 255], [129, 146, 248], [67, 56, 202]], wobble: 0.28, speed: 0.6, breathe: 0.03, glow: 0.4, ...STILL },
  connecting: { colors: [[214, 218, 228], [140, 148, 168], [70, 76, 96]], wobble: 0.1, speed: 1.6, breathe: 0.05, glow: 0.2, ...STILL },
  awaiting: { colors: [[255, 236, 190], [251, 191, 36], [180, 83, 9]], wobble: 0.22, speed: 0.5, breathe: 0.05, glow: 0.55, ...STILL },
  thinking: { colors: [[255, 255, 255], [221, 214, 254], [167, 139, 250]], wobble: 0.18, speed: 1.8, breathe: 0.02, glow: 0.5, ...STILL },
  speaking: { colors: [[224, 231, 255], [129, 140, 248], [76, 29, 149]], wobble: 0.45, speed: 1.1, breathe: 0, glow: 0.6, ...STILL },
  working: { colors: [[224, 247, 255], [103, 178, 250], [49, 46, 165]], wobble: 0.16, speed: 0.7, breathe: 0.02, glow: 0.42, ...STILL, orbit: 1 },
  attention: { colors: [[255, 238, 196], [251, 191, 36], [180, 83, 9]], wobble: 0.2, speed: 0.55, breathe: 0.04, glow: 0.6, ...STILL, pulse: 1 },
  happy: { colors: [[224, 255, 238], [74, 222, 128], [21, 128, 61]], wobble: 0.26, speed: 0.95, breathe: 0.03, glow: 0.62, ...STILL, lift: 1 },
  error: { colors: [[255, 228, 230], [251, 113, 133], [159, 18, 57]], wobble: 0.2, speed: 0.7, breathe: 0.01, glow: 0.48, ...STILL, shake: 1, squash: 0.06 },
  sleepy: { colors: [[208, 212, 236], [118, 124, 196], [44, 44, 112]], wobble: 0.06, speed: 0.14, breathe: 0.07, glow: 0.12, ...STILL, squash: 0.05, dim: 0.3 },
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const css = (c: Rgb, alpha = 1) => `rgba(${c[0].toFixed(0)}, ${c[1].toFixed(0)}, ${c[2].toFixed(0)}, ${alpha})`;

/** Mutable per-canvas animation state, kept in a ref so frames never touch React state. */
export interface OrbFrameState {
  preset: Preset;
  level: number;
  /** Animation time: runs faster with the mood's speed and the voice. */
  time: number;
  /** Wall time in seconds, for beats that keep their own tempo (the pulse ring, the satellite). */
  clock: number;
  /** The mood the frame is easing toward, and seconds since it became that mood (hops and shakes play once). */
  mood: OrbMood;
  since: number;
}

export function initialFrame(mode: OrbMood): OrbFrameState {
  return { preset: PRESETS[mode], level: 0, time: 0, clock: 0, mood: mode, since: 0 };
}

/** Ease the shown preset and level toward their targets; returns the smoothed level. */
export function step(frame: OrbFrameState, mode: OrbMood, rawLevel: number, dt: number, still: boolean): void {
  const target = PRESETS[mode];
  // A hop or a shake plays once, at the start: its color arrives with it rather than after it, by way of muddy blends.
  const k = Math.min(1, dt * (target.lift > 0 || target.shake > 0 ? 10 : 4));
  const p = frame.preset;
  frame.preset = {
    colors: [mixRgb(p.colors[0], target.colors[0], k), mixRgb(p.colors[1], target.colors[1], k), mixRgb(p.colors[2], target.colors[2], k)],
    wobble: mix(p.wobble, target.wobble, k),
    speed: mix(p.speed, target.speed, k),
    breathe: mix(p.breathe, target.breathe, k),
    glow: mix(p.glow, target.glow, k),
    lift: mix(p.lift, target.lift, k),
    pulse: mix(p.pulse, target.pulse, k),
    shake: mix(p.shake, target.shake, k),
    squash: mix(p.squash, target.squash, k),
    orbit: mix(p.orbit, target.orbit, k),
    dim: mix(p.dim, target.dim, k),
  };
  if (frame.mood !== mode) {
    frame.mood = mode;
    frame.since = 0;
  }
  // Speech drives the blob in every state: the user's voice while listening, the assistant's
  // while speaking. Fast attack, slower release, like a VU meter.
  const level = rawLevel;
  frame.level = mix(frame.level, level, level > frame.level ? Math.min(1, dt * 22) : Math.min(1, dt * 6));
  if (!still) {
    frame.time += dt * (frame.preset.speed + frame.level * 2.5);
    frame.clock += dt;
    frame.since += dt;
  }
}

/**
 * A speaking level for an orb that hears no audio (the desktop orb window: the call's audio plays in another process),
 * so it still talks while Osmo speaks: syllables about 4 a second, in phrases. 0..~0.45.
 */
export function voiceEnvelope(seconds: number): number {
  const syllables = Math.abs(Math.sin(seconds * Math.PI * 4.1));
  const phrase = 0.55 + 0.45 * Math.sin(seconds * 1.7 + Math.sin(seconds * 0.6) * 2);
  return 0.08 + 0.36 * syllables * Math.max(0, phrase);
}

/** Where the body sits and what is drawn around it this frame, in fractions of the canvas size. */
export interface OrbMotion {
  /** Body offset; +y is up. */
  dx: number;
  dy: number;
  /** Body scale on each axis. */
  sx: number;
  sy: number;
  /** The pulse ring: its radius as a multiple of the body radius, and its opacity (0 hides it). */
  ring: number;
  ringAlpha: number;
  /** The satellite: its angle in radians and its opacity (0 hides it). */
  orbit: number;
  orbitAlpha: number;
  /** How much darker the colors are drawn. */
  dim: number;
}

/** How far the satellite circles from the body's centre, in body radii. */
export const ORBIT_RADIUS = 1.2;

/** Two hops that settle, over the first 1.1 s of a mood. */
function hop(since: number): number {
  if (since >= 1.1) return 0;
  return Math.abs(Math.sin((since / 1.1) * Math.PI * 2)) * (1 - since / 1.1) ** 0.6;
}

export function motionOf(frame: OrbFrameState): OrbMotion {
  const { preset, since, clock } = frame;
  // Hops and shakes play once, at full strength from the mood's first frame: easing them in would spend them.
  const target = PRESETS[frame.mood];
  const lift = target.lift * hop(since);
  const shake = target.shake * Math.sin(since * 38) * Math.exp(-since * 4.5);
  const beat = (clock * 0.8) % 1;
  // A hop stretches the body upward a little; landing squashes it.
  const stretch = lift * 0.08;
  return {
    dx: shake * 0.03,
    dy: lift * 0.07,
    sx: 1 + preset.squash - stretch * 0.6,
    sy: 1 - preset.squash + stretch,
    ring: 1.04 + beat * 0.36,
    ringAlpha: preset.pulse * (1 - beat) ** 2 * 0.75,
    orbit: clock * 2.2,
    orbitAlpha: preset.orbit,
    dim: preset.dim,
  };
}

/** Radius of the blob edge at angle `a`. */
function edge(radius: number, a: number, t: number, amount: number, seed: number): number {
  const n =
    Math.sin(2 * a + t * 1.3 + seed) * 0.5 +
    Math.sin(3 * a - t * 1.7 + seed * 2.1) * 0.3 +
    Math.sin(5 * a + t * 2.3 + seed * 3.7) * 0.2;
  return radius * (1 + n * amount);
}

function blob(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, t: number, amount: number, seed: number): void {
  const steps = 96;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const r = edge(radius, a, t, amount, seed);
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/** Draw one frame. `size` is the canvas size in device pixels; the body fills about 45% of it. */
export function drawOrb(ctx: CanvasRenderingContext2D, size: number, frame: OrbFrameState, mode: OrbMood): void {
  const { preset, level, time: t } = frame;
  const motion = motionOf(frame);
  const shade = (c: Rgb): Rgb => [c[0] * (1 - motion.dim), c[1] * (1 - motion.dim), c[2] * (1 - motion.dim)];
  const [light, mid, deep] = [shade(preset.colors[0]), shade(preset.colors[1]), shade(preset.colors[2])];
  const c = size / 2;
  const radius = size * 0.24 * (1 + Math.sin(t * 2) * preset.breathe + level * 0.16);
  const amount = (preset.wobble + level * 0.9) * 0.09;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(c + motion.dx * size, c - motion.dy * size);
  ctx.scale(motion.sx, motion.sy);
  ctx.translate(-c, -c);
  const glow = ctx.createRadialGradient(c, c, radius * 0.6, c, c, Math.min(c * 0.98, radius * (1.9 + level * 0.6)));
  glow.addColorStop(0, css(mid, preset.glow * (0.55 + level * 0.45)));
  glow.addColorStop(1, css(mid, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);
  if (motion.ringAlpha > 0.01) {
    ctx.beginPath();
    ctx.arc(c, c, radius * motion.ring, 0, Math.PI * 2);
    ctx.lineWidth = size * 0.012;
    ctx.strokeStyle = css(mid, motion.ringAlpha);
    ctx.stroke();
  }
  for (const [seed, scale, alpha] of [[4.2, 1.08, 0.35], [8.9, 1.03, 0.5]] as const) {
    blob(ctx, c, c, radius * scale, t * 0.8, amount * 1.4, seed);
    ctx.fillStyle = css(deep, alpha);
    ctx.fill();
  }
  blob(ctx, c, c, radius, t, amount, 0);
  const swirl = mode === "thinking" ? t * 1.4 : t * 0.25;
  const hx = c + Math.cos(swirl - 2.3) * radius * 0.32;
  const hy = c + Math.sin(swirl - 2.3) * radius * 0.32;
  const body = ctx.createRadialGradient(hx, hy, radius * 0.05, c, c, radius * 1.15);
  body.addColorStop(0, css(shade([255, 255, 255])));
  body.addColorStop(0.2, css(light));
  body.addColorStop(0.6, css(mid));
  body.addColorStop(1, css(deep));
  ctx.fillStyle = body;
  ctx.fill();
  if (motion.orbitAlpha > 0.01) {
    const x = c + Math.cos(motion.orbit) * radius * ORBIT_RADIUS;
    const y = c - Math.sin(motion.orbit) * radius * ORBIT_RADIUS;
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.13, 0, Math.PI * 2);
    ctx.fillStyle = css(light, motion.orbitAlpha);
    ctx.fill();
  }
  ctx.restore();
}
