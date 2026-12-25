// Timing for everything the overlay draws. Pure math, no three.js: every animation is a function of the time since
// its action started, so a frame at time t always looks the same however often (or rarely) frames were drawn.

import { ARROW_HEADING } from "./cursorShape";
import type { Point } from "./types";

/** The desktop app shows a click, waits this long, then really clicks. The cursor's press must land by then. */
export const CLICK_LEAD_MS = 420;
/** The desktop app's wait between showing a type, key or scroll action and sending the real input. */
export const INPUT_LEAD_MS = 120;

/** Travel ends a little before the real click so the press animation lands on it. */
export const PRESS_LEAD_MS = 40;
export const TRAVEL_MAX_MS = CLICK_LEAD_MS - PRESS_LEAD_MS;
export const TRAVEL_MIN_MS = 140;
export const REDUCED_TRAVEL_MS = 140;

/** Nothing new for this long and the cursor fades away. */
export const IDLE_HIDE_MS = 2500;
export const IDLE_FADE_MS = 400;
/** `clear()` fades everything out over this long. */
export const CLEAR_FADE_MS = 300;
/** A pill or card that a newer one replaces fades out over this long. */
export const REPLACE_FADE_MS = 160;
export const CURSOR_FADE_IN_MS = 160;

export const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/** Overshoots a little past 1 before settling: for things that pop in. */
export function easeOutBack(t: number, overshoot = 1.4): number {
  const x = clamp01(t);
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
}

/** Rises over `fadeIn`, holds until `holdUntil`, then falls over `fadeOut` (all ms since the start). */
export function envelope(elapsed: number, fadeIn: number, holdUntil: number, fadeOut: number): number {
  if (elapsed < 0) return 0;
  const rise = fadeIn <= 0 ? 1 : clamp01(elapsed / fadeIn);
  const fall = fadeOut <= 0 ? (elapsed >= holdUntil ? 0 : 1) : 1 - clamp01((elapsed - holdUntil) / fadeOut);
  return Math.min(rise, fall);
}

/** 1 until `cutAt`, then down to 0 over `ms`. Used for replaced and cleared effects. */
export function cutFactor(time: number, cutAt: number | null, ms: number): number {
  if (cutAt === null || time < cutAt) return 1;
  return ms <= 0 ? 0 : 1 - clamp01((time - cutAt) / ms);
}

// ---------------------------------------------------------------------------------------------- cursor travel

/** How long the cursor takes to travel `distance` CSS px. Grows like a hand does (roughly with the square root of the
 * distance) and is capped so it always arrives before the real click. */
export function travelDuration(distance: number, reducedMotion = false): number {
  if (!(distance > 0.5)) return 0;
  if (reducedMotion) return REDUCED_TRAVEL_MS;
  return clamp(110 + 9 * Math.sqrt(distance), TRAVEL_MIN_MS, TRAVEL_MAX_MS);
}

/** The control point of the quadratic curve from `from` to `to`: the midpoint pushed sideways by a bend that grows
 * with distance. It always bows the same way (upwards on screen) so consecutive moves read as one hand. */
export function travelControl(from: Point, to: Point, reducedMotion = false): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  if (reducedMotion || dist < 1) return mid;
  const bend = Math.min(dist * 0.12, 56);
  // Of the two perpendiculars, take the one pointing up the screen (y down); for a vertical move, the right one.
  let nx = -dy / dist;
  let ny = dx / dist;
  if (ny > 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  return { x: mid.x + nx * bend, y: mid.y + ny * bend };
}

export function quadraticPoint(from: Point, control: Point, to: Point, u: number): Point {
  const a = (1 - u) * (1 - u);
  const b = 2 * (1 - u) * u;
  const c = u * u;
  return { x: a * from.x + b * control.x + c * to.x, y: a * from.y + b * control.y + c * to.y };
}

export interface Motion {
  from: Point;
  control: Point;
  to: Point;
  start: number;
  duration: number;
  /** A point's flight (no click waits on it): the cursor turns to face where it goes and swoops up in scale. */
  flight?: boolean;
}

export function planMotion(from: Point, to: Point, start: number, reducedMotion = false): Motion {
  const duration = travelDuration(Math.hypot(to.x - from.x, to.y - from.y), reducedMotion);
  return { from, to, start, duration, control: travelControl(from, to, reducedMotion) };
}

/** Progress along a motion at `time`, 0..1, eased. */
export function motionProgress(m: Motion, time: number): number {
  if (m.duration <= 0) return time >= m.start ? 1 : 0;
  return easeInOutCubic((time - m.start) / m.duration);
}

export function motionPoint(m: Motion, time: number): Point {
  const u = motionProgress(m, time);
  if (u >= 1) return { x: m.to.x, y: m.to.y };
  if (u <= 0) return { x: m.from.x, y: m.from.y };
  return quadraticPoint(m.from, m.control, m.to, u);
}

/** Velocity in px/ms at `time` (central difference, so it is a pure function of time). */
export function motionVelocity(m: Motion, time: number): Point {
  const h = 2;
  const a = motionPoint(m, time - h);
  const b = motionPoint(m, time + h);
  return { x: (b.x - a.x) / (2 * h), y: (b.y - a.y) / (2 * h) };
}

export const arrivalTime = (m: Motion): number => m.start + m.duration;

// ---------------------------------------------------------------------------------------------- click

export const PRESS_DOWN_MS = 70;
export const PRESS_HOLD_MS = 50;
export const PRESS_UP_MS = 190;
export const PRESS_TOTAL_MS = PRESS_DOWN_MS + PRESS_HOLD_MS + PRESS_UP_MS;

/** How far the cursor is pressed in, 0..1, `elapsed` ms after the press began. */
export function pressDepth(elapsed: number): number {
  if (elapsed < 0 || elapsed >= PRESS_TOTAL_MS) return 0;
  if (elapsed < PRESS_DOWN_MS) return easeOutCubic(elapsed / PRESS_DOWN_MS);
  if (elapsed < PRESS_DOWN_MS + PRESS_HOLD_MS) return 1;
  return 1 - easeInOutCubic((elapsed - PRESS_DOWN_MS - PRESS_HOLD_MS) / PRESS_UP_MS);
}

export interface RingFrame {
  radius: number;
  width: number;
  alpha: number;
}

export interface RippleFrame {
  rings: RingFrame[];
  flash: { radius: number; alpha: number };
  done: boolean;
}

export const RIPPLE_MS = 680;
export const REDUCED_RIPPLE_MS = 360;
const RING_STAGGER_MS = 95;
const RING_LIFE_MS = RIPPLE_MS - 2 * RING_STAGGER_MS;

/** The click ripple `elapsed` ms after the press: three staggered rings growing and thinning, and a quick soft flash.
 * With reduced motion: one ring that barely grows. */
export function rippleFrame(elapsed: number, reducedMotion = false): RippleFrame {
  const total = reducedMotion ? REDUCED_RIPPLE_MS : RIPPLE_MS;
  if (elapsed < 0) return { rings: [], flash: { radius: 0, alpha: 0 }, done: false };
  if (elapsed >= total) return { rings: [], flash: { radius: 0, alpha: 0 }, done: true };
  if (reducedMotion) {
    const k = elapsed / total;
    return {
      rings: [{ radius: 14 + 6 * easeOutCubic(k), width: 2, alpha: 0.85 * (1 - k) }],
      flash: { radius: 12, alpha: 0.25 * (1 - k) },
      done: false,
    };
  }
  const rings: RingFrame[] = [];
  for (let i = 0; i < 3; i++) {
    const k = (elapsed - i * RING_STAGGER_MS) / RING_LIFE_MS;
    if (k <= 0 || k >= 1) continue;
    const grow = easeOutCubic(k);
    rings.push({
      radius: 6 + (40 + i * 7) * grow,
      width: 3.2 - 1.8 * k,
      alpha: (1 - i * 0.22) * Math.pow(1 - k, 1.6) * clamp01(k * 10),
    });
  }
  const fk = elapsed / 240;
  const flash = fk < 1 ? { radius: 10 + 22 * easeOutCubic(fk), alpha: 0.45 * (1 - fk) * clamp01(fk * 8) } : { radius: 0, alpha: 0 };
  return { rings, flash, done: false };
}

// ---------------------------------------------------------------------------------------------- label pill

export const PILL_FADE_IN_MS = 180;
/** A click's pill stays this long after the press. */
export const PILL_HOLD_AFTER_MS = 1300;
export const PILL_FADE_OUT_MS = 260;

/** Float-in of a pill or card: opacity, a lift in px and a tilt in radians, `elapsed` ms after it appeared. */
export function floatIn(elapsed: number, reducedMotion = false): { alpha: number; lift: number; tilt: number } {
  const ms = reducedMotion ? 120 : 280;
  const k = clamp01(elapsed / ms);
  if (reducedMotion) return { alpha: k, lift: 0, tilt: 0 };
  const e = easeOutBack(k, 1.2);
  return { alpha: clamp01(elapsed / PILL_FADE_IN_MS), lift: (1 - e) * 8, tilt: (1 - easeOutCubic(k)) * 0.55 };
}

// ---------------------------------------------------------------------------------------------- typing

export const TYPE_MS_PER_CHAR = 30;
export const TYPE_MAX_REVEAL_MS = 1200;
export const TYPE_HOLD_MS = 1500;
export const TYPE_FADE_MS = 320;
export const CARET_BLINK_MS = 530;

export interface TypingTiming {
  msPerChar: number;
  revealMs: number;
  /** ms after the reveal starts at which the card has fully faded. */
  endMs: number;
}

/** ~30 ms a character, but never longer than 1.2 s in all. */
export function typingTiming(length: number, reducedMotion = false): TypingTiming {
  const n = Math.max(0, length);
  const cap = reducedMotion ? TYPE_MAX_REVEAL_MS / 2 : TYPE_MAX_REVEAL_MS;
  const msPerChar = n === 0 ? TYPE_MS_PER_CHAR : Math.min(TYPE_MS_PER_CHAR, cap / n);
  const revealMs = n * msPerChar;
  const hold = reducedMotion ? TYPE_HOLD_MS * 0.7 : TYPE_HOLD_MS;
  return { msPerChar, revealMs, endMs: revealMs + hold + TYPE_FADE_MS };
}

/** How many characters are showing `elapsed` ms into the reveal. */
export function revealedCount(length: number, elapsed: number, timing: TypingTiming): number {
  if (elapsed <= 0) return 0;
  return Math.min(length, Math.floor(elapsed / timing.msPerChar) + 1);
}

/** The caret is solid while text is arriving and blinks once it stops. */
export function caretVisible(elapsed: number, timing: TypingTiming): boolean {
  if (elapsed < timing.revealMs) return true;
  return Math.floor((elapsed - timing.revealMs) / CARET_BLINK_MS) % 2 === 1 ? false : true;
}

// ---------------------------------------------------------------------------------------------- keys

export const KEY_STAGGER_MS = 85;
export const KEY_DOWN_MS = 70;
export const KEY_HOLD_MS = 200;
export const KEY_RELEASE_MS = 140;
export const KEY_LINGER_MS = 750;
export const KEY_FADE_MS = 300;

export interface KeyTiming {
  /** ms after the keys start at which key i goes down. */
  downAt: number[];
  releaseAt: number;
  endMs: number;
}

/** Keys go down one after another (a chord is typed in order) and come up together. */
export function keyTiming(count: number, reducedMotion = false): KeyTiming {
  const stagger = reducedMotion ? 40 : KEY_STAGGER_MS;
  const downAt = Array.from({ length: Math.max(0, count) }, (_, i) => i * stagger);
  const releaseAt = (downAt[downAt.length - 1] ?? 0) + KEY_DOWN_MS + KEY_HOLD_MS;
  const linger = reducedMotion ? KEY_LINGER_MS * 0.6 : KEY_LINGER_MS;
  return { downAt, releaseAt, endMs: releaseAt + KEY_RELEASE_MS + linger + KEY_FADE_MS };
}

/** How far key `index` is pressed, 0..1. */
export function keyPress(elapsed: number, index: number, timing: KeyTiming): number {
  const down = timing.downAt[index];
  if (down === undefined || elapsed < down) return 0;
  if (elapsed < timing.releaseAt) return easeOutCubic((elapsed - down) / KEY_DOWN_MS);
  return 1 - easeOutCubic((elapsed - timing.releaseAt) / KEY_RELEASE_MS);
}

// ---------------------------------------------------------------------------------------------- scroll

export interface ScrollFrame {
  alpha: number;
  /** +1 when the page scrolls down (chevrons point and travel down the screen), -1 for up. */
  direction: 1 | -1;
  chevrons: { offset: number; alpha: number }[];
  done: boolean;
}

export function scrollDuration(amount: number, reducedMotion = false): number {
  return reducedMotion ? 600 : 900 + Math.min(10, Math.abs(amount)) * 60;
}

export function chevronCount(amount: number): number {
  const a = Math.abs(amount);
  return a <= 3 ? 2 : a <= 7 ? 3 : 4;
}

/** A short stack of chevrons travelling in the scroll direction in a wave; more and faster for bigger scrolls. */
export function scrollFrame(elapsed: number, amount: number, reducedMotion = false): ScrollFrame {
  const direction: 1 | -1 = amount < 0 ? 1 : -1;
  const total = scrollDuration(amount, reducedMotion);
  if (elapsed < 0) return { alpha: 0, direction, chevrons: [], done: false };
  if (elapsed >= total) return { alpha: 0, direction, chevrons: [], done: true };
  const count = chevronCount(amount);
  const alpha = envelope(elapsed, 140, total - 260, 260);
  const period = reducedMotion ? 1e9 : 720 - Math.min(10, Math.abs(amount)) * 32;
  const spacing = 9;
  const chevrons = Array.from({ length: count }, (_, i) => {
    // Each chevron's phase lags the one ahead of it, so the stack reads as motion in `direction`.
    const phase = reducedMotion ? 0 : ((elapsed / period + i / count) % 1 + 1) % 1;
    const base = (i - (count - 1) / 2) * spacing;
    const wave = reducedMotion ? 1 : Math.sin(Math.PI * phase);
    return { offset: (base + (reducedMotion ? 0 : (phase - 0.5) * spacing)) * direction, alpha: 0.12 + 0.88 * wave };
  });
  return { alpha, direction, chevrons, done: false };
}

// ---------------------------------------------------------------------------------------------- look

export const LOOK_MS = 520;
export const REDUCED_LOOK_MS = 360;

/** The screenshot frame: a quick glow on the screen edges with a highlight sweeping round them once. */
export function lookFrame(elapsed: number, reducedMotion = false): { alpha: number; sweep: number; done: boolean } {
  const total = reducedMotion ? REDUCED_LOOK_MS : LOOK_MS;
  if (elapsed < 0) return { alpha: 0, sweep: 0, done: false };
  if (elapsed >= total) return { alpha: 0, sweep: 1, done: true };
  const alpha = envelope(elapsed, 110, total * 0.35, total * 0.65);
  return { alpha, sweep: reducedMotion ? -1 : easeInOutCubic(elapsed / total), done: false };
}

// ---------------------------------------------------------------------------------------------- annotations

/** How long an annotation stays once it is fully drawn, when the agent gives no `holdMs`. */
export const ANNOTATION_HOLD_MS = {
  point: 2600,
  highlight: 4000,
  arrow: 4000,
  sketch: 5000,
  svg: 8000,
  diagram: 9000,
  chart: 9000,
} as const;
/** An annotation fades out over this long after its hold. */
export const ANNOTATION_FADE_MS = 420;

// ---------------------------------------------------------------------------------------------- point (flight)

/** A point flies the cursor somewhere without clicking, so nothing caps it by the click lead: it takes a longer,
 * smoother arc than a click's travel, Clicky-style. */
export const FLIGHT_MIN_MS = 450;
export const FLIGHT_MAX_MS = 900;
export const REDUCED_FLIGHT_MS = 200;
/** How much bigger the cursor gets at the middle of a long flight (the swoop). */
export const SWOOP_SCALE = 1.26;
/** A flight shorter than this swoops less, in proportion. */
const SWOOP_FULL_DISTANCE = 420;
/** The flight's arc never peaks closer than this to the top of the screen. */
const FLIGHT_TOP_MARGIN = 10;
/** The direction the resting pointer points, from its body to its tip, radians on the screen (y down): up and a
 * little left, like a system arrow. The cursor turns away from it in flight and back to it on arrival. */
export const POINTER_HEADING = ARROW_HEADING;

/** How long a point's flight over `distance` CSS px takes: grows with the square root of the distance, 450 to 900 ms. */
export function flightDuration(distance: number, reducedMotion = false): number {
  if (!(distance > 0.5)) return 0;
  if (reducedMotion) return REDUCED_FLIGHT_MS;
  return clamp(300 + 13 * Math.sqrt(distance), FLIGHT_MIN_MS, FLIGHT_MAX_MS);
}

/** The control point of a flight's arc: like a click's travel it bows upward (the up-facing perpendicular), but much
 * more, and the midpoint is also lifted straight up, so even a vertical flight loops a little. The arc's peak is kept on
 * screen. With reduced motion: the midpoint, a straight line. */
export function flightControl(from: Point, to: Point, reducedMotion = false, viewport?: { width: number; height: number }): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  if (reducedMotion || dist < 1) return mid;
  const bend = Math.min(dist * 0.24, 160);
  const lift = Math.min(dist * 0.14, 90);
  let nx = -dy / dist;
  let ny = dx / dist;
  if (ny > 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  const c = { x: mid.x + nx * bend, y: mid.y + ny * bend - lift };
  // The quadratic's middle is (from + 2c + to) / 4: keep it below the top margin, and inside the sides when known.
  c.y = Math.max(c.y, 2 * FLIGHT_TOP_MARGIN - mid.y);
  if (viewport) c.x = clamp(c.x, 2 * FLIGHT_TOP_MARGIN - mid.x, 2 * (viewport.width - FLIGHT_TOP_MARGIN) - mid.x);
  return c;
}

export function planFlight(from: Point, to: Point, start: number, reducedMotion = false, viewport?: { width: number; height: number }): Motion {
  const duration = flightDuration(Math.hypot(to.x - from.x, to.y - from.y), reducedMotion);
  return { from, to, start, duration, control: flightControl(from, to, reducedMotion, viewport), flight: true };
}

/** The direction of travel at curve parameter `u`, radians on the screen (atan2 with y down). */
export function headingAt(m: Pick<Motion, "from" | "control" | "to">, u: number): number {
  const k = clamp01(u);
  let tx = 2 * (1 - k) * (m.control.x - m.from.x) + 2 * k * (m.to.x - m.control.x);
  let ty = 2 * (1 - k) * (m.control.y - m.from.y) + 2 * k * (m.to.y - m.control.y);
  // A straight curve's tangent vanishes at an end only when the control sits on it; fall back to the chord.
  if (Math.hypot(tx, ty) < 1e-9) {
    tx = m.to.x - m.from.x;
    ty = m.to.y - m.from.y;
  }
  return Math.atan2(ty, tx);
}

/** An angle brought into -π..π. */
export function wrapAngle(a: number): number {
  const t = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return t - Math.PI;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const k = clamp01((x - edge0) / (edge1 - edge0));
  return k * k * (3 - 2 * k);
}

/** How far the cursor is turned from its resting angle during a flight, radians on the screen (clockwise positive):
 * it turns to face its direction of travel over the first part of the flight, follows the arc, and eases back to the
 * resting angle as it lands, so the tip is upright on the target. 0 for a click's travel and with reduced motion.
 * Unwrapped from the start of the flight (a quadratic's tangent turns less than half a turn), so it never jumps. */
export function flightSpin(m: Motion, time: number, reducedMotion = false): number {
  if (!m.flight || reducedMotion || m.duration <= 0) return 0;
  const k = (time - m.start) / m.duration;
  if (k <= 0 || k >= 1) return 0;
  const h0 = headingAt(m, 0);
  const facing = wrapAngle(h0 - POINTER_HEADING) + wrapAngle(headingAt(m, motionProgress(m, time)) - h0);
  const weight = smoothstep(0, 0.2, k) * (1 - smoothstep(0.6, 1, k));
  return facing * weight;
}

/** The swoop: the cursor's scale during a flight, 1 at both ends and up to SWOOP_SCALE in the middle of a long one. */
export function swoopScale(m: Motion, time: number, reducedMotion = false): number {
  if (!m.flight || reducedMotion || m.duration <= 0) return 1;
  const k = (time - m.start) / m.duration;
  if (k <= 0 || k >= 1) return 1;
  const reach = clamp01(Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) / SWOOP_FULL_DISTANCE);
  return 1 + (SWOOP_SCALE - 1) * reach * Math.pow(Math.sin(Math.PI * k), 2);
}

/** The speech bubble of a point floats in this long after the cursor lands, and fades over this long after its hold. */
export const BUBBLE_DELAY_MS = 40;
export const BUBBLE_FADE_OUT_MS = 300;
