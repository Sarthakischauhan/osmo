// Where everything in a diagram annotation goes, and when it appears. Pure math in CSS px, no three.js: the scene
// (scene/diagram.ts) only draws what this returns.
//
// A layered ("Sugiyama") layout, small and readable rather than optimal:
//   1. Edges that close a cycle (back edges, found by a depth-first search) are set aside, so the rest is acyclic.
//   2. Layers by longest path from the sources; a source that only feeds a deep node moves next to it.
//   3. Edges spanning more than one layer get a chain of invisible dummy slots, so they route between nodes.
//   4. A few barycenter sweeps order each layer to cut crossings (the ordering with the fewest crossings wins).
//   5. Within a layer, nodes are pulled level with their neighbors without overlapping, so chains run straight.
//   6. Edges are smooth cubics from port to port (the side facing the next layer); back edges leave forward, loop
//      round the outside of the diagram on a lane and come back in, so they never cut through a node.
//   7. The whole drawing is scaled down to fit the target rect if it must, and centered.
//
// Layout runs in "main" (the layer axis) and "cross" coordinates; `direction` maps them to x/y at the end.

import type { Accent, DiagramEdge, DiagramNode, Point } from "./types";
import { cubic, partial, polylineLength, quadratic } from "./vector";

export type NodeShape = "box" | "pill" | "diamond" | "circle";

/** A rectangle in CSS px (x, y is its top left). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Width of `text` in CSS px at `fontSize` (medium weight). The scene passes canvas measureText; tests a stub. */
export type Measure = (text: string, fontSize: number) => number;

export interface DiagramLayoutOptions {
  measure: Measure;
  /** Layers left to right (default) or top to bottom. */
  direction?: "right" | "down";
  reducedMotion?: boolean;
}

export interface LaidNode {
  id: string;
  label: string;
  /** The label wrapped to at most three lines. */
  lines: string[];
  shape: NodeShape;
  accent?: Accent;
  /** Top left and size, px. */
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  layer: number;
  /** Position within its layer, 0 first. */
  order: number;
  /** ms after the diagram's content starts drawing at which this node pops in. */
  revealAt: number;
}

export interface LaidEdge {
  /** Index into the edges passed in. */
  index: number;
  from: string;
  to: string;
  label?: string;
  /** From the source's boundary to the target's; the last point is the arrow's tip. */
  points: Point[];
  /** Closes a cycle: routed round the outside. */
  back: boolean;
  /** Center of the edge's label pill. */
  labelAt?: Point;
  /** Size of the label pill, px (already scaled). */
  labelSize?: { w: number; h: number };
  /** ms after the content starts at which the edge begins tracing, and how long the trace takes. */
  revealAt: number;
  traceMs: number;
}

export interface DiagramLayout {
  nodes: LaidNode[];
  edges: LaidEdge[];
  /** How much the natural layout was scaled down to fit (1 = not at all). */
  scale: number;
  /** Node label type size and line height, px, after scaling. */
  fontSize: number;
  lineHeight: number;
  edgeFontSize: number;
  /** What the drawing covers, px. */
  bounds: Box;
  /** How long one node's pop takes, ms. */
  popMs: number;
  /** When everything has finished drawing, ms after the content starts. */
  totalMs: number;
}

// Sizes at scale 1, px.
export const NODE_FONT_SIZE = 13;
export const EDGE_FONT_SIZE = 11;
const LINE_HEIGHT = 17;
const PAD_X = 14;
const PAD_Y = 10;
const MIN_W = 64;
const MIN_H = 38;
const MAX_LABEL_W = 150;
const MAX_LINES = 3;
const DUMMY_CROSS = 10;
const LANE_STEP = 16;
const LANE_CLEAR = 22;
const LABEL_PAD_X = 7;
const LABEL_H = 18;

const LAYER_GAP = { right: 64, down: 52 } as const;
const NODE_GAP = { right: 22, down: 30 } as const;

// ------------------------------------------------------------------------------------------------- labels and sizes

/** Greedy word wrap into at most `maxLines` lines no wider than `maxWidth`. A word too long for a line is broken by
 * characters; text left over after the last line is cut with an ellipsis. */
export function wrapLabel(text: string, maxWidth: number, measure: (s: string) => number, maxLines = MAX_LINES): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  const pushBroken = (word: string): string => {
    // Breaks a word wider than a line into line-sized pieces; returns the last piece (the line still open).
    let rest = word;
    while (measure(rest) > maxWidth && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n)) > maxWidth) n--;
      lines.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    return rest;
  };
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = measure(word) > maxWidth ? pushBroken(word) : word;
  }
  if (line) lines.push(line);
  if (lines.length === 0) return [""];
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`;
  while (last.length > 1 && measure(`${last}…`) > maxWidth) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/** A node's natural size (scale 1) for its wrapped label and shape. */
export function nodeSize(shape: NodeShape, lineWidths: readonly number[]): { w: number; h: number } {
  const tw = Math.max(0, ...lineWidths);
  const th = Math.max(1, lineWidths.length) * LINE_HEIGHT;
  switch (shape) {
    case "pill": {
      const h = Math.max(MIN_H, th + 2 * PAD_Y);
      return { w: Math.max(MIN_W + 8, tw + 2 * PAD_X + h * 0.35), h };
    }
    case "diamond": {
      // The label's box must fit inside the rhombus: w0/W + h0/H <= 1.
      const w0 = tw + 12;
      const h0 = th + 6;
      const H = Math.max(52, h0 * 2.2);
      return { w: Math.max(76, w0 / (1 - h0 / H)), h: H };
    }
    case "circle": {
      const d = Math.max(52, Math.hypot(tw, th) + 14);
      return { w: d, h: d };
    }
    default:
      return { w: Math.max(MIN_W, tw + 2 * PAD_X), h: Math.max(MIN_H, th + 2 * PAD_Y) };
  }
}

// ------------------------------------------------------------------------------------------------- shape boundaries

interface Shaped {
  shape: NodeShape;
  w: number;
  h: number;
}

/** How far the node's outline is from its center along x (`alongX`) or y, at lateral offset `o` from the center. */
export function boundaryExtent(n: Shaped, alongX: boolean, o: number): number {
  const halfMain = alongX ? n.w / 2 : n.h / 2;
  const halfLat = alongX ? n.h / 2 : n.w / 2;
  const a = Math.abs(o);
  switch (n.shape) {
    case "circle": {
      const r = n.w / 2;
      return Math.sqrt(Math.max(0, r * r - a * a));
    }
    case "diamond":
      return halfMain * Math.max(0, 1 - a / halfLat);
    case "pill": {
      const r = n.h / 2;
      const flat = Math.max(0, n.w / 2 - r);
      if (alongX) return flat + Math.sqrt(Math.max(0, r * r - a * a));
      return a <= flat ? n.h / 2 : Math.sqrt(Math.max(0, r * r - (a - flat) * (a - flat)));
    }
    default:
      return halfMain;
  }
}

/** How far from the center ports may spread along a side, so edges still meet the outline squarely. */
function portSpread(n: Shaped, alongX: boolean): number {
  const halfLat = alongX ? n.h / 2 : n.w / 2;
  switch (n.shape) {
    case "circle":
      return n.w * 0.25;
    case "diamond":
      return halfLat * 0.35;
    case "pill":
      return alongX ? n.h * 0.3 : Math.max(0, n.w / 2 - n.h / 2) + n.h * 0.15;
    default:
      return Math.max(0, halfLat - 8);
  }
}

// ------------------------------------------------------------------------------------------------- curves

/** A polyline with each interior corner rounded off by a quadratic of radius up to `radius`. */
export function roundCorners(points: readonly Point[], radius: number): Point[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const out: Point[] = [{ ...points[0]! }];
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    const lin = Math.hypot(b.x - a.x, b.y - a.y);
    const lout = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, lin / 2, lout / 2);
    if (r < 0.5) {
      out.push({ ...b });
      continue;
    }
    const p = { x: b.x - ((b.x - a.x) / lin) * r, y: b.y - ((b.y - a.y) / lin) * r };
    const q = { x: b.x + ((c.x - b.x) / lout) * r, y: b.y + ((c.y - b.y) / lout) * r };
    out.push(...quadratic(p, b, q, 6));
  }
  out.push({ ...points[points.length - 1]! });
  return out;
}

/** The polyline with its last `length` px cut off (the arrowhead covers that part). Never empties it. */
export function trimEnd(points: readonly Point[], length: number): Point[] {
  const total = polylineLength(points);
  if (points.length < 2 || total <= 0) return points.map((p) => ({ ...p }));
  const keep = Math.max(total * 0.2, total - length);
  return partial(points, keep / total);
}

/** Point halfway along a polyline, by length. */
export function midpoint(points: readonly Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  const half = partial(points, 0.5);
  return { ...half[half.length - 1]! };
}

// ------------------------------------------------------------------------------------------------- layout

interface Vertex {
  /** Index into the nodes passed in, or -1 for a dummy. */
  node: number;
  layer: number;
  /** Size along the layer axis and across it, px at scale 1. */
  main: number;
  cross: number;
  /** Center across the layer axis. */
  c: number;
  up: number[];
  down: number[];
}

interface Route {
  edge: number;
  from: number;
  to: number;
  back: boolean;
  /** Vertex chain: from, dummies..., to (forward edges only). */
  chain: number[];
}

/** Lays out a diagram in `target` (px). Never throws; edges naming a missing node, or a node itself, are skipped. */
export function layoutDiagram(nodes: readonly DiagramNode[], edges: readonly DiagramEdge[], target: Box, opts: DiagramLayoutOptions): DiagramLayout {
  const dir = opts.direction === "down" ? "down" : "right";
  const alongX = dir === "right";
  const measureLabel = (s: string): number => opts.measure(s, NODE_FONT_SIZE);
  const n = nodes.length;

  // Natural node sizes.
  const sized = nodes.map((node) => {
    const shape: NodeShape = node.shape ?? "box";
    const lines = wrapLabel(node.label, MAX_LABEL_W, measureLabel);
    const size = nodeSize(shape, lines.map(measureLabel));
    return { shape, lines, w: size.w, h: size.h };
  });

  // Valid edges.
  const index = new Map<string, number>();
  nodes.forEach((node, i) => {
    if (!index.has(node.id)) index.set(node.id, i);
  });
  const valid: { edge: number; from: number; to: number }[] = [];
  edges.forEach((e, i) => {
    const from = index.get(e.from);
    const to = index.get(e.to);
    if (from === undefined || to === undefined || from === to) return;
    valid.push({ edge: i, from, to });
  });

  // 1. Back edges by depth-first search, starting from the sources in input order.
  const out: number[][] = Array.from({ length: n }, () => []);
  const indeg = new Array<number>(n).fill(0);
  valid.forEach((e, k) => {
    out[e.from]!.push(k);
    indeg[e.to]!++;
  });
  const state = new Array<number>(n).fill(0);
  const back = new Array<boolean>(valid.length).fill(false);
  const visit = (v: number): void => {
    state[v] = 1;
    for (const k of out[v]!) {
      const w = valid[k]!.to;
      if (state[w] === 1) back[k] = true;
      else if (state[w] === 0) visit(w);
    }
    state[v] = 2;
  };
  for (let v = 0; v < n; v++) if (indeg[v] === 0 && state[v] === 0) visit(v);
  for (let v = 0; v < n; v++) if (state[v] === 0) visit(v);

  // 2. Longest-path layers over the forward edges (Kahn's order).
  const layer = new Array<number>(n).fill(0);
  const fwdIn = new Array<number>(n).fill(0);
  valid.forEach((e, k) => {
    if (!back[k]) fwdIn[e.to]!++;
  });
  const queue: number[] = [];
  for (let v = 0; v < n; v++) if (fwdIn[v] === 0) queue.push(v);
  const topo: number[] = [];
  const remaining = fwdIn.slice();
  while (queue.length) {
    const v = queue.shift()!;
    topo.push(v);
    for (const k of out[v]!) {
      if (back[k]) continue;
      const w = valid[k]!.to;
      layer[w] = Math.max(layer[w]!, layer[v]! + 1);
      if (--remaining[w]! === 0) queue.push(w);
    }
  }
  // A source that only feeds deeper nodes moves up next to the nearest of them.
  for (let v = 0; v < n; v++) {
    if (fwdIn[v] !== 0) continue;
    const next = out[v]!.filter((k) => !back[k]).map((k) => layer[valid[k]!.to]!);
    if (next.length) layer[v] = Math.max(layer[v]!, Math.min(...next) - 1);
  }
  const layerCount = n ? Math.max(...layer) + 1 : 0;

  // 3. Vertices, with dummy chains for long edges.
  const verts: Vertex[] = sized.map((s, i) => ({
    node: i,
    layer: layer[i]!,
    main: alongX ? s.w : s.h,
    cross: alongX ? s.h : s.w,
    c: 0,
    up: [],
    down: [],
  }));
  const routes: Route[] = valid.map((e, k) => {
    if (back[k]) return { edge: e.edge, from: e.from, to: e.to, back: true, chain: [e.from, e.to] };
    const chain = [e.from];
    for (let l = layer[e.from]! + 1; l < layer[e.to]!; l++) {
      verts.push({ node: -1, layer: l, main: 0, cross: DUMMY_CROSS, c: 0, up: [], down: [] });
      chain.push(verts.length - 1);
    }
    chain.push(e.to);
    for (let i = 1; i < chain.length; i++) {
      verts[chain[i - 1]!]!.down.push(chain[i]!);
      verts[chain[i]!]!.up.push(chain[i - 1]!);
    }
    return { edge: e.edge, from: e.from, to: e.to, back: false, chain };
  });

  // 4. Order within layers: barycenter sweeps, keeping the ordering with the fewest crossings.
  let layers: number[][] = Array.from({ length: layerCount }, () => []);
  // Initial order: real nodes in topological (then input) order, dummies as they were made.
  const seen = new Set<number>();
  for (const v of [...topo, ...nodes.map((_, i) => i)]) {
    if (seen.has(v)) continue;
    seen.add(v);
    layers[verts[v]!.layer]!.push(v);
  }
  for (let v = n; v < verts.length; v++) layers[verts[v]!.layer]!.push(v);

  const pos = new Map<number, number>();
  const index_ = (ls: number[][]): void => ls.forEach((ids) => ids.forEach((v, i) => pos.set(v, i)));
  const crossings = (ls: number[][]): number => {
    index_(ls);
    let total = 0;
    for (let l = 0; l + 1 < ls.length; l++) {
      const segs: [number, number][] = [];
      for (const u of ls[l]!) for (const w of verts[u]!.down) segs.push([pos.get(u)!, pos.get(w)!]);
      for (let i = 0; i < segs.length; i++)
        for (let j = i + 1; j < segs.length; j++) if ((segs[i]![0] - segs[j]![0]) * (segs[i]![1] - segs[j]![1]) < 0) total++;
    }
    return total;
  };
  let best = layers.map((ids) => ids.slice());
  let bestCrossings = crossings(best);
  for (let iter = 0; iter < 8 && bestCrossings > 0; iter++) {
    const downward = iter % 2 === 0;
    index_(layers);
    const order = downward ? layers.map((_, l) => l) : layers.map((_, l) => layers.length - 1 - l);
    for (const l of order.slice(1)) {
      const ids = layers[l]!;
      const key = new Map<number, number>();
      ids.forEach((v, i) => {
        const nb = downward ? verts[v]!.up : verts[v]!.down;
        key.set(v, nb.length ? nb.reduce((s, w) => s + pos.get(w)!, 0) / nb.length : i);
      });
      layers[l] = ids
        .map((v, i) => ({ v, i }))
        .sort((a, b) => key.get(a.v)! - key.get(b.v)! || a.i - b.i)
        .map((e) => e.v);
      layers[l]!.forEach((v, i) => pos.set(v, i));
    }
    const c = crossings(layers);
    if (c < bestCrossings) {
      bestCrossings = c;
      best = layers.map((ids) => ids.slice());
    }
  }
  layers = best;
  index_(layers);

  // 5. Cross positions: stacked, then pulled level with neighbors (down and up passes) without overlapping.
  const gapBetween = (a: Vertex, b: Vertex): number => (a.node < 0 || b.node < 0 ? 10 : NODE_GAP[dir]);
  for (const ids of layers) {
    let run = 0;
    ids.forEach((v, i) => {
      const vx = verts[v]!;
      if (i > 0) run += gapBetween(verts[ids[i - 1]!]!, vx);
      vx.c = run + vx.cross / 2;
      run += vx.cross;
    });
    const shift = run / 2;
    for (const v of ids) verts[v]!.c -= shift;
  }
  const settle = (ids: number[], desired: number[]): void => {
    const q: number[] = [];
    ids.forEach((v, i) => {
      const vx = verts[v]!;
      if (i === 0) q.push(desired[0]!);
      else {
        const pv = verts[ids[i - 1]!]!;
        q.push(Math.max(desired[i]!, q[i - 1]! + pv.cross / 2 + gapBetween(pv, vx) + vx.cross / 2));
      }
    });
    const drift = q.reduce((s, x, i) => s + x - desired[i]!, 0) / Math.max(1, q.length);
    ids.forEach((v, i) => (verts[v]!.c = q[i]! - drift));
  };
  for (let pass = 0; pass < 4; pass++) {
    const downward = pass % 2 === 0;
    const order = downward ? layers.map((_, l) => l).slice(1) : layers.map((_, l) => layers.length - 1 - l).slice(1);
    for (const l of order) {
      const ids = layers[l]!;
      const desired = ids.map((v) => {
        const nb = downward ? verts[v]!.up : verts[v]!.down;
        return nb.length ? nb.reduce((s, w) => s + verts[w]!.c, 0) / nb.length : verts[v]!.c;
      });
      settle(ids, desired);
    }
  }

  // Layer columns along the main axis. A gap that a labeled edge's first stretch crosses is widened for the label.
  const colMain = layers.map((ids) => Math.max(0, ...ids.map((v) => verts[v]!.main)));
  const gaps = Array.from({ length: Math.max(0, layerCount - 1) }, () => LAYER_GAP[dir] as number);
  const edgeLabelSize = (label: string): { w: number; h: number } => ({
    w: opts.measure(label, EDGE_FONT_SIZE) + LABEL_PAD_X * 2,
    h: LABEL_H,
  });
  for (const r of routes) {
    const label = edges[r.edge]!.label;
    if (!label || r.back) continue;
    const l = layer[r.from]!;
    const size = edgeLabelSize(label);
    const need = (alongX ? size.w : size.h) + 28;
    if (l < gaps.length) gaps[l] = Math.max(gaps[l]!, need);
  }
  const hasBack = routes.some((r) => r.back);
  const endMargin = hasBack ? 26 : 0;
  const colStart: number[] = [];
  let run = endMargin;
  colMain.forEach((m, l) => {
    colStart.push(run);
    run += m + (gaps[l] ?? 0);
  });
  const colEnd = colStart.map((s, l) => s + colMain[l]!);
  const mainCenter = (v: Vertex): number => colStart[v.layer]! + colMain[v.layer]! / 2;

  // Cross extent of the nodes, for back-edge lanes.
  let crossMin = Infinity;
  let crossMax = -Infinity;
  for (const v of verts) {
    crossMin = Math.min(crossMin, v.c - v.cross / 2);
    crossMax = Math.max(crossMax, v.c + v.cross / 2);
  }
  if (!Number.isFinite(crossMin)) {
    crossMin = 0;
    crossMax = 0;
  }
  const crossMid = (crossMin + crossMax) / 2;

  // Back edges: which side of the diagram each loops round, and its lane (shorter spans run on inner lanes).
  const backSide = new Map<number, -1 | 1>();
  const lane = new Map<number, number>();
  const backs = routes.map((r, k) => ({ r, k })).filter((e) => e.r.back);
  for (const { r, k } of backs) backSide.set(k, (verts[r.from]!.c + verts[r.to]!.c) / 2 <= crossMid ? -1 : 1);
  for (const side of [-1, 1] as const) {
    backs
      .filter((e) => backSide.get(e.k) === side)
      .sort((a, b) => Math.abs(layer[a.r.from]! - layer[a.r.to]!) - Math.abs(layer[b.r.from]! - layer[b.r.to]!))
      .forEach((e, i) => lane.set(e.k, i));
  }

  // Ports: each node's outgoing edges leave its far side and incoming edges enter its near side, spread along it in
  // the order of where their other end lies, so neighboring edges do not cross at the node.
  const outPorts = new Map<number, number>(); // route index -> lateral offset at the source
  const inPorts = new Map<number, number>(); // route index -> lateral offset at the target
  const towards = (k: number, end: "from" | "to"): number => {
    const r = routes[k]!;
    if (r.back) return backSide.get(k)! * 1e6 + (end === "from" ? -1 : 1) * (lane.get(k) ?? 0);
    const neighbor = end === "from" ? r.chain[1]! : r.chain[r.chain.length - 2]!;
    return verts[neighbor]!.c;
  };
  for (let v = 0; v < n; v++) {
    const s = sized[v]!;
    const spread = portSpread(s, alongX);
    const assign = (ks: number[], end: "from" | "to", into: Map<number, number>): void => {
      const sorted = ks.slice().sort((a, b) => towards(a, end) - towards(b, end) || a - b);
      const step = sorted.length > 1 ? Math.min(12, (2 * spread) / (sorted.length - 1)) : 0;
      sorted.forEach((k, i) => into.set(k, (i - (sorted.length - 1) / 2) * step));
    };
    assign(routes.map((r, k) => (r.from === v ? k : -1)).filter((k) => k >= 0), "from", outPorts);
    assign(routes.map((r, k) => (r.to === v ? k : -1)).filter((k) => k >= 0), "to", inPorts);
  }

  // 6. Edge paths in (main, cross).
  type MC = { m: number; c: number };
  const curveBetween = (a: MC, b: MC): MC[] => {
    const dm = b.m - a.m;
    return cubic({ x: a.m, y: a.c }, { x: a.m + dm / 2, y: a.c }, { x: b.m - dm / 2, y: b.c }, { x: b.m, y: b.c }, 20).map((p) => ({ m: p.x, c: p.y }));
  };
  const exitPoint = (v: number, k: number): MC => {
    const o = outPorts.get(k) ?? 0;
    const vx = verts[v]!;
    return { m: mainCenter(vx) + boundaryExtent(sized[v]!, alongX, o) + 1, c: vx.c + o };
  };
  const entryPoint = (v: number, k: number): MC => {
    const o = inPorts.get(k) ?? 0;
    const vx = verts[v]!;
    return { m: mainCenter(vx) - boundaryExtent(sized[v]!, alongX, o) - 1, c: vx.c + o };
  };
  const paths: { pts: MC[]; labelAt?: MC }[] = routes.map((r, k) => {
    const start = exitPoint(r.from, k);
    const end = entryPoint(r.to, k);
    if (r.back) {
      const side = backSide.get(k)!;
      const ln = lane.get(k) ?? 0;
      const laneC = side < 0 ? crossMin - LANE_CLEAR - ln * LANE_STEP : crossMax + LANE_CLEAR + ln * LANE_STEP;
      const fromLayer = verts[r.from]!.layer;
      const toLayer = verts[r.to]!.layer;
      // Drop lines run in the gap after the source's column and before the target's, never inside a column.
      const room = (l: number, after: boolean): number => {
        const g = after ? (l < gaps.length ? gaps[l]! : endMargin) : l > 0 ? gaps[l - 1]! : endMargin;
        return Math.max(6, Math.min(12 + ln * 6, g / 2 - 4));
      };
      const outM = colEnd[fromLayer]! + room(fromLayer, true);
      const inM = colStart[toLayer]! - room(toLayer, false);
      const corners: MC[] = [start, { m: outM, c: start.c }, { m: outM, c: laneC }, { m: inM, c: laneC }, { m: inM, c: end.c }, end];
      const rounded = roundCorners(
        corners.map((p) => ({ x: p.m, y: p.c })),
        12,
      ).map((p) => ({ m: p.x, c: p.y }));
      return { pts: rounded, labelAt: { m: (outM + inM) / 2, c: laneC } };
    }
    // Straight out of the source's column, then through each dummy slot (curving into its column and running straight
    // across it), and straight into the target from the edge of its column. Curves only ever bend in the gaps between
    // columns, so they cannot clip a wider neighbor of either end.
    const pts: MC[] = [start];
    let firstStretch: MC[] | undefined;
    let at = start;
    const lineTo = (b: MC): void => {
      if (Math.abs(b.m - at.m) > 1e-6 || Math.abs(b.c - at.c) > 1e-6) pts.push(b);
      at = b;
    };
    const curveTo = (b: MC): void => {
      const seg = curveBetween(at, b);
      if (!firstStretch) firstStretch = seg;
      pts.push(...seg.slice(1));
      at = b;
    };
    lineTo({ m: Math.max(start.m, colEnd[verts[r.from]!.layer]!), c: start.c });
    for (const d of r.chain.slice(1, -1)) {
      const vx = verts[d]!;
      curveTo({ m: colStart[vx.layer]!, c: vx.c });
      lineTo({ m: colEnd[vx.layer]!, c: vx.c });
    }
    curveTo({ m: Math.min(end.m, colStart[verts[r.to]!.layer]!), c: end.c });
    lineTo(end);
    const mid = midpoint((firstStretch ?? pts).map((p) => ({ x: p.m, y: p.c })));
    return { pts, labelAt: { m: mid.x, c: mid.y } };
  });

  // 7. Fit: natural bounds (nodes, edges, labels), scaled down into the target and centered.
  const toXY = (p: MC): Point => (alongX ? { x: p.m, y: p.c } : { x: p.c, y: p.m });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (x0: number, y0: number, x1: number, y1: number): void => {
    minX = Math.min(minX, x0);
    minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1);
    maxY = Math.max(maxY, y1);
  };
  const natural = sized.map((s, i) => {
    const c = toXY({ m: mainCenter(verts[i]!), c: verts[i]!.c });
    grow(c.x - s.w / 2, c.y - s.h / 2, c.x + s.w / 2, c.y + s.h / 2);
    return c;
  });
  const naturalEdges = paths.map((p) => ({ pts: p.pts.map(toXY), labelAt: p.labelAt ? toXY(p.labelAt) : undefined }));
  naturalEdges.forEach((e, k) => {
    for (const p of e.pts) grow(p.x, p.y, p.x, p.y);
    const label = edges[routes[k]!.edge]!.label;
    if (label && e.labelAt) {
      const s = edgeLabelSize(label);
      grow(e.labelAt.x - s.w / 2, e.labelAt.y - s.h / 2, e.labelAt.x + s.w / 2, e.labelAt.y + s.h / 2);
    }
  });
  if (!Number.isFinite(minX)) {
    minX = minY = 0;
    maxX = maxY = 1;
  }
  const natW = Math.max(1, maxX - minX);
  const natH = Math.max(1, maxY - minY);
  const tw = Math.max(1, target.w);
  const th = Math.max(1, target.h);
  const scale = Math.min(1, tw / natW, th / natH);
  const ox = target.x + (tw - natW * scale) / 2 - minX * scale;
  const oy = target.y + (th - natH * scale) / 2 - minY * scale;
  const place = (p: Point): Point => ({ x: ox + p.x * scale, y: oy + p.y * scale });

  // Timing: nodes in layer order, then order within the layer; each edge once both its ends are in.
  const reduced = !!opts.reducedMotion;
  const stagger = reduced ? 60 : Math.min(180, Math.max(90, 2600 / Math.max(1, n)));
  const popMs = reduced ? 160 : 380;
  const sequence = layers.flat().filter((v) => v < n);
  const revealAt = new Array<number>(n).fill(0);
  sequence.forEach((v, i) => (revealAt[v] = i * stagger));

  const laidNodes: LaidNode[] = sized.map((s, i) => {
    const c = place(natural[i]!);
    const w = s.w * scale;
    const h = s.h * scale;
    const node = nodes[i]!;
    const laid: LaidNode = {
      id: node.id,
      label: node.label,
      lines: s.lines,
      shape: s.shape,
      x: c.x - w / 2,
      y: c.y - h / 2,
      w,
      h,
      cx: c.x,
      cy: c.y,
      layer: layer[i]!,
      order: pos.get(i) ?? 0,
      revealAt: revealAt[i]!,
    };
    if (node.accent) laid.accent = node.accent;
    return laid;
  });

  const laidEdges: LaidEdge[] = routes.map((r, k) => {
    const e = edges[r.edge]!;
    const points = naturalEdges[k]!.pts.map(place);
    const len = polylineLength(points);
    const traceMs = reduced ? 160 : Math.round(Math.min(560, Math.max(240, 160 + len * 0.8)));
    const laid: LaidEdge = {
      index: r.edge,
      from: e.from,
      to: e.to,
      points,
      back: r.back,
      revealAt: Math.max(revealAt[r.from]!, revealAt[r.to]!) + Math.round(popMs * 0.55),
      traceMs,
    };
    if (e.label) {
      laid.label = e.label;
      const s = edgeLabelSize(e.label);
      laid.labelSize = { w: s.w * scale, h: s.h * scale };
      const at = naturalEdges[k]!.labelAt;
      if (at) laid.labelAt = place(at);
    }
    return laid;
  });

  const totalMs = Math.max(
    0,
    ...laidNodes.map((nd) => nd.revealAt + popMs),
    ...laidEdges.map((ed) => ed.revealAt + ed.traceMs + (ed.label ? 200 : 0)),
  );

  return {
    nodes: laidNodes,
    edges: laidEdges,
    scale,
    fontSize: NODE_FONT_SIZE * scale,
    lineHeight: LINE_HEIGHT * scale,
    edgeFontSize: EDGE_FONT_SIZE * scale,
    bounds: { x: ox + minX * scale, y: oy + minY * scale, w: natW * scale, h: natH * scale },
    popMs,
    totalMs,
  };
}
