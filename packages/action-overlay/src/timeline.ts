// Timing for everything the overlay draws. Pure math, no three.js: every animation is a function of the time since
// its action started, so a frame at time t always looks the same however often (or rarely) frames were drawn.

import { ARROW_HEADING } from "./cursorShape";
import type { Point } from "./types";

export const CLICK_LEAD_MS = 420;
export const INPUT_LEAD_MS = 120;

export const PRESS_LEAD_MS = 40;
export const TRAVEL_MAX_MS = CLICK_LEAD_MS - PRESS_LEAD_MS;
export const TRAVEL_MIN_MS = 140;
export const REDUCED_TRAVEL_MS = 140;

export const IDLE_HIDE_MS = 2500;
export const IDLE_FADE_MS = 400;
export const CLEAR_FADE_MS = 300;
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

export function easeOutBack(t: number, overshoot = 1.4): number {
  const x = clamp01(t);
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
}

export function envelope(elapsed: number, fadeIn: number, holdUntil: number, fadeOut: number): number {
  if (elapsed < 0) return 0;
  const rise = fadeIn <= 0 ? 1 : clamp01(elapsed / fadeIn);
  const fall = fadeOut <= 0 ? (elapsed >= holdUntil ? 0 : 1) : 1 - clamp01((elapsed - holdUntil) / fadeOut);
  return Math.min(rise, fall);
}

export function cutFactor(time: number, cutAt: number | null, ms: number): number {
  if (cutAt === null || time < cutAt) return 1;
  return ms <= 0 ? 0 : 1 - clamp01((time - cutAt) / ms);
}

export function travelDuration(distance: number, reducedMotion = false): number {
  if (!(distance > 0.5)) return 0;
  if (reducedMotion) return REDUCED_TRAVEL_MS;
  return clamp(110 + 9 * Math.sqrt(distance), TRAVEL_MIN_MS, TRAVEL_MAX_MS);
}

export function travelControl(from: Point, to: Point, reducedMotion = false): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  if (reducedMotion || dist < 1) return mid;
  const bend = Math.min(dist * 0.12, 56);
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
  flight?: boolean;
}

export function planMotion(from: Point, to: Point, start: number, reducedMotion = false): Motion {
  const duration = travelDuration(Math.hypot(to.x - from.x, to.y - from.y), reducedMotion);
  return { from, to, start, duration, control: travelControl(from, to, reducedMotion) };
}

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

export function motionVelocity(m: Motion, time: number): Point {
  const h = 2;
  const a = motionPoint(m, time - h);
  const b = motionPoint(m, time + h);
  return { x: (b.x - a.x) / (2 * h), y: (b.y - a.y) / (2 * h) };
}

export const arrivalTime = (m: Motion): number => m.start + m.duration;

export const PRESS_DOWN_MS = 70;
export const PRESS_HOLD_MS = 50;
export const PRESS_UP_MS = 190;
export const PRESS_TOTAL_MS = PRESS_DOWN_MS + PRESS_HOLD_MS + PRESS_UP_MS;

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

export const PILL_FADE_IN_MS = 180;
export const PILL_HOLD_AFTER_MS = 1300;
export const PILL_FADE_OUT_MS = 260;

export function floatIn(elapsed: number, reducedMotion = false): { alpha: number; lift: number; tilt: number } {
  const ms = reducedMotion ? 120 : 280;
  const k = clamp01(elapsed / ms);
  if (reducedMotion) return { alpha: k, lift: 0, tilt: 0 };
  const e = easeOutBack(k, 1.2);
  return { alpha: clamp01(elapsed / PILL_FADE_IN_MS), lift: (1 - e) * 8, tilt: (1 - easeOutCubic(k)) * 0.55 };
}

export const TYPE_MS_PER_CHAR = 30;
export const TYPE_MAX_REVEAL_MS = 1200;
export const TYPE_HOLD_MS = 1500;
export const TYPE_FADE_MS = 320;
export const CARET_BLINK_MS = 530;

export interface TypingTiming {
  msPerChar: number;
  revealMs: number;
  endMs: number;
}

export function typingTiming(length: number, reducedMotion = false): TypingTiming {
  const n = Math.max(0, length);
  const cap = reducedMotion ? TYPE_MAX_REVEAL_MS / 2 : TYPE_MAX_REVEAL_MS;
  const msPerChar = n === 0 ? TYPE_MS_PER_CHAR : Math.min(TYPE_MS_PER_CHAR, cap / n);
  const revealMs = n * msPerChar;
  const hold = reducedMotion ? TYPE_HOLD_MS * 0.7 : TYPE_HOLD_MS;
  return { msPerChar, revealMs, endMs: revealMs + hold + TYPE_FADE_MS };
}

export function revealedCount(length: number, elapsed: number, timing: TypingTiming): number {
  if (elapsed <= 0) return 0;
  return Math.min(length, Math.floor(elapsed / timing.msPerChar) + 1);
}

export function caretVisible(elapsed: number, timing: TypingTiming): boolean {
  if (elapsed < timing.revealMs) return true;
  return Math.floor((elapsed - timing.revealMs) / CARET_BLINK_MS) % 2 === 1 ? false : true;
}

export const KEY_STAGGER_MS = 85;
export const KEY_DOWN_MS = 70;
export const KEY_HOLD_MS = 200;
export const KEY_RELEASE_MS = 140;
export const KEY_LINGER_MS = 750;
export const KEY_FADE_MS = 300;

export interface KeyTiming {
  downAt: number[];
  releaseAt: number;
  endMs: number;
}

export function keyTiming(count: number, reducedMotion = false): KeyTiming {
  const stagger = reducedMotion ? 40 : KEY_STAGGER_MS;
  const downAt = Array.from({ length: Math.max(0, count) }, (_, i) => i * stagger);
  const releaseAt = (downAt[downAt.length - 1] ?? 0) + KEY_DOWN_MS + KEY_HOLD_MS;
  const linger = reducedMotion ? KEY_LINGER_MS * 0.6 : KEY_LINGER_MS;
  return { downAt, releaseAt, endMs: releaseAt + KEY_RELEASE_MS + linger + KEY_FADE_MS };
}

export function keyPress(elapsed: number, index: number, timing: KeyTiming): number {
  const down = timing.downAt[index];
  if (down === undefined || elapsed < down) return 0;
  if (elapsed < timing.releaseAt) return easeOutCubic((elapsed - down) / KEY_DOWN_MS);
  return 1 - easeOutCubic((elapsed - timing.releaseAt) / KEY_RELEASE_MS);
}

export interface ScrollFrame {
  alpha: number;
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
    const phase = reducedMotion ? 0 : ((elapsed / period + i / count) % 1 + 1) % 1;
    const base = (i - (count - 1) / 2) * spacing;
    const wave = reducedMotion ? 1 : Math.sin(Math.PI * phase);
    return { offset: (base + (reducedMotion ? 0 : (phase - 0.5) * spacing)) * direction, alpha: 0.12 + 0.88 * wave };
  });
  return { alpha, direction, chevrons, done: false };
}

export const LOOK_MS = 520;
export const REDUCED_LOOK_MS = 360;

export function lookFrame(elapsed: number, reducedMotion = false): { alpha: number; sweep: number; done: boolean } {
  const total = reducedMotion ? REDUCED_LOOK_MS : LOOK_MS;
  if (elapsed < 0) return { alpha: 0, sweep: 0, done: false };
  if (elapsed >= total) return { alpha: 0, sweep: 1, done: true };
  const alpha = envelope(elapsed, 110, total * 0.35, total * 0.65);
  return { alpha, sweep: reducedMotion ? -1 : easeInOutCubic(elapsed / total), done: false };
}

export const ANNOTATION_HOLD_MS = {
  point: 2600,
  highlight: 4000,
  arrow: 4000,
  sketch: 5000,
  svg: 8000,
  diagram: 9000,
  chart: 9000,
} as const;
export const ANNOTATION_FADE_MS = 420;

export const FLIGHT_MIN_MS = 450;
export const FLIGHT_MAX_MS = 900;
export const REDUCED_FLIGHT_MS = 200;
export const SWOOP_SCALE = 1.26;
const SWOOP_FULL_DISTANCE = 420;
const FLIGHT_TOP_MARGIN = 10;
export const POINTER_HEADING = ARROW_HEADING;

export function flightDuration(distance: number, reducedMotion = false): number {
  if (!(distance > 0.5)) return 0;
  if (reducedMotion) return REDUCED_FLIGHT_MS;
  return clamp(300 + 13 * Math.sqrt(distance), FLIGHT_MIN_MS, FLIGHT_MAX_MS);
}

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
  c.y = Math.max(c.y, 2 * FLIGHT_TOP_MARGIN - mid.y);
  if (viewport) c.x = clamp(c.x, 2 * FLIGHT_TOP_MARGIN - mid.x, 2 * (viewport.width - FLIGHT_TOP_MARGIN) - mid.x);
  return c;
}

export function planFlight(from: Point, to: Point, start: number, reducedMotion = false, viewport?: { width: number; height: number }): Motion {
  const duration = flightDuration(Math.hypot(to.x - from.x, to.y - from.y), reducedMotion);
  return { from, to, start, duration, control: flightControl(from, to, reducedMotion, viewport), flight: true };
}

export function headingAt(m: Pick<Motion, "from" | "control" | "to">, u: number): number {
  const k = clamp01(u);
  let tx = 2 * (1 - k) * (m.control.x - m.from.x) + 2 * k * (m.to.x - m.control.x);
  let ty = 2 * (1 - k) * (m.control.y - m.from.y) + 2 * k * (m.to.y - m.control.y);
  if (Math.hypot(tx, ty) < 1e-9) {
    tx = m.to.x - m.from.x;
    ty = m.to.y - m.from.y;
  }
  return Math.atan2(ty, tx);
}

export function wrapAngle(a: number): number {
  const t = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return t - Math.PI;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const k = clamp01((x - edge0) / (edge1 - edge0));
  return k * k * (3 - 2 * k);
}

export function flightSpin(m: Motion, time: number, reducedMotion = false): number {
  if (!m.flight || reducedMotion || m.duration <= 0) return 0;
  const k = (time - m.start) / m.duration;
  if (k <= 0 || k >= 1) return 0;
  const h0 = headingAt(m, 0);
  const facing = wrapAngle(h0 - POINTER_HEADING) + wrapAngle(headingAt(m, motionProgress(m, time)) - h0);
  const weight = smoothstep(0, 0.2, k) * (1 - smoothstep(0.6, 1, k));
  return facing * weight;
}

export function swoopScale(m: Motion, time: number, reducedMotion = false): number {
  if (!m.flight || reducedMotion || m.duration <= 0) return 1;
  const k = (time - m.start) / m.duration;
  if (k <= 0 || k >= 1) return 1;
  const reach = clamp01(Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) / SWOOP_FULL_DISTANCE);
  return 1 + (SWOOP_SCALE - 1) * reach * Math.pow(Math.sin(Math.PI * k), 2);
}

export const BUBBLE_DELAY_MS = 40;
export const BUBBLE_FADE_OUT_MS = 300;
