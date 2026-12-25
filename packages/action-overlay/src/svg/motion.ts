import type { Point } from "../types";
import type { MarkupElement } from "./markup";
import { IDENTITY, mix, multiply, numberOr, numbers, transformStep, type Attrs, type Matrix } from "./values";

interface Timing {
  begin: number;
  duration: number;
  repeats: number;
  freeze: boolean;
}

interface Track {
  values: readonly string[];
  times: readonly number[];
  splines: readonly (readonly number[])[];
  discrete: boolean;
}

export type Animation = Timing &
  (
    | ({ kind: "attribute"; attribute: string } & Track)
    | ({ kind: "transform"; type: string; sum: boolean } & Track)
    | ({ kind: "path"; path: readonly Point[]; turn: "auto" | "auto-reverse" | number } & Track)
  );

export const ANIMATION_TAGS: ReadonlySet<string> = new Set(["animate", "animateTransform", "animateMotion", "set"]);

const TRANSFORM_TYPES: ReadonlySet<string> = new Set(["translate", "scale", "rotate", "skewX", "skewY"]);
const FULL_BY_DEFAULT: ReadonlySet<string> = new Set(["opacity", "fill-opacity", "stroke-opacity", "stop-opacity"]);
const MIN_DURATION_MS = 50;

export const SETTLED = "settled";
export type Clock = number | typeof SETTLED;

function clockMs(text: string | undefined, fallback: number): number {
  const match = /^\s*([+-]?[\d.]+)(ms|s|min)?\s*$/.exec(text ?? "");
  const value = Number(match?.[1]);
  if (!match || !Number.isFinite(value)) return fallback;
  return value * (match[2] === "ms" ? 1 : match[2] === "min" ? 60_000 : 1000);
}

function timing(attrs: Attrs): Timing {
  const duration = clockMs(attrs.get("dur"), Infinity);
  const repeat = attrs.get("repeatCount");
  return {
    begin: clockMs(attrs.get("begin")?.split(";")[0], 0),
    duration: Math.max(MIN_DURATION_MS, duration),
    repeats: repeat === "indefinite" ? Infinity : Math.max(0, numberOr(repeat, 1)),
    freeze: attrs.get("fill") === "freeze",
  };
}

const list = (text: string | undefined): string[] => (text ?? "").split(";").map((s) => s.trim()).filter(Boolean);

function track(attrs: Attrs, base: string): Track | null {
  const to = attrs.get("to");
  const values = attrs.has("values") ? list(attrs.get("values")) : to === undefined ? [] : [attrs.get("from") ?? base, to];
  if (values.length === 0) return null;
  const times = list(attrs.get("keyTimes")).map(Number);
  const splines = list(attrs.get("keySplines")).map(numbers);
  const timed = times.length === values.length && times.every((t, i) => t >= 0 && t <= 1 && (i === 0 || t >= times[i - 1]!));
  return {
    values,
    times: timed ? times : values.map((_, i) => (values.length > 1 ? i / (attrs.get("calcMode") === "discrete" ? values.length : values.length - 1) : 0)),
    splines: attrs.get("calcMode") === "spline" && splines.length === values.length - 1 && splines.every((s) => s.length === 4) ? splines : [],
    discrete: attrs.get("calcMode") === "discrete",
  };
}

const TRANSFORM_VALUES: Readonly<Record<string, (v: number[]) => number[]>> = {
  translate: ([x = 0, y = 0]) => [x, y],
  scale: ([x = 1, y = x]) => [x, y],
  rotate: ([angle = 0, cx = 0, cy = 0]) => [angle, cx, cy],
};

export function parseAnimation(element: MarkupElement, target: Attrs, motionPath: (element: MarkupElement) => readonly Point[]): Animation | null {
  const { attrs } = element;
  const time = timing(attrs);
  if (element.tag === "set") {
    const attribute = attrs.get("attributeName");
    const to = attrs.get("to");
    if (!attribute || to === undefined) return null;
    return { ...time, kind: "attribute", attribute, values: [to], times: [0], splines: [], discrete: true };
  }
  if (!Number.isFinite(time.duration)) return null;
  if (element.tag === "animateMotion") {
    const path = motionPath(element);
    if (path.length < 2) return null;
    const rotate = attrs.get("rotate");
    const turn = rotate === "auto" || rotate === "auto-reverse" ? rotate : numberOr(rotate, 0);
    const along = attrs.has("keyPoints") ? attrs.get("keyPoints")! : "0;1";
    return { ...time, kind: "path", path, turn, ...track(new Map([...attrs, ["values", along]]), "0")! };
  }
  if (element.tag === "animateTransform") {
    const type = attrs.get("type") ?? "translate";
    if (!TRANSFORM_TYPES.has(type)) return null;
    const moves = track(attrs, type === "scale" ? "1" : "0");
    if (!moves) return null;
    const complete = TRANSFORM_VALUES[type] ?? ((v: number[]) => v.slice(0, 1));
    return { ...time, kind: "transform", type, sum: attrs.get("additive") === "sum", ...moves, values: moves.values.map((v) => complete(numbers(v)).join(" ")) };
  }
  const attribute = attrs.get("attributeName");
  if (!attribute) return null;
  const changes = track(attrs, target.get(attribute) ?? (FULL_BY_DEFAULT.has(attribute) ? "1" : "0"));
  return changes && { ...time, kind: "attribute", attribute, ...changes };
}

export function animationProgress(a: Timing, clock: Clock): number | null {
  if (clock === SETTLED) return a.freeze && a.repeats !== Infinity ? lastProgress(a) : null;
  const elapsed = clock - a.begin;
  if (elapsed < 0) return null;
  if (a.duration === Infinity) return 0;
  if (elapsed >= a.duration * a.repeats) return a.freeze ? lastProgress(a) : null;
  return (elapsed / a.duration) % 1;
}

const lastProgress = (a: Timing): number => (a.repeats % 1 === 0 ? 1 : a.repeats % 1);

function bezierEase([x1 = 0, y1 = 0, x2 = 1, y2 = 1]: readonly number[], x: number): number {
  const along = (p: number, q: number, t: number) => 3 * (1 - t) * (1 - t) * t * p + 3 * (1 - t) * t * t * q + t * t * t;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const t = (low + high) / 2;
    if (along(x1, x2, t) < x) low = t;
    else high = t;
  }
  return along(y1, y2, (low + high) / 2);
}

export function trackValue(t: Track, progress: number): string {
  const last = t.values.length - 1;
  let i = 0;
  while (i < last && t.times[i + 1]! <= progress) i++;
  if (t.discrete || i >= last) return t.values[i]!;
  const span = t.times[i + 1]! - t.times[i]!;
  const k = span > 0 ? Math.max(0, progress - t.times[i]!) / span : 1;
  return mix(t.values[i]!, t.values[i + 1]!, t.splines[i] ? bezierEase(t.splines[i]!, k) : k);
}

function alongPath(path: readonly Point[], fraction: number): { at: Point; heading: number } {
  const lengths = path.slice(1).map((p, i) => Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y));
  let left = lengths.reduce((sum, l) => sum + l, 0) * Math.min(1, Math.max(0, fraction));
  let i = 0;
  while (i < lengths.length - 1 && left > lengths[i]!) left -= lengths[i++]!;
  const from = path[i]!;
  const to = path[i + 1]!;
  const k = lengths[i]! > 0 ? Math.min(1, left / lengths[i]!) : 0;
  return { at: { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }, heading: (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI };
}

export interface Pose {
  attrs: Attrs;
  motion: Matrix;
  transform: Matrix;
}

export function poseAt(attrs: Attrs, animations: readonly Animation[], base: Matrix, clock: Clock): Pose {
  let changed: Map<string, string> | null = null;
  let transform: Matrix | null = null;
  let motion = IDENTITY;
  for (const animation of animations) {
    const progress = animationProgress(animation, clock);
    if (progress === null) continue;
    const value = trackValue(animation, progress);
    if (animation.kind === "attribute") {
      changed ??= new Map(attrs);
      changed.set(animation.attribute, value);
    } else if (animation.kind === "transform") {
      const step = transformStep(animation.type, numbers(value));
      transform = animation.sum ? multiply(transform ?? base, step) : step;
    } else {
      const { at, heading } = alongPath(animation.path, numberOr(value, 0));
      const turn = animation.turn === "auto" ? heading : animation.turn === "auto-reverse" ? heading + 180 : animation.turn;
      motion = multiply(transformStep("translate", [at.x, at.y]), transformStep("rotate", [turn]));
    }
  }
  return { attrs: changed ?? attrs, motion, transform: transform ?? base };
}
