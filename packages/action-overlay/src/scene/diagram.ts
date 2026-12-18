// A flow diagram drawn over the page: a translucent board in Osmo's panel style floats in, then the nodes pop up off
// it one by one as raised, clear-coated tiles (box, pill, diamond or circle) with crisp labels, and the edges trace on
// between them, ending in arrowheads, their labels fading in at their middles. Where everything goes comes from
// diagram.ts; this file only draws it.
//
// BoardEffect, the board itself (float-in, title, legend, hold, fade, per-part opacity, disposal), is shared with the
// chart (scene/chart.ts).

import * as THREE from "three";
import { boardFrame, boardRect, CHART_FONT_SIZE, diagramBoard, diagramTarget, layoutLegend, type LegendItem } from "../chartGeometry";
import { layoutDiagram, trimEnd, type Box, type DiagramLayout, type LaidNode } from "../diagram";
import { accentColors, INDIGO } from "../theme";
import { ANNOTATION_FADE_MS, ANNOTATION_HOLD_MS, clamp01, easeInOutCubic, easeOutBack, easeOutCubic, envelope, floatIn } from "../timeline";
import type { Annotation, Point, Rect } from "../types";
import { createSurface, drawDot, drawPanel, font, measureText, roundRectPath, type Surface } from "../textures";
import { Effect } from "./effect";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";
import { Stroke, type StrokeOptions } from "./stroke";

type Ctx2D = Surface["ctx"];

const SHADOW_PAD = 18; // room round the board's panel for its drop shadow
const BOARD_RADIUS = 14;

/** Relative luminance of a hex color (0 black .. 1 white). */
export function luminance(hex: string): number {
  const c = new THREE.Color(hex); // linear components
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** Text that reads on a fill of `hex`. */
export const inkOn = (hex: string): string => (luminance(hex) > 0.3 ? "#111111" : "#ffffff");

/** A THREE.Shape from a y-down px outline centered on the origin (world y is up). */
function shapeFrom(points: readonly Point[]): THREE.Shape {
  const s = new THREE.Shape();
  points.forEach((p, i) => (i === 0 ? s.moveTo(p.x, -p.y) : s.lineTo(p.x, -p.y)));
  s.closePath();
  return s;
}

/** A rounded rectangle centered on the origin. */
export function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const x = -w / 2;
  const y = -h / 2;
  const s = new THREE.Shape();
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y);
  s.quadraticCurveTo(x + w, y, x + w, y + rr);
  s.lineTo(x + w, y + h - rr);
  s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  s.lineTo(x + rr, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - rr);
  s.lineTo(x, y + rr);
  s.quadraticCurveTo(x, y, x + rr, y);
  return s;
}

/** A rhombus centered on the origin with its corners rounded by `r`. */
function diamondShape(w: number, h: number, r: number): THREE.Shape {
  const pts: Point[] = [
    { x: 0, y: -h / 2 },
    { x: w / 2, y: 0 },
    { x: 0, y: h / 2 },
    { x: -w / 2, y: 0 },
  ];
  const s = new THREE.Shape();
  pts.forEach((b, i) => {
    const a = pts[(i + 3) % 4]!;
    const c = pts[(i + 1) % 4]!;
    const la = Math.hypot(b.x - a.x, b.y - a.y);
    const lc = Math.hypot(c.x - b.x, c.y - b.y);
    const rr = Math.min(r, la / 3, lc / 3);
    const p = { x: b.x - ((b.x - a.x) / la) * rr, y: b.y - ((b.y - a.y) / la) * rr };
    const q = { x: b.x + ((c.x - b.x) / lc) * rr, y: b.y + ((c.y - b.y) / lc) * rr };
    if (i === 0) s.moveTo(p.x, -p.y);
    else s.lineTo(p.x, -p.y);
    s.quadraticCurveTo(b.x, -b.y, q.x, -q.y);
  });
  s.closePath();
  return s;
}

/** The outline of a node tile of `w` x `h` px, centered on the origin. */
function nodeShape(shape: LaidNode["shape"], w: number, h: number): THREE.Shape {
  switch (shape) {
    case "pill":
      return roundedRectShape(w, h, h / 2);
    case "diamond":
      return diamondShape(w, h, Math.min(7, h * 0.12));
    case "circle": {
      const s = new THREE.Shape();
      s.absarc(0, 0, Math.min(w, h) / 2, 0, Math.PI * 2, false);
      return s;
    }
    default:
      return roundedRectShape(w, h, Math.min(9, h / 4));
  }
}

/** A filled arrowhead pointing along +x with its tip at the origin. */
function arrowGeometry(length: number): THREE.ShapeGeometry {
  const w = length * 0.58;
  return new THREE.ShapeGeometry(
    shapeFrom([
      { x: 0, y: 0 },
      { x: -length, y: -w },
      { x: -length * 0.74, y: 0 },
      { x: -length, y: w },
    ]),
  );
}

interface TrackedStroke {
  stroke: Stroke;
  progress: number;
  alpha: number;
}

/**
 * The board under a diagram or chart: Osmo's panel (rounded, ~92% opaque theme background, 1px border, soft shadow)
 * with a title and an optional legend, floating in with a slight lift and tilt. Subclasses add their parts to
 * `content` (positioned with `put`, so a part at height z lands on the right screen pixel), set each part's opacity
 * with `fade` and each traced line's progress with `trace`, all from `draw(t)`, a pure function of the time since the
 * content started drawing. The board then holds `holdMs` after `drawnMs` and fades out.
 */
export abstract class BoardEffect extends Effect {
  protected readonly content = new THREE.Group();
  protected readonly board: Box;
  /** Where the subclass draws: the board inside its padding, below the title and legend. */
  protected readonly area: Box;
  /** ms after the effect starts at which the content starts drawing. */
  protected readonly contentDelay: number;
  /** How long the content takes to draw; set by the subclass once it has laid itself out. */
  protected drawnMs = 0;

  private readonly root: THREE.Group;
  private readonly base = new THREE.Vector3();
  private readonly boardMesh: THREE.Mesh;
  private readonly alphas = new Map<THREE.Object3D, number>();
  private readonly strokes: TrackedStroke[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly holdMs: number;

  constructor(
    protected readonly stage: Stage,
    start: number,
    opts: { rect?: Rect; title?: string; legend?: readonly string[]; holdMs: number },
  ) {
    const root = new THREE.Group();
    super(root, start);
    this.root = root;
    this.holdMs = opts.holdMs;
    this.contentDelay = stage.reducedMotion ? 60 : 200;

    const board = boardRect(opts.rect, stage.width, stage.height);
    this.board = board;
    const legendNames = opts.legend ?? [];
    const legendWidth = Math.max(1, board.w - 36);
    const measure = (t: string, size: number): number => measureText(t, font(size));
    const legend = legendNames.length ? layoutLegend(legendNames, measure, legendWidth) : { items: [] as LegendItem[], height: 0 };
    const frame = boardFrame(board, !!opts.title, legend.height);
    this.area = frame.content;

    // The board is one texture: panel, title and legend.
    const surface = createSurface(board.w + SHADOW_PAD * 2, board.h + SHADOW_PAD * 2, stage.dpr);
    this.textures.push(surface.texture);
    const { ctx } = surface;
    drawPanel(ctx, SHADOW_PAD, board.w, board.h, stage.theme, BOARD_RADIUS);
    const ox = SHADOW_PAD - board.x;
    const oy = SHADOW_PAD - board.y;
    if (opts.title && frame.title) {
      const t = frame.title;
      drawDot(ctx, ox + t.x + 4, oy + t.y + t.h / 2, 3.2);
      ctx.font = font(14, 600);
      ctx.fillStyle = stage.theme.foreground;
      ctx.textBaseline = "middle";
      fillFitted(ctx, opts.title, ox + t.x + 16, oy + t.y + t.h / 2 + 0.5, t.w - 16);
    }
    if (frame.legend) {
      const l = frame.legend;
      ctx.font = font(CHART_FONT_SIZE);
      ctx.textBaseline = "middle";
      for (const item of legend.items) {
        const x = ox + l.x + item.x;
        const y = oy + l.y + item.y;
        ctx.fillStyle = item.color;
        ctx.beginPath();
        ctx.arc(x + 4, y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = stage.theme.muted;
        ctx.fillText(item.name, x + 14, y + 0.5);
      }
    }
    surface.texture.needsUpdate = true;
    this.boardMesh = texturedPlane(surface.texture, surface.width, surface.height, LAYER.board);
    toWorld(stage, board.x + board.w / 2, board.y + board.h / 2, 0, this.boardMesh.position);

    // root sits at the board's center (it tilts about it); content undoes that offset, so parts use world positions.
    toWorld(stage, board.x + board.w / 2, board.y + board.h / 2, 0, this.base);
    this.content.position.copy(this.base).negate();
    this.content.add(this.boardMesh);
    root.add(this.content);
  }

  /** Draw the content `t` ms after it started (negative before it has). */
  protected abstract draw(t: number): void;

  /** Adds a part to the content, hidden until `fade` shows it. */
  protected add<T extends THREE.Object3D>(obj: T, alpha = 0): T {
    this.content.add(obj);
    this.alphas.set(obj, alpha);
    return obj;
  }

  /** Sets a part's opacity, 0..1 (times the board's own). */
  protected fade(obj: THREE.Object3D, alpha: number): void {
    this.alphas.set(obj, alpha);
  }

  /** A traced line on the board. */
  protected addStroke(points: readonly Point[], opts: StrokeOptions): Stroke {
    const stroke = new Stroke(this.stage, points, opts);
    this.content.add(stroke.line);
    this.strokes.push({ stroke, progress: 0, alpha: 1 });
    return stroke;
  }

  /** How much of a stroke shows (0..1) and its opacity. */
  protected trace(stroke: Stroke, progress: number, alpha = 1): void {
    const s = this.strokes.find((x) => x.stroke === stroke);
    if (!s) return;
    s.progress = progress;
    s.alpha = alpha;
  }

  /** Places `obj` at screen pixel (px, py) at height z, scaled so its size in px stays true at that height. */
  protected put(obj: THREE.Object3D, px: number, py: number, z: number): void {
    toWorld(this.stage, px, py, z, obj.position);
    const k = (this.stage.distance - z) / this.stage.distance;
    obj.scale.set(k, k, k);
  }

  /** A flat text (or any 2D) part of `w` x `h` CSS px drawn at the device pixel ratio by `paint`. */
  protected flat(w: number, h: number, renderOrder: number, paint: (ctx: Ctx2D, w: number, h: number) => void): THREE.Mesh {
    const s = createSurface(w, h, this.stage.dpr);
    paint(s.ctx, s.width, s.height);
    s.texture.needsUpdate = true;
    this.textures.push(s.texture);
    return texturedPlane(s.texture, s.width, s.height, renderOrder);
  }

  /** A small label pill in Osmo's panel style (as on edges and chart callouts), `h` tall. */
  protected labelPill(text: string, fontSize: number, h: number, renderOrder: number, dot?: string): { mesh: THREE.Mesh; w: number } {
    const pad = 4;
    const textW = Math.ceil(measureText(text, font(fontSize)));
    const padX = Math.max(5, h * 0.38);
    const w = textW + padX * 2 + (dot ? 12 : 0);
    const mesh = this.flat(w + pad * 2, h + pad * 2, renderOrder, (ctx) => {
      softPanel(ctx, pad, w, h, this.stage, h / 2);
      let x = pad + padX;
      if (dot) {
        ctx.fillStyle = dot;
        ctx.beginPath();
        ctx.arc(x + 3.5, pad + h / 2, 3.5, 0, Math.PI * 2);
        ctx.fill();
        x += 12;
      }
      ctx.font = font(fontSize);
      ctx.fillStyle = this.stage.theme.foreground;
      ctx.textBaseline = "middle";
      ctx.fillText(text, x, pad + h / 2 + 0.5);
    });
    return { mesh, w };
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const reduced = this.stage.reducedMotion;
    const f = floatIn(elapsed, reduced);
    const holdUntil = this.contentDelay + this.drawnMs + this.holdMs;
    const alpha = f.alpha * envelope(elapsed, 0, holdUntil, ANNOTATION_FADE_MS) * this.cutAlpha(time);
    const root = this.root;
    root.visible = alpha > 0.001;
    if (root.visible) {
      // A big board lifts and tips less than a pill.
      root.position.set(this.base.x, this.base.y - f.lift * 1.5, this.base.z);
      root.rotation.set(-f.tilt * 0.3, 0, 0);
      const s = reduced ? 1 : 0.97 + 0.03 * clamp01(elapsed / 280);
      root.scale.set(s, s, 1);
      this.draw(elapsed - this.contentDelay);
      setMaterialOpacity(this.boardMesh, alpha);
      for (const [obj, a] of this.alphas) {
        const g = a * alpha;
        obj.visible = g > 0.001;
        if (obj.visible) setMaterialOpacity(obj, g);
      }
      for (const s of this.strokes) {
        s.stroke.setProgress(s.progress);
        s.stroke.setOpacity(s.alpha * alpha);
        if (s.alpha * alpha <= 0.001) s.stroke.line.visible = false;
      }
    }
    return elapsed <= holdUntil + ANNOTATION_FADE_MS && !this.isCutDone(time);
  }

  dispose(): void {
    const seen = new Set<object>();
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const x of [mesh.geometry, ...mats]) {
        if (seen.has(x)) continue;
        seen.add(x);
        x.dispose();
      }
    });
    for (const s of this.strokes) s.stroke.dispose();
    for (const t of this.textures) t.dispose();
  }
}

/** Sets every material under `root` to `alpha` times the opacity it was built with. */
function setMaterialOpacity(root: THREE.Object3D, alpha: number): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const base = (m.userData.baseOpacity as number | undefined) ?? (m.userData.baseOpacity = m.opacity);
      m.opacity = base * alpha;
    }
  });
}

/** `text` drawn at (x, y), cut with an ellipsis to fit `maxWidth`. */
export function fillFitted(ctx: Ctx2D, text: string, x: number, y: number, maxWidth: number): void {
  let t = text;
  if (ctx.measureText(t).width > maxWidth) {
    while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
    t = `${t.trimEnd()}…`;
  }
  ctx.fillText(t, x, y);
}

/** A small panel (label pills on the board): theme background, 1px border, a gentle shadow. */
function softPanel(ctx: Ctx2D, pad: number, w: number, h: number, stage: Stage, radius: number): void {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.22)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  roundRectPath(ctx, pad, pad, w, h, radius);
  ctx.fillStyle = stage.theme.background;
  ctx.fill();
  ctx.restore();
  roundRectPath(ctx, pad + 0.5, pad + 0.5, w - 1, h - 1, Math.max(0, radius - 0.5));
  ctx.lineWidth = 1;
  ctx.strokeStyle = stage.theme.border;
  ctx.stroke();
}

/** True when the theme is dark (its background is). */
export const isDark = (stage: Stage): boolean => luminance(stage.theme.background) < 0.4;

// ------------------------------------------------------------------------------------------------- the diagram

const TILE_DEPTH = 6;
const TILE_BEVEL = 1.3;
/** Height of a tile's top face off the board, px. */
const TILE_TOP = TILE_DEPTH + TILE_BEVEL * 2 + 0.5;

interface NodePart {
  node: LaidNode;
  group: THREE.Group;
  shadow: THREE.Mesh;
}

interface EdgePart {
  revealAt: number;
  traceMs: number;
  stroke: Stroke;
  arrow: THREE.Mesh;
  label?: THREE.Mesh;
}

export class DiagramEffect extends BoardEffect {
  /** The board as a rect for BoardEffect: the agent's, or the default fitted to the drawing's height. */
  private static fitRect(stage: Stage, a: Extract<Annotation, { kind: "diagram" }>): Rect | undefined {
    if (a.rect) return a.rect;
    const opts = DiagramEffect.layoutOptions(stage, a);
    const box = diagramBoard(undefined, stage.width, stage.height, !!a.title, (target) => layoutDiagram(a.nodes, a.edges, target, opts).bounds.h);
    return { x: box.x / stage.width, y: box.y / stage.height, w: box.w / stage.width, h: box.h / stage.height };
  }

  private static layoutOptions(stage: Stage, a: Extract<Annotation, { kind: "diagram" }>) {
    return { measure: (t: string, size: number) => measureText(t, font(size)), direction: a.direction, reducedMotion: stage.reducedMotion };
  }

  private readonly layout: DiagramLayout;
  private readonly nodeParts: NodePart[] = [];
  private readonly edgeParts: EdgePart[] = [];

  constructor(stage: Stage, annotation: Extract<Annotation, { kind: "diagram" }>, start: number) {
    super(stage, start, { rect: DiagramEffect.fitRect(stage, annotation), title: annotation.title, holdMs: annotation.holdMs ?? ANNOTATION_HOLD_MS.diagram });
    const target = diagramTarget(this.area);
    const layout = layoutDiagram(annotation.nodes, annotation.edges, target, DiagramEffect.layoutOptions(stage, annotation));
    this.layout = layout;
    this.drawnMs = layout.totalMs;
    const dark = isDark(stage);

    // Edges first (under the tiles).
    const edgeColor = dark ? INDIGO[3] : INDIGO[0];
    const width = Math.max(1.5, 2 * Math.sqrt(layout.scale));
    const arrowLen = Math.max(6, 9 * layout.scale);
    for (const e of layout.edges) {
      const stroke = this.addStroke(trimEnd(e.points, arrowLen * 0.7), {
        color: edgeColor,
        width,
        z: 1.2,
        renderOrder: LAYER.boardContent - 0.05,
        opacity: 0.9,
      });
      const tip = e.points[e.points.length - 1]!;
      const back = backFrom(e.points, arrowLen);
      const arrow = this.add(
        new THREE.Mesh(
          arrowGeometry(arrowLen),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(edgeColor), transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false }),
        ),
      );
      arrow.renderOrder = LAYER.boardContent - 0.04;
      this.put(arrow, tip.x, tip.y, 1.2);
      // World y is up, screen y is down.
      arrow.rotation.z = Math.atan2(-(tip.y - back.y), tip.x - back.x);
      const part: EdgePart = { revealAt: e.revealAt, traceMs: e.traceMs, stroke, arrow };
      if (e.label && e.labelAt) {
        const h = Math.max(14, 18 * layout.scale);
        const { mesh } = this.labelPill(e.label, layout.edgeFontSize, h, LAYER.boardContent + 0.2);
        this.add(mesh);
        this.put(mesh, e.labelAt.x, e.labelAt.y, 2);
        part.label = mesh;
      }
      this.edgeParts.push(part);
    }

    // Nodes: a contact shadow on the board and a group holding the raised tile and its label.
    for (const node of layout.nodes) {
      const fill = accentColors(node.accent, stage.theme).stroke;
      const material = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(fill),
        roughness: 0.36,
        metalness: 0,
        clearcoat: 1,
        clearcoatRoughness: 0.16,
        sheen: 0.25,
        sheenColor: new THREE.Color(0xffffff),
        transparent: true,
      });
      // The bevel grows the outline, so extrude an inset shape: the tile is then the laid-out size.
      const inset = TILE_BEVEL;
      const geometry = new THREE.ExtrudeGeometry(nodeShape(node.shape, Math.max(4, node.w - inset * 2), Math.max(4, node.h - inset * 2)), {
        depth: TILE_DEPTH,
        bevelEnabled: true,
        bevelThickness: TILE_BEVEL,
        bevelSize: TILE_BEVEL,
        bevelSegments: 3,
        curveSegments: node.shape === "circle" ? 40 : 10,
      });
      const tile = new THREE.Mesh(geometry, material);
      tile.renderOrder = LAYER.boardContent;
      // The group sits at the tile's top face so the label lands on the exact pixels; the tile hangs below it.
      tile.position.z = -(TILE_DEPTH + TILE_BEVEL);
      const ink = inkOn(fill);
      const fs = layout.fontSize;
      const lh = layout.lineHeight;
      const label = this.flat(node.w, node.h, LAYER.boardContent + 0.1, (ctx, w, h) => {
        ctx.font = font(fs, 500);
        ctx.fillStyle = ink;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const top = h / 2 - ((node.lines.length - 1) * lh) / 2;
        node.lines.forEach((line, i) => ctx.fillText(line, w / 2, top + i * lh + 0.5));
      });
      label.position.z = 0.15;
      const group = new THREE.Group();
      group.add(tile, label);
      this.add(group);
      this.put(group, node.cx, node.cy, TILE_TOP);

      const shadow = this.add(
        new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({ map: stage.softDot, color: 0x000000, transparent: true, opacity: dark ? 0.42 : 0.22, depthTest: false, depthWrite: false, toneMapped: false }),
        ),
      );
      shadow.renderOrder = LAYER.boardContent - 0.1;
      this.put(shadow, node.cx + 2, node.cy + 5, 0.3);
      shadow.scale.set(node.w * 1.3, node.h * 1.5, 1);
      this.nodeParts.push({ node, group, shadow });
    }
  }

  protected draw(t: number): void {
    const reduced = this.stage.reducedMotion;
    const popMs = this.layout.popMs;
    for (const { node, group, shadow } of this.nodeParts) {
      const k = clamp01((t - node.revealAt) / popMs);
      const pop = reduced ? easeOutCubic(k) : easeOutBack(k, 1.7);
      const appear = clamp01((t - node.revealAt) / (reduced ? popMs : 140));
      this.fade(group, appear);
      this.fade(shadow, appear * clamp01(k * 1.5));
      const base = (this.stage.distance - TILE_TOP) / this.stage.distance;
      const s = base * (reduced ? 0.92 + 0.08 * pop : 0.35 + 0.65 * pop);
      group.scale.set(s, s, base * (reduced ? 1 : Math.max(0.05, pop)));
      // Dropped onto the board from a little above it.
      group.position.z = TILE_TOP + (reduced ? 0 : (1 - easeOutCubic(k)) * 18);
    }
    for (const e of this.edgeParts) {
      const k = clamp01((t - e.revealAt) / e.traceMs);
      const progress = easeInOutCubic(k);
      this.trace(e.stroke, progress, t >= e.revealAt ? 1 : 0);
      const a = clamp01((k - 0.9) / 0.1);
      this.fade(e.arrow, a);
      const s = (this.stage.distance - 1.2) / this.stage.distance;
      const pop = reduced ? 1 : 0.6 + 0.4 * easeOutBack(a, 2);
      e.arrow.scale.set(s * pop, s * pop, s);
      if (e.label) this.fade(e.label, clamp01((t - e.revealAt - e.traceMs * 0.6) / 200));
    }
  }
}

/** The point `length` px back along the polyline from its end (for the arrowhead's direction). */
function backFrom(points: readonly Point[], length: number): Point {
  const tip = points[points.length - 1]!;
  let run = 0;
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i - 1]!;
    run += Math.hypot(points[i]!.x - a.x, points[i]!.y - a.y);
    if (run >= length) return a;
  }
  return points[0] && (points[0].x !== tip.x || points[0].y !== tip.y) ? points[0] : { x: tip.x - 1, y: tip.y };
}
