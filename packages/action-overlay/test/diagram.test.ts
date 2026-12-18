import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  boundaryExtent,
  layoutDiagram,
  midpoint,
  nodeSize,
  roundCorners,
  trimEnd,
  wrapLabel,
  type Box,
  type DiagramLayout,
  type LaidNode,
} from "../src/diagram";
import { DiagramEffect } from "../src/scene/diagram";
import { cameraDistance, FOV_DEGREES, type Stage } from "../src/scene/stage";
import { THEMES } from "../src/theme";
import { ANNOTATION_FADE_MS, ANNOTATION_HOLD_MS } from "../src/timeline";
import type { Annotation, DiagramEdge, DiagramNode, Point } from "../src/types";
import { polylineLength } from "../src/vector";

// There is no browser here: a 2D canvas that draws nothing and measures 6.5 px a character is enough to build the
// scene, and three's geometry, lines and math all run in node.
function stubContext(): unknown {
  return new Proxy({} as Record<string | symbol, unknown>, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === "measureText") return (s: string) => ({ width: String(s).length * 6.5 });
      if (typeof p === "string" && p.startsWith("create")) return () => ({ addColorStop() {} });
      return () => {};
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
}
vi.stubGlobal(
  "OffscreenCanvas",
  class {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext(): unknown {
      return stubContext();
    }
  },
);

// A stand-in for canvas text measurement: proportional to length and size.
const measure = (text: string, size: number): number => text.length * size * 0.55;
const target: Box = { x: 100, y: 80, w: 900, h: 520 };

const nodesOf = (...ids: string[]): DiagramNode[] => ids.map((id) => ({ id, label: id }));
const edge = (from: string, to: string, label?: string): DiagramEdge => (label ? { from, to, label } : { from, to });
const byId = (l: DiagramLayout, id: string): LaidNode => l.nodes.find((n) => n.id === id)!;

function overlaps(a: LaidNode, b: LaidNode, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

function inside(p: Point, n: LaidNode, shrink: number): boolean {
  return p.x > n.x + shrink && p.x < n.x + n.w - shrink && p.y > n.y + shrink && p.y < n.y + n.h - shrink;
}

/** A small seeded PRNG so the random graphs are the same every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomGraph(seed: number, n: number, m: number, acyclic: boolean): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const r = rng(seed);
  const shapes = ["box", "pill", "diamond", "circle"] as const;
  const nodes: DiagramNode[] = Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    label: ["Fetch", "Parse the response", "Check auth", "Retry with backoff", "Done", "Ask the user"][i % 6]!,
    shape: shapes[Math.floor(r() * 4)]!,
  }));
  const edges: DiagramEdge[] = [];
  for (let k = 0; k < m; k++) {
    let a = Math.floor(r() * n);
    let b = Math.floor(r() * n);
    if (a === b) continue;
    if (acyclic && a > b) [a, b] = [b, a];
    edges.push(edge(`n${a}`, `n${b}`, r() < 0.2 ? "yes" : undefined));
  }
  return { nodes, edges };
}

// The checks collect problems and assert once: thousands of separate expects are slow.
function expectNoOverlaps(l: DiagramLayout): void {
  const bad: string[] = [];
  for (let i = 0; i < l.nodes.length; i++)
    for (let j = i + 1; j < l.nodes.length; j++) if (overlaps(l.nodes[i]!, l.nodes[j]!)) bad.push(`${l.nodes[i]!.id} / ${l.nodes[j]!.id}`);
  expect(bad).toEqual([]);
}

function expectFits(l: DiagramLayout, box: Box): void {
  const eps = 0.5;
  const out = (x: number, y: number): boolean => x < box.x - eps || y < box.y - eps || x > box.x + box.w + eps || y > box.y + box.h + eps;
  const bad: string[] = [];
  for (const n of l.nodes) if (out(n.x, n.y) || out(n.x + n.w, n.y + n.h)) bad.push(n.id);
  for (const e of l.edges) if (e.points.some((p) => out(p.x, p.y))) bad.push(`${e.from}->${e.to}`);
  expect(bad).toEqual([]);
}

/** No edge runs through a node other than at its own two ends. */
function expectEdgesClearNodes(l: DiagramLayout): void {
  const bad: string[] = [];
  for (const e of l.edges) {
    for (const n of l.nodes) {
      const own = n.id === e.from || n.id === e.to;
      const pts = own ? e.points.slice(2, -2) : e.points;
      if (pts.some((p) => inside(p, n, own ? 3 : 1))) bad.push(`${e.from}->${e.to} through ${n.id}`);
    }
  }
  expect(bad).toEqual([]);
}

function expectLabelsClearNodes(l: DiagramLayout): void {
  const bad: string[] = [];
  for (const e of l.edges) {
    if (!e.labelAt || !e.labelSize) continue;
    const box = { x: e.labelAt.x - e.labelSize.w / 2, y: e.labelAt.y - e.labelSize.h / 2, w: e.labelSize.w, h: e.labelSize.h };
    for (const n of l.nodes) if (overlaps(n, box as LaidNode)) bad.push(`${e.from}->${e.to} label on ${n.id}`);
  }
  expect(bad).toEqual([]);
}

describe("wrapLabel", () => {
  const m = (s: string): number => s.length * 7;

  it("keeps a short label on one line", () => {
    expect(wrapLabel("Send it", 100, m)).toEqual(["Send it"]);
  });

  it("wraps at word boundaries within the width", () => {
    const lines = wrapLabel("Check the user's calendar for free time", 100, m, 6);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(m(line)).toBeLessThanOrEqual(100);
    expect(lines.join(" ")).toBe("Check the user's calendar for free time");
  });

  it("breaks a word too long for a line", () => {
    const lines = wrapLabel("Supercalifragilisticexpialidocious", 70, m, 6);
    for (const line of lines) expect(m(line)).toBeLessThanOrEqual(70);
    expect(lines.join("")).toBe("Supercalifragilisticexpialidocious");
  });

  it("stops at three lines with an ellipsis", () => {
    const lines = wrapLabel("one two three four five six seven eight nine ten eleven twelve", 50, m);
    expect(lines).toHaveLength(3);
    expect(lines[2]!.endsWith("…")).toBe(true);
    expect(m(lines[2]!)).toBeLessThanOrEqual(50);
  });

  it("gives one empty line for empty text", () => {
    expect(wrapLabel("   ", 50, m)).toEqual([""]);
  });
});

describe("node shapes", () => {
  it("sizes each shape so the label fits", () => {
    const box = nodeSize("box", [80]);
    expect(box.w).toBeGreaterThanOrEqual(80 + 28);
    const circle = nodeSize("circle", [80]);
    expect(circle.w).toBe(circle.h);
    expect(circle.w).toBeGreaterThan(80);
    const diamond = nodeSize("diamond", [80, 60]);
    // The label's rectangle (80 x 34) fits inside the rhombus: w0/W + h0/H <= 1.
    expect(80 / diamond.w + 34 / diamond.h).toBeLessThanOrEqual(1);
    const pill = nodeSize("pill", [80]);
    expect(pill.w).toBeGreaterThan(box.w);
  });

  it("finds the outline at a lateral offset", () => {
    expect(boundaryExtent({ shape: "box", w: 100, h: 40 }, true, 10)).toBe(50);
    expect(boundaryExtent({ shape: "circle", w: 60, h: 60 }, true, 0)).toBe(30);
    expect(boundaryExtent({ shape: "circle", w: 60, h: 60 }, false, 30)).toBeCloseTo(0);
    expect(boundaryExtent({ shape: "diamond", w: 100, h: 60 }, true, 15)).toBeCloseTo(25);
    expect(boundaryExtent({ shape: "pill", w: 120, h: 40 }, true, 0)).toBeCloseTo(60);
    expect(boundaryExtent({ shape: "pill", w: 120, h: 40 }, false, 10)).toBe(20);
  });
});

describe("curve helpers", () => {
  it("rounds corners without moving the ends", () => {
    const pts = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      12,
    );
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 100, y: 100 });
    // The corner itself is cut.
    expect(pts.some((p) => p.x === 100 && p.y === 0)).toBe(false);
  });

  it("trims the end of a path for the arrowhead", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ];
    const t = trimEnd(pts, 8);
    expect(polylineLength(t)).toBeCloseTo(92);
    expect(polylineLength(trimEnd(pts, 500))).toBeGreaterThan(0);
  });

  it("finds the midpoint by length", () => {
    expect(
      midpoint([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ).toEqual({ x: 10, y: 0 });
  });
});

describe("layoutDiagram: layers", () => {
  it("puts a chain in consecutive layers, left to right", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c"), [edge("a", "b"), edge("b", "c")], target, { measure });
    expect([byId(l, "a").layer, byId(l, "b").layer, byId(l, "c").layer]).toEqual([0, 1, 2]);
    expect(byId(l, "a").cx).toBeLessThan(byId(l, "b").cx);
    expect(byId(l, "b").cx).toBeLessThan(byId(l, "c").cx);
    // A plain chain runs straight.
    expect(byId(l, "a").cy).toBeCloseTo(byId(l, "c").cy, 3);
  });

  it("uses the longest path, so a node comes after all of its inputs", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c", "d"), [edge("a", "b"), edge("b", "c"), edge("a", "c"), edge("c", "d")], target, { measure });
    expect(byId(l, "c").layer).toBe(2);
    expect(byId(l, "d").layer).toBe(3);
  });

  it("puts the two branches of a fork in the same layer, one above the other", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c", "d"), [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")], target, { measure });
    expect(byId(l, "b").layer).toBe(1);
    expect(byId(l, "c").layer).toBe(1);
    expect(byId(l, "b").cx).toBeCloseTo(byId(l, "c").cx);
    expect(Math.abs(byId(l, "b").cy - byId(l, "c").cy)).toBeGreaterThan(30);
    // The merge sits level between the branches.
    expect(byId(l, "d").cy).toBeCloseTo((byId(l, "b").cy + byId(l, "c").cy) / 2, 3);
  });

  it("moves a source that only feeds a deep node up next to it", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c", "d", "x"), [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("x", "d")], target, { measure });
    expect(byId(l, "x").layer).toBe(2);
  });

  it("routes a long edge between the nodes of the layers it skips", () => {
    const nodes = nodesOf("a", "b", "c", "d", "e");
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("a", "d"), edge("a", "e"), edge("e", "c")];
    const l = layoutDiagram(nodes, edges, target, { measure });
    expectNoOverlaps(l);
    expectEdgesClearNodes(l);
  });

  it("lays out top to bottom with direction down", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c", "d"), [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")], target, { measure, direction: "down" });
    expect(byId(l, "a").cy).toBeLessThan(byId(l, "b").cy);
    expect(byId(l, "b").cy).toBeCloseTo(byId(l, "c").cy);
    expect(byId(l, "c").cy).toBeLessThan(byId(l, "d").cy);
    expect(byId(l, "b").cx).not.toBeCloseTo(byId(l, "c").cx);
    // Every node of a layer is below every node of the layer before it.
    for (const a of l.nodes) for (const b of l.nodes) if (b.layer === a.layer + 1) expect(b.y).toBeGreaterThan(a.y + a.h);
    expectEdgesClearNodes(l);
  });

  it("orders a tree's children so no edges cross", () => {
    const nodes = nodesOf("r", "a", "b", "a1", "a2", "b1", "b2");
    const edges = [edge("r", "a"), edge("r", "b"), edge("b", "b1"), edge("a", "a1"), edge("b", "b2"), edge("a", "a2")];
    const l = layoutDiagram(nodes, edges, target, { measure });
    // Children stay grouped under their own parent.
    const ys = (ids: string[]): number[] => ids.map((id) => byId(l, id).cy);
    const [a1, a2] = ys(["a1", "a2"]);
    const [b1, b2] = ys(["b1", "b2"]);
    const aAbove = byId(l, "a").cy < byId(l, "b").cy;
    if (aAbove) expect(Math.max(a1!, a2!)).toBeLessThan(Math.min(b1!, b2!));
    else expect(Math.max(b1!, b2!)).toBeLessThan(Math.min(a1!, a2!));
  });
});

describe("layoutDiagram: cycles", () => {
  it("lays a cycle out as a chain and loops the closing edge round the outside", () => {
    const l = layoutDiagram(nodesOf("a", "b", "c"), [edge("a", "b"), edge("b", "c"), edge("c", "a", "again")], target, { measure });
    expect([byId(l, "a").layer, byId(l, "b").layer, byId(l, "c").layer]).toEqual([0, 1, 2]);
    const backs = l.edges.filter((e) => e.back);
    expect(backs).toHaveLength(1);
    const b = backs[0]!;
    expect(b.from).toBe("c");
    // It leaves c going forward and comes back into a from behind, as every edge does.
    expect(b.points[0]!.x).toBeGreaterThanOrEqual(byId(l, "c").x + byId(l, "c").w - 0.5);
    expect(b.points[b.points.length - 1]!.x).toBeLessThanOrEqual(byId(l, "a").x + 0.5);
    // Its lane is clear of every node.
    const top = Math.min(...l.nodes.map((n) => n.y));
    const bottom = Math.max(...l.nodes.map((n) => n.y + n.h));
    const lanePts = b.points.filter((p) => p.y < top - 1 || p.y > bottom + 1);
    expect(lanePts.length).toBeGreaterThan(0);
    expectEdgesClearNodes(l);
    expect(b.labelAt).toBeDefined();
  });

  it("handles a graph that is all cycle, and two-node loops", () => {
    const l = layoutDiagram(nodesOf("a", "b"), [edge("a", "b"), edge("b", "a")], target, { measure });
    expect(l.edges.filter((e) => e.back)).toHaveLength(1);
    expectNoOverlaps(l);
    expectEdgesClearNodes(l);
    expectFits(l, target);
  });

  it("nests several back edges on separate lanes", () => {
    const nodes = nodesOf("a", "b", "c", "d");
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "a"), edge("c", "b"), edge("d", "b")];
    const l = layoutDiagram(nodes, edges, target, { measure, direction: "down" });
    const backs = l.edges.filter((e) => e.back);
    expect(backs.length).toBe(3);
    expectEdgesClearNodes(l);
    expectFits(l, target);
  });
});

describe("layoutDiagram: fitting", () => {
  it("keeps natural size when there is room, centered in the target", () => {
    const l = layoutDiagram(nodesOf("a", "b"), [edge("a", "b")], target, { measure });
    expect(l.scale).toBe(1);
    expect(l.bounds.x + l.bounds.w / 2).toBeCloseTo(target.x + target.w / 2);
    expect(l.bounds.y + l.bounds.h / 2).toBeCloseTo(target.y + target.h / 2);
    expect(l.fontSize).toBe(13);
  });

  it("scales a big diagram down into a small rect", () => {
    const small: Box = { x: 20, y: 30, w: 320, h: 200 };
    const { nodes, edges } = randomGraph(7, 16, 30, false);
    const l = layoutDiagram(nodes, edges, small, { measure });
    expect(l.scale).toBeLessThan(1);
    expect(l.fontSize).toBeCloseTo(13 * l.scale);
    expectFits(l, small);
    expectNoOverlaps(l);
  });

  it("widens the gap for an edge label so the label clears both nodes", () => {
    const l = layoutDiagram(nodesOf("a", "b"), [edge("a", "b", "if the token expired")], target, { measure });
    const e = l.edges[0]!;
    expect(e.labelAt).toBeDefined();
    const half = e.labelSize!.w / 2;
    expect(e.labelAt!.x - half).toBeGreaterThan(byId(l, "a").x + byId(l, "a").w);
    expect(e.labelAt!.x + half).toBeLessThan(byId(l, "b").x);
  });

  it("starts each edge on its source's outline and ends it on its target's", () => {
    const nodes: DiagramNode[] = [
      { id: "a", label: "Start", shape: "pill" },
      { id: "b", label: "Signed in?", shape: "diamond" },
      { id: "c", label: "Yes", shape: "circle" },
      { id: "d", label: "No" },
    ];
    const l = layoutDiagram(nodes, [edge("a", "b"), edge("b", "c"), edge("b", "d")], target, { measure });
    for (const e of l.edges) {
      const s = byId(l, e.from);
      const t = byId(l, e.to);
      const p0 = e.points[0]!;
      const p1 = e.points[e.points.length - 1]!;
      expect(p0.x).toBeGreaterThanOrEqual(s.cx);
      expect(p0.x).toBeLessThanOrEqual(s.x + s.w + 1.5);
      expect(p1.x).toBeLessThanOrEqual(t.cx);
      expect(p1.x).toBeGreaterThanOrEqual(t.x - 1.5);
      expect(p0.y).toBeGreaterThan(s.y);
      expect(p0.y).toBeLessThan(s.y + s.h);
    }
  });

  it("never overlaps or runs edges through nodes on random graphs", () => {
    for (let seed = 1; seed <= 25; seed++) {
      for (const acyclic of [true, false]) {
        const { nodes, edges } = randomGraph(seed, 4 + (seed % 13), 4 + seed, acyclic);
        for (const direction of ["right", "down"] as const) {
          const l = layoutDiagram(nodes, edges, target, { measure, direction });
          expectNoOverlaps(l);
          expectFits(l, target);
          expectEdgesClearNodes(l);
          expectLabelsClearNodes(l);
        }
      }
    }
  });
});

describe("layoutDiagram: edge cases", () => {
  it("lays out a single node in the middle", () => {
    const l = layoutDiagram([{ id: "only", label: "Just me" }], [], target, { measure });
    expect(l.nodes).toHaveLength(1);
    expect(l.edges).toHaveLength(0);
    expect(l.nodes[0]!.cx).toBeCloseTo(target.x + target.w / 2);
    expect(l.nodes[0]!.cy).toBeCloseTo(target.y + target.h / 2);
    expect(l.totalMs).toBe(l.popMs);
  });

  it("skips edges to missing nodes and self loops, and keeps the input index", () => {
    const l = layoutDiagram(nodesOf("a", "b"), [edge("a", "zz"), edge("a", "a"), edge("a", "b")], target, { measure });
    expect(l.edges).toHaveLength(1);
    expect(l.edges[0]!.index).toBe(2);
  });

  it("copes with no nodes and with duplicate edges", () => {
    expect(layoutDiagram([], [], target, { measure }).nodes).toEqual([]);
    const l = layoutDiagram(nodesOf("a", "b"), [edge("a", "b"), edge("a", "b")], target, { measure });
    expect(l.edges).toHaveLength(2);
    expectEdgesClearNodes(l);
  });

  it("keeps accents and shapes", () => {
    const l = layoutDiagram([{ id: "a", label: "A", shape: "diamond", accent: "green" }], [], target, { measure });
    expect(l.nodes[0]!.shape).toBe("diamond");
    expect(l.nodes[0]!.accent).toBe("green");
  });
});

describe("layoutDiagram: timing", () => {
  const { nodes, edges } = randomGraph(3, 12, 18, false);
  const l = layoutDiagram(nodes, edges, target, { measure });

  it("reveals nodes in layer order, staggered", () => {
    const sorted = l.nodes.slice().sort((a, b) => a.layer - b.layer || a.order - b.order);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]!.revealAt).toBeGreaterThan(sorted[i - 1]!.revealAt);
      expect(sorted[i]!.revealAt - sorted[i - 1]!.revealAt).toBeLessThanOrEqual(180);
    }
    expect(sorted[0]!.revealAt).toBe(0);
  });

  it("traces each edge only after both of its ends have appeared", () => {
    for (const e of l.edges) {
      expect(e.revealAt).toBeGreaterThan(byId(l, e.from).revealAt);
      expect(e.revealAt).toBeGreaterThan(byId(l, e.to).revealAt);
      expect(e.traceMs).toBeGreaterThanOrEqual(240);
      expect(e.traceMs).toBeLessThanOrEqual(560);
    }
  });

  it("ends after everything has drawn", () => {
    for (const n of l.nodes) expect(l.totalMs).toBeGreaterThanOrEqual(n.revealAt + l.popMs);
    for (const e of l.edges) expect(l.totalMs).toBeGreaterThanOrEqual(e.revealAt + e.traceMs);
  });

  it("is shorter with reduced motion", () => {
    const r = layoutDiagram(nodes, edges, target, { measure, reducedMotion: true });
    expect(r.totalMs).toBeLessThan(l.totalMs);
    expect(r.popMs).toBeLessThan(l.popMs);
  });

  it("is deterministic", () => {
    expect(layoutDiagram(nodes, edges, target, { measure })).toEqual(l);
  });
});

// ------------------------------------------------------------------------------------------------- the scene

const W = 1440;
const H = 900;
function testStage(reducedMotion = false, theme: "dark" | "light" = "dark"): Stage {
  return { width: W, height: H, dpr: 2, distance: cameraDistance(H), theme: THEMES[theme], reducedMotion, softDot: new THREE.Texture() };
}

/** Screen px of a world point, through the overlay's camera. */
function project(stage: Stage, v: THREE.Vector3): Point {
  const cam = new THREE.PerspectiveCamera(FOV_DEGREES, W / H, 1, stage.distance * 4);
  cam.position.set(0, 0, stage.distance);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const p = v.clone().project(cam);
  return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H };
}

type DiagramAnnotation = Extract<Annotation, { kind: "diagram" }>;
const signIn: DiagramAnnotation = {
  kind: "diagram",
  title: "How sign-in works",
  rect: { x: 0.03, y: 0.06, w: 0.55, h: 0.5 },
  nodes: [
    { id: "open", label: "Open the app", shape: "pill" },
    { id: "check", label: "Signed in?", shape: "diamond" },
    { id: "inbox", label: "Show the inbox", accent: "green" },
    { id: "code", label: "Ask for the code", shape: "circle", accent: "amber" },
  ],
  edges: [
    { from: "open", to: "check" },
    { from: "check", to: "inbox", label: "yes" },
    { from: "check", to: "code", label: "no" },
    { from: "code", to: "check", label: "retry" },
  ],
};

interface DiagramInternals {
  layout: DiagramLayout;
  contentDelay: number;
  drawnMs: number;
  nodeParts: { node: LaidNode; group: THREE.Group }[];
  edgeParts: { arrow: THREE.Mesh }[];
}
const internals = (e: DiagramEffect): DiagramInternals => e as unknown as DiagramInternals;

describe("DiagramEffect", () => {
  it("lands each tile's top face and each arrow's tip on the laid-out pixels", () => {
    const stage = testStage();
    const e = new DiagramEffect(stage, signIn, 0);
    const d = internals(e);
    e.update(d.contentDelay + d.drawnMs + 100);
    e.object.updateMatrixWorld(true);
    for (const { node, group } of d.nodeParts) {
      const corner = group.localToWorld(new THREE.Vector3(node.w / 2, -node.h / 2, 0));
      const p = project(stage, corner);
      expect(p.x).toBeCloseTo(node.x + node.w, 3);
      expect(p.y).toBeCloseTo(node.y + node.h, 3);
    }
    d.layout.edges.forEach((edge, i) => {
      const tip = project(stage, d.edgeParts[i]!.arrow.getWorldPosition(new THREE.Vector3()));
      const want = edge.points[edge.points.length - 1]!;
      expect(tip.x).toBeCloseTo(want.x, 3);
      expect(tip.y).toBeCloseTo(want.y, 3);
    });
    e.dispose();
  });

  it("pops nodes in, holds, fades and then finishes", () => {
    const e = new DiagramEffect(testStage(), signIn, 1000);
    const d = internals(e);
    const drawn = 1000 + d.contentDelay + d.drawnMs;
    const first = d.nodeParts.reduce((a, b) => (a.node.revealAt <= b.node.revealAt ? a : b));
    const last = d.nodeParts.reduce((a, b) => (a.node.revealAt >= b.node.revealAt ? a : b));
    e.update(1000 + d.contentDelay + first.node.revealAt + 200);
    expect(first.group.visible).toBe(true);
    expect(last.group.visible).toBe(false);
    expect(e.update(drawn)).toBe(true);
    expect(d.nodeParts.every((p) => p.group.visible)).toBe(true);
    expect(e.update(drawn + ANNOTATION_HOLD_MS.diagram - 10)).toBe(true);
    expect(e.object.visible).toBe(true);
    expect(e.update(drawn + ANNOTATION_HOLD_MS.diagram + ANNOTATION_FADE_MS + 10)).toBe(false);
    e.dispose();
  });

  it("keeps a given hold, and goes when cut", () => {
    const e = new DiagramEffect(testStage(), { ...signIn, holdMs: 1000 }, 0);
    const d = internals(e);
    expect(e.update(d.contentDelay + d.drawnMs + 1000 + ANNOTATION_FADE_MS + 10)).toBe(false);
    const c = new DiagramEffect(testStage(), signIn, 0);
    c.update(500);
    c.cut(600, 300);
    expect(c.update(700)).toBe(true);
    expect(c.update(901)).toBe(false);
    e.dispose();
    c.dispose();
  });

  it("draws the same frame for the same time", () => {
    const a = new DiagramEffect(testStage(), signIn, 0);
    const b = new DiagramEffect(testStage(), signIn, 0);
    const pose = (e: DiagramEffect): number[] => internals(e).nodeParts.flatMap((p) => [...p.group.position.toArray(), ...p.group.scale.toArray()]);
    for (const t of [10, 250, 431, 777, 1200, 2500]) {
      a.update(t);
      b.update(9999); // b has been drawn at another time first
      b.update(t);
      expect(pose(b)).toEqual(pose(a));
    }
    a.dispose();
    b.dispose();
  });

  it("is quicker with reduced motion, in either theme, and copes with one node", () => {
    const full = internals(new DiagramEffect(testStage(), signIn, 0));
    const reduced = internals(new DiagramEffect(testStage(true, "light"), signIn, 0));
    expect(reduced.drawnMs + reduced.contentDelay).toBeLessThan(full.drawnMs + full.contentDelay);
    const one = new DiagramEffect(testStage(), { kind: "diagram", nodes: [{ id: "a", label: "Alone" }], edges: [] }, 0);
    expect(() => {
      for (let t = 0; t < 12000; t += 97) one.update(t);
      one.dispose();
    }).not.toThrow();
  });
});
