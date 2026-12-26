import type { Point } from "../types";

export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export type ViewBox = readonly [x: number, y: number, width: number, height: number];
export type Attrs = ReadonlyMap<string, string>;

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const LARGEST = 1e7;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;

export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-12) return IDENTITY;
  return [d / determinant, -b / determinant, -c / determinant, a / determinant, (c * f - d * e) / determinant, (b * e - a * f) / determinant];
}

export const applyMatrix = (m: Matrix, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

export const isDrawable = (m: Matrix): boolean => m.every((v) => Math.abs(v) <= LARGEST * LARGEST);

export const matrixScale = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

const bounded = (value: number): number => Math.min(LARGEST, Math.max(-LARGEST, value));

export function numbers(text: string | undefined): number[] {
  return (text?.match(NUMBER) ?? []).map((n) => bounded(Number(n)));
}

export function numberOr(text: string | undefined, fallback: number): number {
  const value = text === undefined ? NaN : parseFloat(text);
  return Number.isNaN(value) ? fallback : bounded(value);
}

export function fraction(text: string | undefined, fallback: number): number {
  const value = numberOr(text, fallback);
  return text?.trim().endsWith("%") ? value / 100 : value;
}

export function length(text: string | undefined, whole: number, fallback = 0): number {
  const value = numberOr(text, NaN);
  if (Number.isNaN(value)) return fallback;
  return text!.trim().endsWith("%") ? (value / 100) * whole : value;
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

export function transformStep(type: string, v: readonly number[]): Matrix {
  switch (type) {
    case "matrix":
      return v.length === 6 ? (v as unknown as Matrix) : IDENTITY;
    case "translate":
      return [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
    case "scale":
      return [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    case "rotate": {
      const cos = Math.cos(radians(v[0] ?? 0));
      const sin = Math.sin(radians(v[0] ?? 0));
      const cx = v[1] ?? 0;
      const cy = v[2] ?? 0;
      return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
    }
    case "skewX":
      return [1, 0, Math.tan(radians(v[0] ?? 0)), 1, 0, 0];
    case "skewY":
      return [1, Math.tan(radians(v[0] ?? 0)), 0, 1, 0, 0];
    default:
      return IDENTITY;
  }
}

export function parseTransform(text: string | undefined): Matrix {
  let matrix = IDENTITY;
  for (const [, type, values] of (text ?? "").matchAll(/([a-zA-Z]+)\s*\(([^()]*)\)/g)) matrix = multiply(matrix, transformStep(type!, numbers(values)));
  return matrix;
}

export function parseViewBox(attrs: Attrs): ViewBox | null {
  const box = numbers(attrs.get("viewBox"));
  const [x, y, w, h] = box.length === 4 ? box : [0, 0, numberOr(attrs.get("width"), 0), numberOr(attrs.get("height"), 0)];
  return w! > 0 && h! > 0 ? [x!, y!, w!, h!] : null;
}

export function reference(text: string | undefined): string | null {
  return /^\s*url\(\s*["']?#([^"')\s]+)["']?\s*\)/.exec(text ?? "")?.[1] ?? null;
}

export function isColor(text: string): boolean {
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text) || /^(?:rgb|hsl)a?\([\d\s.,%/+a-z-]{1,60}\)$/i.test(text) || /^[a-z]{3,24}$/i.test(text);
}

export type Rgba = readonly [r: number, g: number, b: number, a: number];

export function parseRgba(text: string): Rgba | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text.trim())?.[1];
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const wide = hex.length <= 4 ? Array.from(hex, (c) => c + c).join("") : hex;
    const [r, g, b, a = 255] = wide.match(/../g)!.map((pair) => parseInt(pair, 16));
    return [r!, g!, b!, a / 255];
  }
  const inner = /^rgba?\(([^()]*)\)$/i.exec(text.trim())?.[1];
  if (!inner || inner.includes("%")) return null;
  const [r, g, b, a = 1] = numbers(inner);
  return b === undefined ? null : [r!, g!, b, a];
}

export const formatRgba = ([r, g, b, a]: Rgba): string => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;

export function mix(from: string, to: string, k: number): string {
  if (from === to || k <= 0) return from;
  if (k >= 1) return to;
  const a = parseRgba(from);
  const b = parseRgba(to);
  if (a && b) return formatRgba(a.map((v, i) => v + (b[i]! - v) * k) as unknown as Rgba);
  const start = numbers(from);
  const end = numbers(to);
  if (start.length === 0 || start.length !== end.length || from.replace(NUMBER, "").replace(/[\s,]+/g, "") !== to.replace(NUMBER, "").replace(/[\s,]+/g, "")) return k < 0.5 ? from : to;
  let i = 0;
  return to.replace(NUMBER, () => {
    const value = start[i]! + (end[i]! - start[i]!) * k;
    i++;
    return ` ${Math.round(value * 1e4) / 1e4}`;
  });
}
