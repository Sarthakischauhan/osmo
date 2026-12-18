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
  /** 0..1, how far the cursor is pressed into the screen. */
  press: number;
  /** Lean into the direction of travel, radians (about the screen's x and y axes). */
  tiltX: number;
  tiltY: number;
  /** Speed in px/ms, for the shadow and glow. */
  speed: number;
  /** Turn from the resting angle about the tip, radians on the screen (clockwise positive): a point's flight faces
   * where it goes. 0 at rest and for a click's travel. */
  spin: number;
  /** Scale about the tip: above 1 mid-flight (the swoop). */
  scale: number;
}

/** The cursor's lean follows its velocity through a damped spring, so it tips into a move and wobbles to rest after. */
interface Spring {
  time: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const SPRING_STEP_MS = 4;
const STIFFNESS = 0.0009; // per ms², about a 210 ms period
const DAMPING = 0.026; // per ms, under-damped: one small wobble
const LEAN_PER_SPEED = 0.16; // radians per px/ms
const LEAN_MAX = 0.5;
const SETTLED_AFTER_MS = 1400;

export interface MoveOptions {
  reducedMotion?: boolean;
  /** Where to start when the cursor is not on screen yet (the real pointer). */
  from?: Point;
  viewport?: { width: number; height: number };
}

/** Where the cursor first appears when nothing says where the real pointer is: a short way in from the edge of the
 * screen nearest the target, so it reads as coming in from that side without a long sweep. */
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

  /** Whether the cursor has ever had a position. */
  get known(): boolean {
    return this.motion !== null;
  }

  /** Where the cursor is heading (or resting). */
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

  /** Visible at all at `time`, or still fading. */
  visible(time: number): boolean {
    return this.alpha(time) > 0;
  }

  /** Starts a move to `to` at `time`, from wherever the cursor is at that moment, and returns the arrival time. */
  moveTo(to: Point, time: number, opts: MoveOptions = {}): number {
    return this.go(to, time, opts, false);
  }

  /** Starts a point's flight to `to` (a longer arc, turning to face where it goes, with a swoop) and returns the
   * arrival time. No click waits on it, so it is not bound by the click lead. */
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

  /** Shows the cursor where it is (fading in if it had gone) without moving it. */
  touch(time: number): void {
    if (!this.motion) return;
    const onScreen = this.visible(time);
    if (!onScreen) {
      // Rest at the current point: a zero-length move that starts now.
      this.spring = this.springAt(time);
      const at = this.position(time)!;
      this.motion = planMotion(at, at, time);
    }
    this.wake(time, onScreen);
    this.keepAlive(time);
  }

  /** Keep the cursor on screen until at least `until` (plus the idle delay). */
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

  /** Brings the cursor back if it is gone or fading out, continuing from its current opacity so nothing pops. */
  private wake(time: number, onScreen: boolean): void {
    const a = onScreen ? this.alpha(time) : 0;
    const fadeIn = clamp01((time - this.shownAt) / CURSOR_FADE_IN_MS);
    if (onScreen && a >= fadeIn) return; // fully shown, or still fading in: nothing to undo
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

  /** The lean spring at `time`, integrated in fixed steps from the state saved when the current move began. */
  private springAt(time: number): Spring {
    const m = this.motion;
    const s = { ...this.spring };
    if (!m || time <= s.time) return { ...s, time: Math.max(time, s.time) };
    if (time > arrivalTime(m) + SETTLED_AFTER_MS) return { time, x: 0, y: 0, vx: 0, vy: 0 };
    // Fixed steps from a fixed origin: the result depends only on `time`.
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
