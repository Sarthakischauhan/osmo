import { parseSvgPath, type Subpath } from "../svgPath";
import type { Point } from "../types";
import { length, numbers, type Attrs, type ViewBox } from "./values";

export const SHAPE_TAGS = ["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"] as const;
export type ShapeTag = (typeof SHAPE_TAGS)[number];

export const GEOMETRY_ATTRIBUTES: ReadonlySet<string> = new Set([
  "d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "x1", "y1", "x2", "y2", "points",
]);

const CURVES = { curveSegments: 24, arcSegmentsPerQuarter: 14 } as const;
const ELLIPSE_SEGMENTS = 64;

function ellipse(cx: number, cy: number, rx: number, ry: number): Subpath[] {
  if (!(rx > 0 && ry > 0)) return [];
  const points = Array.from({ length: ELLIPSE_SEGMENTS + 1 }, (_, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / ELLIPSE_SEGMENTS;
    return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });
  return [{ points, closed: true }];
}

function roundedRect(x: number, y: number, w: number, h: number, rx: number, ry: number): Subpath[] {
  if (!(w > 0 && h > 0)) return [];
  if (!(rx > 0 && ry > 0)) return [{ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }], closed: true }];
  const corner = (dx: number, dy: number) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
  const d = `M${x + rx} ${y}h${w - 2 * rx}${corner(rx, ry)}v${h - 2 * ry}${corner(-rx, ry)}h${2 * rx - w}${corner(-rx, -ry)}v${2 * ry - h}${corner(rx, -ry)}z`;
  return parseSvgPath(d, CURVES);
}

function polyline(text: string | undefined, closed: boolean): Subpath[] {
  const values = numbers(text);
  const points: Point[] = [];
  for (let i = 0; i + 1 < values.length; i += 2) points.push({ x: values[i]!, y: values[i + 1]! });
  if (points.length < 2) return [];
  if (closed) points.push({ ...points[0]! });
  return [{ points, closed }];
}

export function outline(tag: ShapeTag, attrs: Attrs, viewBox: ViewBox): Subpath[] {
  const [, , w, h] = viewBox;
  const diagonal = Math.hypot(w, h) / Math.SQRT2;
  const across = (name: string) => length(attrs.get(name), w);
  const down = (name: string) => length(attrs.get(name), h);
  switch (tag) {
    case "path":
      return parseSvgPath(attrs.get("d") ?? "", CURVES);
    case "rect": {
      const width = across("width");
      const height = down("height");
      const rx = length(attrs.get("rx"), w, down("ry"));
      const ry = length(attrs.get("ry"), h, rx);
      return roundedRect(across("x"), down("y"), width, height, Math.min(rx, width / 2), Math.min(ry, height / 2));
    }
    case "circle": {
      const r = length(attrs.get("r"), diagonal);
      return ellipse(across("cx"), down("cy"), r, r);
    }
    case "ellipse": {
      const rx = length(attrs.get("rx"), w, down("ry"));
      return ellipse(across("cx"), down("cy"), rx, length(attrs.get("ry"), h, rx));
    }
    case "line":
      return [{ points: [{ x: across("x1"), y: down("y1") }, { x: across("x2"), y: down("y2") }], closed: false }];
    case "polyline":
      return polyline(attrs.get("points"), false);
    case "polygon":
      return polyline(attrs.get("points"), true);
  }
}
