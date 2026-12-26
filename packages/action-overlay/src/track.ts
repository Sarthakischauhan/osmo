// The agent's cursor as a pure function of time: where it is, how visible, how far pressed in and how it leans.
// Moves are planned when an action plays; everything else is computed from those plans, so a frame at time t is
// the same however frames were drawn before it.

import type { Point } from "./types";
import {
  CLEAR_FADE_MS,
  CURSOR_FADE_IN_MS,
  IDLE_FADE_MS,
  IDLE_HIDE_MS,
  arrivalTime,
  clamp,
  clamp01,
  flightSpin,
  motionPoint,
  motionVelocity,
  planFlight,
  planMotion,
  pressDepth,
  swoopScale,
  type Motion,
} from "./timeline";

export interface CursorFrame {
  x: number;
  y: number;
  alpha: number;
  press: number;
  tiltX: number;
  tiltY: number;
  speed: number;
  spin: number;
  scale: number;
}

interface Spring {
  time: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const SPRING_STEP_MS = 4;
const STIFFNESS = 0.0009;
const DAMPING = 0.026;
const LEAN_PER_SPEED = 0.16;
const LEAN_MAX = 0.5;
const SETTLED_AFTER_MS = 1400;

export interface MoveOptions {
  reducedMotion?: boolean;
  from?: Point;
  viewport?: { width: number; height: number };
}

export function entryPoint(target: Point, viewport: { width: number; height: number }, distance = 140): Point {
  const { width, height } = viewport;
  const edges = [
    { d: target.x, dir: { x: -1, y: 0 } },
    { d: width - target.x, dir: { x: 1, y: 0 } },
    { d: target.y, dir: { x: 0, y: -1 } },
    { d: height - target.y, dir: { x: 0, y: 1 } },
  ];
  edges.sort((a, b) => a.d - b.d);
  const nearest = edges[0]!;
  const reach = Math.min(distance, Math.max(0, nearest.d));
  return { x: target.x + nearest.dir.x * reach, y: target.y + nearest.dir.y * reach };
}

export class CursorTrack {
  private motion: Motion | null = null;
  private shownAt = -Infinity;
  private activeUntil = -Infinity;
  private clearAt: number | null = null;
  private presses: number[] = [];
  private reduced = false;
  private spring: Spring = { time: 0, x: 0, y: 0, vx: 0, vy: 0 };

  get known(): boolean {
    return this.motion !== null;
  }

  get target(): Point | null {
    return this.motion ? { ...this.motion.to } : null;
  }

  position(time: number): Point | null {
    return this.motion ? motionPoint(this.motion, time) : null;
  }

  alpha(time: number): number {
    if (!this.motion || time < this.shownAt) return 0;
    const fadeIn = clamp01((time - this.shownAt) / CURSOR_FADE_IN_MS);
    const idleAt = this.activeUntil + IDLE_HIDE_MS;
    let out = 1 - clamp01((time - idleAt) / IDLE_FADE_MS);
    if (this.clearAt !== null && time >= this.clearAt) out = Math.min(out, 1 - clamp01((time - this.clearAt) / CLEAR_FADE_MS));
    return Math.min(fadeIn, out);
  }

  visible(time: number): boolean {
    return this.alpha(time) > 0;
  }

  moveTo(to: Point, time: number, opts: MoveOptions = {}): number {
    return this.go(to, time, opts, false);
  }

  flyTo(to: Point, time: number, opts: MoveOptions = {}): number {
    return this.go(to, time, opts, true);
  }

  private go(to: Point, time: number, opts: MoveOptions, flight: boolean): number {
    const reduced = opts.reducedMotion ?? false;
    const onScreen = this.visible(time);
    let from: Point;
    if (onScreen) from = this.position(time)!;
    else if (opts.from) from = opts.from;
    // The real pointer is still where the cursor last left it, even if the drawing faded.
    else if (this.motion) from = this.position(time)!;
    else from = opts.viewport ? entryPoint(to, opts.viewport) : to;

    this.spring = this.springAt(time);
    this.motion = flight ? planFlight(from, to, time, reduced, opts.viewport) : planMotion(from, to, time, reduced);
    this.reduced = reduced;
    this.wake(time, onScreen);
    const arrival = arrivalTime(this.motion);
    this.keepAlive(arrival);
    return arrival;
  }

  touch(time: number): void {
    if (!this.motion) return;
    const onScreen = this.visible(time);
    if (!onScreen) {
      this.spring = this.springAt(time);
      const at = this.position(time)!;
      this.motion = planMotion(at, at, time);
    }
    this.wake(time, onScreen);
    this.keepAlive(time);
  }

  keepAlive(until: number): void {
    this.activeUntil = Math.max(this.activeUntil, until);
  }

  press(time: number): void {
    this.presses.push(time);
    if (this.presses.length > 4) this.presses.shift();
    this.keepAlive(time + 300);
  }

  hide(time: number): void {
    if (this.visible(time)) this.clearAt = time;
  }

  private wake(time: number, onScreen: boolean): void {
    const a = onScreen ? this.alpha(time) : 0;
    const fadeIn = clamp01((time - this.shownAt) / CURSOR_FADE_IN_MS);
    if (onScreen && a >= fadeIn) return;
    this.shownAt = time - a * CURSOR_FADE_IN_MS;
    this.clearAt = null;
    this.activeUntil = time;
  }

  frame(time: number): CursorFrame {
    const at = this.position(time) ?? { x: 0, y: 0 };
    const v = this.motion ? motionVelocity(this.motion, time) : { x: 0, y: 0 };
    const press = this.presses.reduce((p, t) => Math.max(p, pressDepth(time - t)), 0);
    const s = this.springAt(time);
    return {
      x: at.x,
      y: at.y,
      alpha: this.alpha(time),
      press,
      tiltX: s.y,
      tiltY: s.x,
      speed: Math.hypot(v.x, v.y),
      spin: this.motion ? flightSpin(this.motion, time, this.reduced) : 0,
      scale: this.motion ? swoopScale(this.motion, time, this.reduced) : 1,
    };
  }

  private springAt(time: number): Spring {
    const m = this.motion;
    const s = { ...this.spring };
    if (!m || time <= s.time) return { ...s, time: Math.max(time, s.time) };
    if (time > arrivalTime(m) + SETTLED_AFTER_MS) return { time, x: 0, y: 0, vx: 0, vy: 0 };
    const steps = Math.ceil((time - s.time) / SPRING_STEP_MS);
    const dt = (time - s.time) / steps;
    for (let i = 0; i < steps; i++) {
      const t = s.time + dt;
      const v = motionVelocity(m, t);
      const tx = clamp(v.x * LEAN_PER_SPEED, -LEAN_MAX, LEAN_MAX);
      const ty = clamp(v.y * LEAN_PER_SPEED, -LEAN_MAX, LEAN_MAX);
      s.vx += (STIFFNESS * (tx - s.x) - DAMPING * s.vx) * dt;
      s.vy += (STIFFNESS * (ty - s.y) - DAMPING * s.vy) * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.time = t;
    }
    return s;
  }
}
