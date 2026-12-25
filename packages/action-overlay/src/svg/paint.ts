import { boundsOf, type PxRect } from "../annotate";
import type { Subpath } from "../svgPath";
import { clamp01 } from "../timeline";
import type { Point } from "../types";
import { partial } from "../vector";
import type { FilterPass, Gradient, ShapeNode, SvgDrawing, SvgNode, TextNode } from "./document";
import { GEOMETRY_ATTRIBUTES, outline } from "./geometry";
import { poseAt, type Clock } from "./motion";
import { initialStyle, parseColor, resolveStyle, type Paint, type Style } from "./style";
import { IDENTITY, applyMatrix, formatRgba, fraction, invert, isDrawable, length, matrixScale, multiply, numberOr, parseRgba, reference, type Matrix } from "./values";

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Layer {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: Ctx2D;
}

export interface SvgFrame {
  clock: Clock;
  drawn: (order: number) => number;
}

export interface PainterOptions {
  accent: string;
  fontFamily: string;
  layer: () => Layer;
}

const PENCIL_PX = 1.8;
const INK_FROM = 0.35;
const MAX_BLUR_PX = 80;
const MIN_DASH_PX = 0.5;
const TEXT_RISE = 0.35;

const ink = (drawn: number): number => clamp01((drawn - INK_FROM) / (1 - INK_FROM));
const setMatrix = (ctx: Ctx2D, m: Matrix): void => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

function tracePath(ctx: Ctx2D, subpaths: readonly Subpath[], map: Matrix = IDENTITY): void {
  for (const { points, closed } of subpaths) {
    points.forEach((point, i) => {
      const { x, y } = applyMatrix(map, point);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    if (closed) ctx.closePath();
  }
}

const partOf = (subpaths: readonly Subpath[], drawn: number): readonly Subpath[] =>
  drawn >= 1 ? subpaths : subpaths.map((s) => ({ points: partial(s.points, drawn), closed: false }));

export class SvgPainter {
  private readonly layers: Layer[] = [];
  private depth = 0;
  private readonly colors = new Map<string, string>();
  private readonly bounds = new WeakMap<readonly Subpath[], PxRect>();
  private frame: SvgFrame = { clock: 0, drawn: () => 1 };

  constructor(
    private readonly drawing: SvgDrawing,
    private readonly options: PainterOptions,
  ) {}

  paint(ctx: Ctx2D, view: Matrix, frame: SvgFrame): void {
    this.frame = frame;
    this.depth = 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    this.node(ctx, this.drawing.root, view, initialStyle(this.options.accent, this.options.fontFamily));
  }

  private node(ctx: Ctx2D, node: SvgNode, parent: Matrix, inherited: Style): void {
    const { attrs, motion, transform } = poseAt(node.attrs, node.animations, node.transform, this.frame.clock);
    if (attrs.get("display") === "none") return;
    const opacity = clamp01(fraction(attrs.get("opacity"), 1));
    if (opacity <= 0) return;
    const matrix = multiply(multiply(parent, motion), transform);
    if (!isDrawable(matrix)) return;
    const style = resolveStyle(inherited, attrs);
    const clip = this.drawing.clips.get(reference(attrs.get("clip-path")) ?? "");
    const passes = this.drawing.filters.get(reference(attrs.get("filter")) ?? "");
    ctx.save();
    if (clip) {
      setMatrix(ctx, IDENTITY);
      ctx.beginPath();
      this.traceClip(ctx, clip, matrix);
      ctx.clip();
    }
    const oneInk = node.kind !== "group" && (style.fill.kind === "none" || style.stroke.kind === "none");
    if (passes || (opacity < 1 && !oneInk)) {
      const layer = this.takeLayer(ctx);
      this.content(layer.ctx, node, attrs, matrix, style, 1);
      this.composite(ctx, layer, opacity, passes, matrixScale(matrix), style.color);
      this.depth--;
    } else {
      this.content(ctx, node, attrs, matrix, style, opacity);
    }
    ctx.restore();
  }

  private content(ctx: Ctx2D, node: SvgNode, attrs: SvgNode["attrs"], matrix: Matrix, style: Style, alpha: number): void {
    if (node.kind === "group") for (const child of node.children) this.node(ctx, child, matrix, style);
    else if (!style.visible) return;
    else if (node.kind === "shape") this.shape(ctx, this.subpathsOf(node, attrs), node, matrix, style, alpha);
    else this.text(ctx, node, attrs, matrix, style, alpha);
  }

  private subpathsOf(node: ShapeNode, attrs: SvgNode["attrs"]): readonly Subpath[] {
    if (attrs === node.attrs) return node.subpaths;
    const reshaped = node.animations.some((a) => a.kind === "attribute" && GEOMETRY_ATTRIBUTES.has(a.attribute));
    return reshaped ? outline(node.tag, attrs, this.drawing.viewBox) : node.subpaths;
  }

  private boundsFor(subpaths: readonly Subpath[]): PxRect {
    let box = this.bounds.get(subpaths);
    if (!box) this.bounds.set(subpaths, (box = boundsOf(subpaths.map((s) => s.points))));
    return box;
  }

  private takeLayer(ctx: Ctx2D): Layer {
    const layer = (this.layers[this.depth] ??= this.options.layer());
    this.depth++;
    layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    layer.ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    return layer;
  }

  private composite(ctx: Ctx2D, layer: Layer, opacity: number, passes: readonly FilterPass[] | undefined, scale: number, current: string): void {
    setMatrix(ctx, IDENTITY);
    ctx.globalAlpha = opacity;
    for (const { blur, shadow } of passes ?? [{ blur: 0, shadow: null }]) {
      const blurred = blur > 0 ? `blur(${Math.min(MAX_BLUR_PX, blur * scale)}px)` : "";
      const color = shadow && this.color(ctx, parseColor(shadow.color, current) ?? "black", shadow.opacity);
      const dropped = shadow ? `drop-shadow(${shadow.dx * scale}px ${shadow.dy * scale}px ${Math.min(MAX_BLUR_PX, shadow.blur * scale)}px ${color})` : "";
      ctx.filter = `${blurred} ${dropped}`.trim() || "none";
      ctx.drawImage(layer.canvas, 0, 0);
    }
    ctx.filter = "none";
  }

  private traceClip(ctx: Ctx2D, node: SvgNode, parent: Matrix): void {
    const { attrs, motion, transform } = poseAt(node.attrs, node.animations, node.transform, this.frame.clock);
    const matrix = multiply(multiply(parent, motion), transform);
    if (!isDrawable(matrix)) return;
    if (node.kind === "group") for (const child of node.children) this.traceClip(ctx, child, matrix);
    if (node.kind !== "shape") return;
    tracePath(ctx, this.subpathsOf(node, attrs), matrix);
  }

  private shape(ctx: Ctx2D, subpaths: readonly Subpath[], node: ShapeNode, matrix: Matrix, style: Style, alpha: number): void {
    const drawn = this.frame.drawn(node.order);
    if (drawn <= 0 || subpaths.length === 0) return;
    const box = this.boundsFor(subpaths);
    const filled = style.fill.kind !== "none" && node.tag !== "line";
    const stroked = style.stroke.kind !== "none" && style.strokeWidth > 0;
    if (filled && ink(drawn) > 0) {
      const space = this.fillWith(ctx, style.fill, style.fillOpacity, box);
      if (space) {
        setMatrix(ctx, multiply(matrix, space));
        ctx.beginPath();
        tracePath(ctx, subpaths, invert(space));
        ctx.globalAlpha = alpha * ink(drawn);
        ctx.fill(style.fillRule);
      }
    }
    if (!stroked && (!filled || drawn >= 1)) return;
    setMatrix(ctx, matrix);
    ctx.beginPath();
    tracePath(ctx, partOf(subpaths, drawn));
    ctx.globalAlpha = alpha * (stroked ? 1 : 1 - ink(drawn));
    ctx.lineWidth = stroked ? style.strokeWidth : PENCIL_PX / Math.max(1e-6, matrixScale(matrix));
    ctx.lineCap = style.lineCap;
    const dashLength = style.dash.reduce((sum, n) => sum + n, 0);
    ctx.lineJoin = style.lineJoin;
    ctx.miterLimit = style.miterLimit;
    ctx.setLineDash(stroked && dashLength * matrixScale(matrix) >= MIN_DASH_PX ? [...style.dash] : []);
    ctx.lineDashOffset = style.dashOffset;
    const paint = stroked ? this.flatPaint(ctx, style.stroke, style.strokeOpacity, box) : this.flatPaint(ctx, style.fill, style.fillOpacity, box);
    if (!paint) return;
    ctx.strokeStyle = paint;
    ctx.stroke();
  }

  private text(ctx: Ctx2D, node: TextNode, attrs: SvgNode["attrs"], matrix: Matrix, base: Style, alpha: number): void {
    const drawn = this.frame.drawn(node.order);
    if (drawn <= 0) return;
    const [, , w, h] = this.drawing.viewBox;
    const moved = attrs === node.attrs ? new Map<string, string>() : attrs;
    let pen: Point = { x: 0, y: 0 };
    let i = 0;
    while (i < node.runs.length) {
      let end = i + 1;
      while (end < node.runs.length && !node.runs[end]!.attrs.has("x")) end++;
      const chunk = node.runs.slice(i, end).map((run) => {
        const style = resolveStyle(base, run.attrs);
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
        ctx.letterSpacing = `${style.letterSpacing}px`;
        return { ...run, style, width: ctx.measureText(run.text).width };
      });
      const width = chunk.reduce((sum, run) => sum + run.width, 0);
      const start = (name: string) => (i === 0 ? moved.get(name) : undefined) ?? node.runs[i]!.attrs.get(name);
      pen = { x: length(start("x"), w, pen.x), y: length(start("y"), h, pen.y) };
      const anchor = chunk[0]!.style.anchor;
      pen.x -= anchor === "middle" ? width / 2 : anchor === "end" ? width : 0;
      for (const { text, style, width: advance, attrs: run } of chunk) {
        pen.x += this.shift(run.get("dx"), style.fontSize);
        pen.y += this.shift(run.get("dy"), style.fontSize);
        this.run(ctx, text, pen, advance, style, matrix, drawn, alpha);
        pen.x += advance;
      }
      i = end;
    }
  }

  private shift(text: string | undefined, fontSize: number): number {
    return numberOr(text, 0) * (text?.trim().endsWith("em") ? fontSize : 1);
  }

  private run(ctx: Ctx2D, text: string, at: Point, width: number, style: Style, matrix: Matrix, drawn: number, alpha: number): void {
    setMatrix(ctx, matrix);
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
    ctx.letterSpacing = `${style.letterSpacing}px`;
    ctx.textAlign = "left";
    ctx.textBaseline = style.baseline;
    ctx.globalAlpha = alpha * drawn;
    const box = { x: at.x, y: at.y - style.fontSize * 0.8, w: width, h: style.fontSize };
    const y = at.y + (1 - drawn) * style.fontSize * TEXT_RISE;
    const outlined = style.stroke.kind !== "none" && style.strokeWidth > 0 ? this.flatPaint(ctx, style.stroke, style.strokeOpacity, box) : null;
    if (outlined) {
      ctx.strokeStyle = outlined;
      ctx.lineWidth = style.strokeWidth;
      ctx.lineJoin = style.lineJoin;
      ctx.setLineDash([]);
      ctx.strokeText(text, at.x, y);
    }
    const filled = this.flatPaint(ctx, style.fill, style.fillOpacity, box);
    if (!filled) return;
    ctx.fillStyle = filled;
    ctx.fillText(text, at.x, y);
  }

  private color(ctx: Ctx2D, color: string, opacity: number): string {
    let known = this.colors.get(color);
    if (known === undefined) {
      const before = ctx.fillStyle;
      ctx.fillStyle = "#000000";
      ctx.fillStyle = color;
      known = String(ctx.fillStyle);
      ctx.fillStyle = before;
      this.colors.set(color, known);
    }
    if (opacity >= 1) return known;
    const [r, g, b, a] = parseRgba(known) ?? [0, 0, 0, 1];
    return formatRgba([r, g, b, a * opacity]);
  }

  private gradientFor(paint: Paint): Gradient | undefined {
    return paint.kind === "ref" ? this.drawing.gradients.get(paint.id) : undefined;
  }

  private solid(ctx: Ctx2D, paint: Paint, opacity: number): string | null {
    const color = paint.kind === "color" ? paint.color : paint.kind === "ref" ? paint.fallback : null;
    return color === null ? null : this.color(ctx, color, opacity);
  }

  private fillWith(ctx: Ctx2D, paint: Paint, opacity: number, box: PxRect): Matrix | null {
    const gradient = this.gradientFor(paint);
    if (!gradient) {
      const color = this.solid(ctx, paint, opacity);
      if (color === null) return null;
      ctx.fillStyle = color;
      return IDENTITY;
    }
    ctx.fillStyle = this.gradient(ctx, gradient, IDENTITY, opacity);
    return this.gradientSpace(gradient, box);
  }

  private flatPaint(ctx: Ctx2D, paint: Paint, opacity: number, box: PxRect): string | CanvasGradient | null {
    const gradient = this.gradientFor(paint);
    return gradient ? this.gradient(ctx, gradient, this.gradientSpace(gradient, box), opacity) : this.solid(ctx, paint, opacity);
  }

  private gradientSpace(gradient: Gradient, box: PxRect): Matrix {
    if (gradient.userSpace) return gradient.transform;
    return multiply([Math.max(box.w, 1e-3), 0, 0, Math.max(box.h, 1e-3), box.x, box.y], gradient.transform);
  }

  private gradient(ctx: Ctx2D, gradient: Gradient, space: Matrix, opacity: number): string | CanvasGradient {
    const [, , w, h] = gradient.userSpace ? this.drawing.viewBox : [0, 0, 1, 1];
    const { attrs, radial, stops } = gradient;
    const read = (name: string, whole: number, fallback: number) => length(attrs.get(name), whole, fallback * whole);
    const at = (x: string, y: string, fx: number, fy: number) => applyMatrix(space, { x: read(x, w!, fx), y: read(y, h!, fy) });
    let made: CanvasGradient;
    if (radial) {
      const scale = matrixScale(space);
      const center = at("cx", "cy", 0.5, 0.5);
      const focus = attrs.has("fx") || attrs.has("fy") ? applyMatrix(space, { x: read("fx", w!, read("cx", w!, 0.5) / w!), y: read("fy", h!, read("cy", h!, 0.5) / h!) }) : center;
      const radius = Math.max(0, read("r", Math.hypot(w!, h!) / Math.SQRT2, 0.5) * scale);
      made = ctx.createRadialGradient(focus.x, focus.y, 0, center.x, center.y, radius);
    } else {
      const from = at("x1", "y1", 0, 0);
      const to = at("x2", "y2", 1, 0);
      made = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
    }
    for (const stop of stops) {
      const color = parseColor(stop.attrs.get("stop-color"), this.options.accent) ?? "#000000";
      made.addColorStop(stop.offset, this.color(ctx, color, opacity * clamp01(fraction(stop.attrs.get("stop-opacity"), 1))));
    }
    return made;
  }
}

