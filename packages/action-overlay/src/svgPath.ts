// SVG path data (the `d` attribute) to polylines, for SVG annotations: the agent sends a path it wants drawn and the
// overlay traces it on like a stroke-dashoffset animation, then fills it. Pure math, no DOM, so it runs in tests.
//
// Supports every command (M L H V C S Q T A Z, absolute and relative), implicit repeats (extra coordinate pairs after
// M are line-tos), numbers in any SVG form ("-.5", "1e-3", "1.5.5" is 1.5 then .5), compact arc flags ("a1 1 0 00 1 1")
// and arcs by the SVG spec's endpoint-to-center conversion. Like a browser, it draws everything up to the first error.

import type { Point } from "./types";

export interface Subpath {
  points: Point[];
  /** Ended with Z: the last point joins the first. */
  closed: boolean;
}

export interface SvgPathOptions {
  /** Points per Bézier curve segment (C, S, Q, T). */
  curveSegments?: number;
  /** Points per quarter turn of an arc. */
  arcSegmentsPerQuarter?: number;
}

const COMMANDS = "MmLlHhVvCcSsQqTtAaZz";
const PARAMS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

class Scanner {
  i = 0;
  constructor(readonly s: string) {}

  skip(): void {
    while (this.i < this.s.length && /[\s,]/.test(this.s[this.i]!)) this.i++;
  }

  done(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }

  command(): string | null {
    this.skip();
    const c = this.s[this.i];
    if (c !== undefined && COMMANDS.includes(c)) {
      this.i++;
      return c;
    }
    return null;
  }

  /** Whether a number starts here (after separators). */
  numberAhead(): boolean {
    this.skip();
    return /[0-9.+-]/.test(this.s[this.i] ?? "");
  }

  number(): number | null {
    this.skip();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(this.s.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    const v = Number(m[0]);
    return Number.isFinite(v) ? v : null;
  }

  /** An arc flag: a single 0 or 1, which may run straight into the next number. */
  flag(): number | null {
    this.skip();
    const c = this.s[this.i];
    if (c !== "0" && c !== "1") return null;
    this.i++;
    return c === "1" ? 1 : 0;
  }
}

function bezierQuad(p0: Point, p1: Point, p2: Point, n: number, out: Point[]): void {
  for (let i = 1; i <= n; i++) {
    const u = i / n;
    const a = (1 - u) * (1 - u);
    const b = 2 * (1 - u) * u;
    const c = u * u;
    out.push({ x: a * p0.x + b * p1.x + c * p2.x, y: a * p0.y + b * p1.y + c * p2.y });
  }
}

function bezierCubic(p0: Point, p1: Point, p2: Point, p3: Point, n: number, out: Point[]): void {
  for (let i = 1; i <= n; i++) {
    const u = i / n;
    const v = 1 - u;
    const a = v * v * v;
    const b = 3 * v * v * u;
    const c = 3 * v * u * u;
    const d = u * u * u;
    out.push({ x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y });
  }
}

/** The angle from vector u to vector v, signed, -π..π. */
function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
}

export interface ArcCenter {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Start angle and signed sweep, radians, in the ellipse's own (unrotated) frame. */
  theta: number;
  delta: number;
  phi: number;
}

/** The SVG spec's endpoint-to-center conversion (implementation notes F.6.5 and F.6.6): radii too small to reach are
 * scaled up. Null when the arc is a straight line (a zero radius, or the same start and end). */
export function arcToCenter(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angleDeg: number,
  largeArc: number,
  sweep: number,
  x2: number,
  y2: number,
): ArcCenter | null {
  if (x1 === x2 && y1 === y2) return null;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return null;
  const phi = ((angleDeg % 360) * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const k = Math.sqrt(lambda);
    rx *= k;
    ry *= k;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (largeArc !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta = vectorAngle(1, 0, ux, uy);
  let delta = vectorAngle(ux, uy, vx, vy);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  return { cx, cy, rx, ry, theta, delta, phi };
}

/** A point on an arc at angle `t` (in its own frame). */
export function arcPoint(a: ArcCenter, t: number): Point {
  const cos = Math.cos(a.phi);
  const sin = Math.sin(a.phi);
  const ex = a.rx * Math.cos(t);
  const ey = a.ry * Math.sin(t);
  return { x: cos * ex - sin * ey + a.cx, y: sin * ex + cos * ey + a.cy };
}

/** Parses SVG path data into polylines, one per subpath. Never throws: malformed data ends the parse where it goes
 * wrong, keeping what came before. */
export function parseSvgPath(d: string, opts: SvgPathOptions = {}): Subpath[] {
  const curveN = Math.max(2, Math.round(opts.curveSegments ?? 16));
  const quarterN = Math.max(1, Math.round(opts.arcSegmentsPerQuarter ?? 6));
  const sc = new Scanner(typeof d === "string" ? d : "");
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let cur: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  /** The last curve's second control point (for S) or control point (for T), with the kind of curve it came from. */
  let lastControl: { p: Point; kind: "cubic" | "quad" } | null = null;

  const ensure = (): Subpath => {
    if (!current) {
      current = { points: [{ ...cur }], closed: false };
      subpaths.push(current);
    }
    return current;
  };

  let cmd: string | null = null;
  try {
    while (!sc.done()) {
      const next = sc.command();
      if (next) cmd = next;
      else if (!cmd || cmd === "Z" || cmd === "z" || !sc.numberAhead()) break; // garbage, or numbers with no command
      const c: string = cmd!;
      const upper = c.toUpperCase();
      const rel: boolean = c !== upper;

      if (upper === "Z") {
        if (current) {
          (current as Subpath).closed = true;
          const pts = (current as Subpath).points;
          const first = pts[0]!;
          const last = pts[pts.length - 1]!;
          if (pts.length > 1 && (first.x !== last.x || first.y !== last.y)) pts.push({ ...first });
        }
        current = null;
        cur = { ...start };
        lastControl = null;
        continue;
      }

      // Read this command's parameters (arcs read their flags specially).
      const n = PARAMS[upper]!;
      const v: number[] = [];
      for (let k = 0; k < n; k++) {
        const x = upper === "A" && (k === 3 || k === 4) ? sc.flag() : sc.number();
        if (x === null) throw new Error("bad number");
        v.push(x);
      }
      const ox = rel ? cur.x : 0;
      const oy = rel ? cur.y : 0;

      switch (upper) {
        case "M": {
          cur = { x: ox + v[0]!, y: oy + v[1]! };
          start = { ...cur };
          current = { points: [{ ...cur }], closed: false };
          subpaths.push(current);
          lastControl = null;
          // Further coordinate pairs are implicit line-tos.
          cmd = rel ? "l" : "L";
          continue;
        }
        case "L":
        case "H":
        case "V": {
          const to =
            upper === "L"
              ? { x: ox + v[0]!, y: oy + v[1]! }
              : upper === "H"
                ? { x: (rel ? cur.x : 0) + v[0]!, y: cur.y }
                : { x: cur.x, y: (rel ? cur.y : 0) + v[0]! };
          ensure().points.push(to);
          cur = to;
          lastControl = null;
          break;
        }
        case "C":
        case "S": {
          let c1: Point;
          let c2: Point;
          let to: Point;
          if (upper === "C") {
            c1 = { x: ox + v[0]!, y: oy + v[1]! };
            c2 = { x: ox + v[2]!, y: oy + v[3]! };
            to = { x: ox + v[4]!, y: oy + v[5]! };
          } else {
            c1 = lastControl?.kind === "cubic" ? { x: 2 * cur.x - lastControl.p.x, y: 2 * cur.y - lastControl.p.y } : { ...cur };
            c2 = { x: ox + v[0]!, y: oy + v[1]! };
            to = { x: ox + v[2]!, y: oy + v[3]! };
          }
          bezierCubic(cur, c1, c2, to, curveN, ensure().points);
          cur = to;
          lastControl = { p: c2, kind: "cubic" };
          break;
        }
        case "Q":
        case "T": {
          let c1: Point;
          let to: Point;
          if (upper === "Q") {
            c1 = { x: ox + v[0]!, y: oy + v[1]! };
            to = { x: ox + v[2]!, y: oy + v[3]! };
          } else {
            c1 = lastControl?.kind === "quad" ? { x: 2 * cur.x - lastControl.p.x, y: 2 * cur.y - lastControl.p.y } : { ...cur };
            to = { x: ox + v[0]!, y: oy + v[1]! };
          }
          bezierQuad(cur, c1, to, curveN, ensure().points);
          cur = to;
          lastControl = { p: c1, kind: "quad" };
          break;
        }
        case "A": {
          const to = { x: ox + v[5]!, y: oy + v[6]! };
          const arc = arcToCenter(cur.x, cur.y, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, to.x, to.y);
          const pts = ensure().points;
          if (!arc) {
            if (to.x !== cur.x || to.y !== cur.y) pts.push(to);
          } else {
            const steps = Math.max(2, Math.ceil((Math.abs(arc.delta) / (Math.PI / 2)) * quarterN));
            for (let k = 1; k < steps; k++) pts.push(arcPoint(arc, arc.theta + (arc.delta * k) / steps));
            pts.push(to); // exactly the endpoint, whatever the rounding
          }
          cur = to;
          lastControl = null;
          break;
        }
      }
    }
  } catch {
    // Keep what parsed before the error, as SVG renderers do.
  }
  return subpaths.filter((s) => s.points.length > 1);
}

/** Whether `p` is inside the polygon `poly` (even-odd). */
export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Groups subpaths into fillable shapes with holes, by nesting (even-odd, like fill-rule evenodd): a subpath inside an
 * even number of others is an outline, one inside an odd number is a hole in the innermost outline round it. Returns
 * indices into `polys`. */
export function nestSubpaths(polys: readonly (readonly Point[])[]): { outer: number; holes: number[] }[] {
  const depth = polys.map((p, i) => {
    const probe = p[0];
    if (!probe) return 0;
    return polys.reduce((n, q, j) => (j !== i && q.length > 2 && pointInPolygon(probe, q) ? n + 1 : n), 0);
  });
  const shapes = new Map<number, number[]>();
  polys.forEach((_, i) => {
    if (depth[i]! % 2 === 0) shapes.set(i, []);
  });
  polys.forEach((p, i) => {
    if (depth[i]! % 2 === 0 || !p[0]) return;
    // The innermost outline containing it: the containing outline with the greatest depth.
    let best = -1;
    for (const outer of shapes.keys()) {
      if (pointInPolygon(p[0], polys[outer]!) && (best < 0 || depth[outer]! > depth[best]!)) best = outer;
    }
    if (best >= 0) shapes.get(best)!.push(i);
  });
  return [...shapes].map(([outer, holes]) => ({ outer, holes }));
}
