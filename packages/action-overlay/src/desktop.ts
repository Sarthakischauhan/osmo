// Turns the desktop app's computer-support actions into what the overlay draws.

import type { Accent, Annotation, ChartSeries, DiagramEdge, DiagramNode, OverlayAction, Point, Rect } from "./types";

const LABEL_MAX = 200;
const KEY_NAMES = new Set([
  "ctrl", "alt", "shift", "command", "enter", "tab", "escape", "backspace", "delete", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const unit = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function label(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s ? s.slice(0, LABEL_MAX) : undefined;
}

function point(v: unknown): Point | undefined {
  if (!isRecord(v) || !isFiniteNumber(v.x) || !isFiniteNumber(v.y)) return undefined;
  return { x: unit(v.x), y: unit(v.y) };
}

/** A key name the desktop app accepts: a modifier or named key, a-z or 0-9. */
export function isKeyName(key: unknown): key is string {
  return typeof key === "string" && (KEY_NAMES.has(key) || /^[a-z0-9]$/.test(key));
}

/** Maps one desktop action ({action:'click'|'type'|'key'|'scroll'|'screenshot'|'annotate', ...}) to an overlay action, or null
 * when it is malformed. `pointer` is where the real mouse is, for the actions that have no point of their own. Coordinates
 * are clamped to 0..1. Never throws. */
export function fromDesktopAction(action: unknown, pointer?: Point): OverlayAction | null {
  try {
    if (!isRecord(action)) return null;
    const at = point(pointer);
    const withPointer = <T extends object>(a: T): T => (at ? { ...a, pointer: at } : a);
    const withLabel = <T extends object>(a: T): T => {
      const l = label(action.label);
      return l ? { ...a, label: l } : a;
    };
    switch (action.action) {
      case "click": {
        if (!isFiniteNumber(action.x) || !isFiniteNumber(action.y)) return null;
        if (action.button !== undefined && action.button !== "left" && action.button !== "right") return null;
        const button: "left" | "right" = action.button === "right" ? "right" : "left";
        return withLabel({ kind: "click" as const, x: unit(action.x), y: unit(action.y), button });
      }
      case "type": {
        if (typeof action.text !== "string" || action.text.length === 0) return null;
        return withPointer(withLabel({ kind: "type" as const, text: action.text }));
      }
      case "key": {
        const keys = action.keys;
        if (!Array.isArray(keys) || keys.length === 0 || !keys.every(isKeyName)) return null;
        return withPointer(withLabel({ kind: "key" as const, keys: [...keys] }));
      }
      case "scroll": {
        if (!isFiniteNumber(action.amount) || action.amount === 0) return null;
        const amount = Math.max(-10, Math.min(10, action.amount));
        return withPointer(withLabel({ kind: "scroll" as const, amount }));
      }
      case "screenshot":
        return { kind: "look" };
      case "annotate":
        return parseAnnotation(action.annotation);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------- annotations

export const ANNOTATION_KINDS = ["point", "highlight", "arrow", "sketch", "svg", "diagram", "chart"] as const;

/** Limits that keep one annotation cheap to draw and readable on screen. */
export const ANNOTATION_LIMITS = {
  label: 120,
  nodeLabel: 48,
  strokes: 24,
  pointsPerStroke: 400,
  totalPoints: 2400,
  paths: 16,
  pathChars: 12_000,
  nodes: 16,
  edges: 32,
  series: 5,
  /** A longer series is thinned to this many evenly spaced points (the overlay is not a spreadsheet). */
  chartPoints: 48,
  holdMinMs: 1000,
  holdMaxMs: 30_000,
} as const;

const ACCENTS = new Set<Accent>(["indigo", "amber", "green", "red", "white"]);

function text(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  // Control characters are dropped: labels are drawn, never interpreted.
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return s ? Array.from(s).slice(0, max).join("") : undefined;
}

function rect(v: unknown): Rect | undefined {
  if (!isRecord(v) || ![v.x, v.y, v.w, v.h].every(isFiniteNumber)) return undefined;
  const x = unit(v.x as number);
  const y = unit(v.y as number);
  const w = Math.min(1 - x, Math.max(0, v.w as number));
  const h = Math.min(1 - y, Math.max(0, v.h as number));
  return w > 0.002 && h > 0.002 ? { x, y, w, h } : undefined;
}

const accent = (v: unknown): Accent | undefined => (typeof v === "string" && ACCENTS.has(v as Accent) ? (v as Accent) : undefined);

function hold(v: unknown): number | undefined {
  if (!isFiniteNumber(v)) return undefined;
  return Math.round(Math.min(ANNOTATION_LIMITS.holdMaxMs, Math.max(ANNOTATION_LIMITS.holdMinMs, v)));
}

/** Copies the optional fields that are present and valid, so a result never carries `undefined` keys. */
function withOptional<T extends object>(base: T, extra: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) out[k] = v;
  return out as T;
}

function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  return Array.from({ length: max }, (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))]!);
}

function series(v: unknown): ChartSeries[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > ANNOTATION_LIMITS.series) return undefined;
  const out: ChartSeries[] = [];
  for (const s of v) {
    if (!isRecord(s) || !Array.isArray(s.points) || s.points.length === 0) return undefined;
    const name = text(s.name, 60);
    if (!name) return undefined;
    const points: ChartSeries["points"] = [];
    for (const p of s.points) {
      if (!isRecord(p) || !isFiniteNumber(p.y)) return undefined;
      points.push({ x: text(p.x, 40) ?? "", y: p.y });
    }
    out.push({ name, points: thin(points, ANNOTATION_LIMITS.chartPoints) });
  }
  return out;
}

/** Validates an annotation the agent asked for (the `annotation` of a desktop `annotate` action). Coordinates are
 * clamped to the screen, text is trimmed and capped, long chart series are thinned; anything malformed, unknown or
 * over the limits gives null. Never throws. */
export function parseAnnotation(v: unknown): Annotation | null {
  try {
    if (!isRecord(v)) return null;
    const L = ANNOTATION_LIMITS;
    const common = { holdMs: hold(v.holdMs) };
    switch (v.kind) {
      case "point": {
        if (!isFiniteNumber(v.x) || !isFiniteNumber(v.y)) return null;
        return withOptional({ kind: "point" as const, x: unit(v.x), y: unit(v.y) }, { label: text(v.label, L.label), ...common });
      }
      case "highlight": {
        const r = rect(v.rect);
        if (!r) return null;
        const shape = v.shape === undefined ? undefined : ["box", "circle", "underline", "window"].includes(v.shape as string) ? (v.shape as "box") : null;
        if (shape === null) return null;
        return withOptional({ kind: "highlight" as const, rect: r }, { shape, label: text(v.label, L.label), accent: accent(v.accent), ...common });
      }
      case "arrow": {
        const from = point(v.from);
        const to = point(v.to);
        if (!from || !to || Math.hypot(to.x - from.x, to.y - from.y) < 0.005) return null;
        return withOptional({ kind: "arrow" as const, from, to }, { label: text(v.label, L.label), accent: accent(v.accent), ...common });
      }
      case "sketch": {
        if (!Array.isArray(v.strokes) || v.strokes.length === 0 || v.strokes.length > L.strokes) return null;
        const strokes: Point[][] = [];
        let total = 0;
        for (const s of v.strokes) {
          if (!Array.isArray(s) || s.length < 2 || s.length > L.pointsPerStroke) return null;
          const pts = s.map(point);
          if (pts.some((p) => p === undefined)) return null;
          total += pts.length;
          strokes.push(pts as Point[]);
        }
        if (total > L.totalPoints) return null;
        return withOptional({ kind: "sketch" as const, strokes }, { label: text(v.label, L.label), accent: accent(v.accent), ...common });
      }
      case "svg": {
        if (!Array.isArray(v.paths) || v.paths.length === 0 || v.paths.length > L.paths) return null;
        let chars = 0;
        const paths: { d: string; fill?: boolean; accent?: Accent }[] = [];
        for (const p of v.paths) {
          if (!isRecord(p) || typeof p.d !== "string" || !/^[\sMmLlHhVvCcSsQqTtAaZz0-9eE.,+-]+$/.test(p.d)) return null;
          chars += p.d.length;
          paths.push(withOptional({ d: p.d }, { fill: p.fill === true ? true : undefined, accent: accent(p.accent) }));
        }
        if (chars > L.pathChars) return null;
        let viewBox: [number, number, number, number] | undefined;
        if (v.viewBox !== undefined) {
          const b = v.viewBox;
          if (!Array.isArray(b) || b.length !== 4 || !b.every(isFiniteNumber) || !((b[2] as number) > 0) || !((b[3] as number) > 0)) return null;
          viewBox = [b[0], b[1], b[2], b[3]] as [number, number, number, number];
        }
        return withOptional({ kind: "svg" as const, paths }, { viewBox, rect: rect(v.rect), label: text(v.label, L.label), ...common });
      }
      case "diagram": {
        if (!Array.isArray(v.nodes) || v.nodes.length === 0 || v.nodes.length > L.nodes) return null;
        if (v.edges !== undefined && (!Array.isArray(v.edges) || v.edges.length > L.edges)) return null;
        const nodes: DiagramNode[] = [];
        const ids = new Set<string>();
        for (const n of v.nodes) {
          if (!isRecord(n)) return null;
          const id = text(n.id, 64);
          const label = text(n.label, L.nodeLabel);
          if (!id || !label || ids.has(id)) return null;
          const shape = n.shape === undefined ? undefined : ["box", "pill", "diamond", "circle"].includes(n.shape as string) ? (n.shape as "box") : null;
          if (shape === null) return null;
          ids.add(id);
          nodes.push(withOptional({ id, label }, { shape, accent: accent(n.accent) }));
        }
        const edges: DiagramEdge[] = [];
        for (const e of (v.edges as unknown[] | undefined) ?? []) {
          if (!isRecord(e)) return null;
          const from = text(e.from, 64);
          const to = text(e.to, 64);
          // An edge to a node that is not there is dropped, not fatal: the rest of the diagram still reads.
          if (!from || !to || !ids.has(from) || !ids.has(to) || from === to) continue;
          edges.push(withOptional({ from, to }, { label: text(e.label, 32) }));
        }
        const direction = v.direction === "down" ? "down" : v.direction === undefined || v.direction === "right" ? undefined : null;
        if (direction === null) return null;
        return withOptional({ kind: "diagram" as const, nodes, edges }, { direction, title: text(v.title, L.label), rect: rect(v.rect), ...common });
      }
      case "chart": {
        if (v.chart !== "bar" && v.chart !== "line" && v.chart !== "pie") return null;
        const s = series(v.series);
        if (!s) return null;
        const chart: "bar" | "line" | "pie" = v.chart;
        return withOptional({ kind: "chart" as const, chart, series: s }, { title: text(v.title, L.label), unit: text(v.unit, 12), rect: rect(v.rect), ...common });
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}
