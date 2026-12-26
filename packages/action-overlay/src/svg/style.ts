import { fraction, isColor, numberOr, numbers, reference, type Attrs } from "./values";

export type Paint = { kind: "none" } | { kind: "color"; color: string } | { kind: "ref"; id: string; fallback: string | null };

export interface Style {
  color: string;
  fill: Paint;
  stroke: Paint;
  strokeWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  dash: readonly number[];
  dashOffset: number;
  fillOpacity: number;
  strokeOpacity: number;
  fillRule: CanvasFillRule;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  letterSpacing: number;
  anchor: "start" | "middle" | "end";
  baseline: CanvasTextBaseline;
  visible: boolean;
}


const BASELINES: Readonly<Record<string, CanvasTextBaseline>> = {
  auto: "alphabetic",
  alphabetic: "alphabetic",
  middle: "middle",
  central: "middle",
  hanging: "hanging",
  "text-before-edge": "top",
  "text-after-edge": "bottom",
};

export const initialStyle = (color: string, fontFamily: string): Style => ({
  color,
  fill: { kind: "color", color: "#000000" },
  stroke: { kind: "none" },
  strokeWidth: 1,
  lineCap: "butt",
  lineJoin: "miter",
  miterLimit: 4,
  dash: [],
  dashOffset: 0,
  fillOpacity: 1,
  strokeOpacity: 1,
  fillRule: "nonzero",
  fontFamily,
  fontSize: 16,
  fontWeight: "400",
  fontStyle: "normal",
  letterSpacing: 0,
  anchor: "start",
  baseline: "alphabetic",
  visible: true,
});

export function parseColor(text: string | undefined, current: string): string | null {
  const value = text?.trim() ?? "";
  if (/^currentcolor$/i.test(value)) return current;
  return isColor(value) ? value : null;
}

function parsePaint(text: string, current: string, inherited: Paint): Paint {
  const value = text.trim();
  if (value === "none") return { kind: "none" };
  const id = reference(value);
  if (id) return { kind: "ref", id, fallback: parseColor(value.slice(value.indexOf(")") + 1), current) };
  const color = parseColor(value, current);
  return color === null ? inherited : { kind: "color", color };
}

const oneOf = <T extends string>(value: string, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);

const DECLARATIONS: Readonly<Record<string, (style: Style, value: string, parent: Style) => void>> = {
  fill: (s, v, p) => { s.fill = parsePaint(v, s.color, p.fill); },
  stroke: (s, v, p) => { s.stroke = parsePaint(v, s.color, p.stroke); },
  "stroke-width": (s, v, p) => { s.strokeWidth = Math.max(0, numberOr(v, p.strokeWidth)); },
  "stroke-linecap": (s, v, p) => { s.lineCap = oneOf(v, ["butt", "round", "square"], p.lineCap); },
  "stroke-linejoin": (s, v, p) => { s.lineJoin = oneOf(v, ["miter", "round", "bevel"], p.lineJoin); },
  "stroke-miterlimit": (s, v, p) => { s.miterLimit = Math.max(1, numberOr(v, p.miterLimit)); },
  "stroke-dasharray": (s, v) => { s.dash = numbers(v).every((n) => n >= 0) ? numbers(v).slice(0, 16) : []; },
  "stroke-dashoffset": (s, v, p) => { s.dashOffset = numberOr(v, p.dashOffset); },
  "fill-opacity": (s, v, p) => { s.fillOpacity = Math.min(1, Math.max(0, fraction(v, p.fillOpacity))); },
  "stroke-opacity": (s, v, p) => { s.strokeOpacity = Math.min(1, Math.max(0, fraction(v, p.strokeOpacity))); },
  "fill-rule": (s, v, p) => { s.fillRule = oneOf(v, ["nonzero", "evenodd"], p.fillRule); },
  "font-family": (s, v, p) => { s.fontFamily = /^[\w\s,'"-]{1,120}$/.test(v) ? v : p.fontFamily; },
  "font-size": (s, v, p) => { s.fontSize = Math.min(2000, Math.max(0, /(?:em|%)\s*$/.test(v) ? p.fontSize * fraction(v, 1) : numberOr(v, p.fontSize))); },
  "font-weight": (s, v, p) => { s.fontWeight = /^(?:[1-9]00|normal|bold)$/.test(v) ? v : p.fontWeight; },
  "font-style": (s, v) => { s.fontStyle = oneOf(v, ["normal", "italic", "oblique"], "normal"); },
  "letter-spacing": (s, v) => { s.letterSpacing = /em\s*$/.test(v) ? numberOr(v, 0) * s.fontSize : numberOr(v, 0); },
  "text-anchor": (s, v, p) => { s.anchor = oneOf(v, ["start", "middle", "end"], p.anchor); },
  "dominant-baseline": (s, v, p) => { s.baseline = BASELINES[v] ?? p.baseline; },
  visibility: (s, v) => { s.visible = v === "visible"; },
};

export function resolveStyle(parent: Style, attrs: Attrs): Style {
  const style = { ...parent };
  const color = attrs.get("color");
  if (color !== undefined) style.color = parseColor(color, parent.color) ?? parent.color;
  const size = attrs.get("font-size");
  if (size !== undefined) DECLARATIONS["font-size"]!(style, size, parent);
  for (const [name, value] of attrs) {
    if (name !== "font-size" && value !== "inherit" && Object.hasOwn(DECLARATIONS, name)) DECLARATIONS[name]!(style, value.trim(), parent);
  }
  return style;
}

export function inlineStyle(attrs: Attrs): Map<string, string> {
  const merged = new Map(attrs);
  merged.delete("style");
  for (const declaration of (attrs.get("style") ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon > 0) merged.set(declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).replace(/!important/i, "").trim());
  }
  return merged;
}
