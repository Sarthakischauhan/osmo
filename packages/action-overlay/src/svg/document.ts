import { boundsOf, type PxRect } from "../annotate";
import type { Subpath } from "../svgPath";
import type { Point } from "../types";
import { SHAPE_TAGS, outline, type ShapeTag } from "./geometry";
import { MarkupError, parseMarkup, type MarkupElement } from "./markup";
import { ANIMATION_TAGS, parseAnimation, type Animation } from "./motion";
import { inlineStyle } from "./style";
import { applyMatrix, fraction, multiply, numberOr, numbers, parseTransform, parseViewBox, reference, transformStep, type Attrs, type Matrix, type ViewBox } from "./values";

export const SVG_LIMITS = {
  chars: 32_000,
  elements: 600,
  depth: 32,
  points: 60_000,
  animations: 80,
  filtered: 12,
} as const;

interface NodeBase {
  attrs: Attrs;
  transform: Matrix;
  animations: readonly Animation[];
}
export interface GroupNode extends NodeBase {
  kind: "group";
  children: SvgNode[];
}
export interface ShapeNode extends NodeBase {
  kind: "shape";
  tag: ShapeTag;
  order: number;
  subpaths: readonly Subpath[];
}
export interface TextRun {
  text: string;
  attrs: Attrs;
}
export interface TextNode extends NodeBase {
  kind: "text";
  order: number;
  runs: readonly TextRun[];
}
export type SvgNode = GroupNode | ShapeNode | TextNode;

export interface Gradient {
  radial: boolean;
  userSpace: boolean;
  attrs: Attrs;
  transform: Matrix;
  stops: readonly { offset: number; attrs: Attrs }[];
}

export interface Shadow {
  dx: number;
  dy: number;
  blur: number;
  color: string;
  opacity: number;
}
export interface FilterPass {
  blur: number;
  shadow: Shadow | null;
}

export interface SvgDrawing {
  title: string | null;
  viewBox: ViewBox;
  stretch: boolean;
  root: GroupNode;
  leaves: readonly (ShapeNode | TextNode)[];
  moving: boolean;
  gradients: ReadonlyMap<string, Gradient>;
  clips: ReadonlyMap<string, GroupNode>;
  filters: ReadonlyMap<string, readonly FilterPass[]>;
}

const SHAPES: ReadonlySet<string> = new Set(SHAPE_TAGS);

const elementsOf = (element: MarkupElement): MarkupElement[] => element.children.filter((c): c is MarkupElement => typeof c !== "string");
const textOf = (element: MarkupElement): string => element.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const linkOf = (attrs: Attrs): string | null => /^#(.+)$/.exec(attrs.get("href") ?? attrs.get("xlink:href") ?? "")?.[1] ?? null;
const squeeze = (text: string): string => text.replace(/\s+/g, " ");

class Builder {
  readonly leaves: (ShapeNode | TextNode)[] = [];
  private readonly byId = new Map<string, MarkupElement>();
  private built = 0;
  private points = 0;
  private animations = 0;
  private filtered = 0;

  constructor(private readonly source: MarkupElement, private readonly viewBox: ViewBox) {
    this.index(source);
  }

  get moving(): boolean {
    return this.animations > 0;
  }

  private index(element: MarkupElement): void {
    const id = element.attrs.get("id");
    if (id && !this.byId.has(id)) this.byId.set(id, element);
    for (const child of elementsOf(element)) this.index(child);
  }

  private all(tag: RegExp, element = this.source): [string, MarkupElement][] {
    return [...this.byId].filter(([, e]) => tag.test(e.tag) && e !== element);
  }

  private base(element: MarkupElement): NodeBase {
    const attrs = inlineStyle(element.attrs);
    const animations = elementsOf(element)
      .filter((child) => ANIMATION_TAGS.has(child.tag))
      .map((child) => parseAnimation(child, attrs, (motion) => this.motionPath(motion)))
      .filter((animation) => animation !== null);
    this.animations += animations.length;
    if (this.animations > SVG_LIMITS.animations) throw new MarkupError("too many animations");
    if (reference(attrs.get("filter")) && ++this.filtered > SVG_LIMITS.filtered) throw new MarkupError("too many filtered elements");
    return { attrs, transform: parseTransform(attrs.get("transform")), animations };
  }

  private motionPath(element: MarkupElement): readonly Point[] {
    const link = elementsOf(element).find((child) => child.tag === "mpath");
    const target = link ? this.byId.get(linkOf(link.attrs) ?? "") : undefined;
    const attrs = target?.attrs ?? new Map([["d", element.attrs.get("path") ?? ""]]);
    const tag = target && SHAPES.has(target.tag) ? (target.tag as ShapeTag) : "path";
    return this.count(outline(tag, attrs, this.viewBox))[0]?.points ?? [];
  }

  private count(subpaths: Subpath[]): Subpath[] {
    this.points += subpaths.reduce((sum, s) => sum + s.points.length, 0);
    if (this.points > SVG_LIMITS.points) throw new MarkupError("too detailed");
    return subpaths;
  }

  private step(): void {
    if (++this.built > SVG_LIMITS.elements) throw new MarkupError("too many elements");
  }

  group(element: MarkupElement, using: readonly string[] = []): GroupNode {
    this.step();
    return { kind: "group", ...this.base(element), children: this.children(element, using) };
  }

  private children(element: MarkupElement, using: readonly string[]): SvgNode[] {
    return elementsOf(element)
      .map((child) => this.node(child, using))
      .filter((node) => node !== null);
  }

  private node(element: MarkupElement, using: readonly string[]): SvgNode | null {
    if (element.tag === "g") return this.group(element, using);
    if (element.tag === "use") return this.use(element, using);
    if (element.tag === "text") {
      this.step();
      return this.leaf({ kind: "text", ...this.base(element), order: this.leaves.length, runs: this.runs(element) });
    }
    if (!SHAPES.has(element.tag)) return null;
    this.step();
    const base = this.base(element);
    const tag = element.tag as ShapeTag;
    return this.leaf({ kind: "shape", ...base, tag, order: this.leaves.length, subpaths: this.count(outline(tag, base.attrs, this.viewBox)) });
  }

  private leaf<T extends ShapeNode | TextNode>(node: T): T {
    this.leaves.push(node);
    return node;
  }

  private use(element: MarkupElement, using: readonly string[]): GroupNode | null {
    const id = linkOf(element.attrs);
    const target = id === null ? undefined : this.byId.get(id);
    if (id === null || !target || using.includes(id)) return null;
    this.step();
    const { attrs, transform, animations } = this.base(element);
    const inside = [...using, id];
    const at = transformStep("translate", [numberOr(attrs.get("x"), 0), numberOr(attrs.get("y"), 0)]);
    if (target.tag !== "symbol") {
      const child = this.node(target, inside);
      return child && { kind: "group", attrs, animations, transform: multiply(transform, at), children: [child] };
    }
    const symbol = this.group(target, inside);
    const box = parseViewBox(target.attrs);
    const width = numberOr(attrs.get("width"), box?.[2] ?? 0);
    const height = numberOr(attrs.get("height"), box?.[3] ?? 0);
    const scale = box ? Math.min(width / box[2], height / box[3]) : 1;
    const fit = box
      ? multiply(transformStep("translate", [(width - box[2] * scale) / 2, (height - box[3] * scale) / 2]), multiply(transformStep("scale", [scale]), transformStep("translate", [-box[0], -box[1]])))
      : transformStep("translate", []);
    return { kind: "group", attrs, animations, transform: multiply(multiply(transform, at), fit), children: [symbol] };
  }

  private runs(element: MarkupElement): TextRun[] {
    const position = new Map([...element.attrs].filter(([name]) => name === "x" || name === "y" || name === "dx" || name === "dy"));
    const runs: TextRun[] = [];
    const add = (text: string, attrs: Attrs) => {
      const last = runs[runs.length - 1];
      const spaced = !last || last.text.endsWith(" ") || attrs.has("x") ? squeeze(text).trimStart() : squeeze(text);
      if (spaced) runs.push({ text: spaced, attrs: runs.length === 0 ? new Map([...position, ...attrs]) : attrs });
    };
    for (const child of element.children) {
      if (typeof child === "string") add(child, new Map());
      else if (child.tag === "tspan") {
        this.step();
        add(textOf(child), inlineStyle(child.attrs));
      }
    }
    const last = runs[runs.length - 1];
    if (last) last.text = last.text.trimEnd();
    return runs;
  }

  gradients(): Map<string, Gradient> {
    const resolve = (element: MarkupElement, seen: readonly MarkupElement[]): { attrs: Map<string, string>; stops: MarkupElement[] } => {
      const next = this.byId.get(linkOf(element.attrs) ?? "");
      const inherited = next && !seen.includes(next) ? resolve(next, [...seen, next]) : { attrs: new Map<string, string>(), stops: [] };
      const stops = elementsOf(element).filter((child) => child.tag === "stop");
      return { attrs: new Map([...inherited.attrs, ...element.attrs]), stops: stops.length > 0 ? stops : inherited.stops };
    };
    return new Map(
      this.all(/^(?:linear|radial)Gradient$/).map(([id, element]) => {
        const { attrs, stops } = resolve(element, [element]);
        let offset = 0;
        const ordered = stops.map((stop) => {
          offset = Math.min(1, Math.max(offset, fraction(stop.attrs.get("offset"), 0)));
          return { offset, attrs: inlineStyle(stop.attrs) };
        });
        return [id, { radial: element.tag === "radialGradient", userSpace: attrs.get("gradientUnits") === "userSpaceOnUse", attrs, transform: parseTransform(attrs.get("gradientTransform")), stops: ordered }];
      }),
    );
  }

  clips(): Map<string, GroupNode> {
    const drawn = this.leaves.length;
    const clips = new Map(this.all(/^clipPath$/).map(([id, element]) => [id, this.group(element)]));
    this.leaves.length = drawn;
    return clips;
  }

  filters(): Map<string, readonly FilterPass[]> {
    return new Map(this.all(/^filter$/).map(([id, element]) => [id, filterPasses(element)]));
  }
}

export function shapeBounds(drawing: SvgDrawing, view: Matrix): PxRect | null {
  const corners: Point[] = [];
  const visit = (node: SvgNode, parent: Matrix): void => {
    if (node.animations.some((animation) => animation.kind === "path")) return;
    const matrix = multiply(parent, node.transform);
    if (node.kind === "group") node.children.forEach((child) => visit(child, matrix));
    if (node.kind !== "shape" || node.subpaths.length === 0) return;
    const { x, y, w, h } = boundsOf(node.subpaths.map((s) => s.points));
    for (const corner of [{ x, y }, { x: x + w, y }, { x, y: y + h }, { x: x + w, y: y + h }]) corners.push(applyMatrix(matrix, corner));
  };
  visit(drawing.root, view);
  return corners.length > 0 ? boundsOf([corners]) : null;
}

const PLAIN: readonly FilterPass[] = [{ blur: 0, shadow: null }];

function filterPasses(filter: MarkupElement): readonly FilterPass[] {
  const results = new Map<string, readonly FilterPass[]>([["SourceGraphic", PLAIN]]);
  let last = PLAIN;
  const input = (element: MarkupElement) => results.get(element.attrs.get("in") ?? "") ?? last;
  for (const primitive of elementsOf(filter)) {
    const deviation = Math.max(0, numbers(primitive.attrs.get("stdDeviation"))[0] ?? 0);
    if (primitive.tag === "feGaussianBlur") {
      last = input(primitive).map((pass) => ({ ...pass, blur: Math.hypot(pass.blur, deviation) }));
    } else if (primitive.tag === "feDropShadow") {
      const attrs = inlineStyle(primitive.attrs);
      const shadow: Shadow = {
        dx: numberOr(attrs.get("dx"), 2),
        dy: numberOr(attrs.get("dy"), 2),
        blur: deviation,
        color: attrs.get("flood-color") ?? "black",
        opacity: fraction(attrs.get("flood-opacity"), 1),
      };
      last = input(primitive).map((pass) => ({ ...pass, shadow }));
    } else if (primitive.tag === "feMerge") {
      last = elementsOf(primitive).filter((node) => node.tag === "feMergeNode").flatMap((node) => input(node)).slice(0, 6);
    } else {
      continue;
    }
    const name = primitive.attrs.get("result");
    if (name) results.set(name, last);
  }
  return last;
}

export function parseSvg(code: string): SvgDrawing | null {
  try {
    const source = parseMarkup(code, SVG_LIMITS);
    const viewBox = parseViewBox(source.attrs);
    if (source.tag !== "svg" || !viewBox) return null;
    const builder = new Builder(source, viewBox);
    const root = builder.group({ ...source, attrs: new Map([...source.attrs].filter(([name]) => name !== "transform")) });
    if (builder.leaves.length === 0) return null;
    const title = elementsOf(source).find((child) => child.tag === "title");
    return {
      title: title ? squeeze(textOf(title)).trim() || null : null,
      viewBox,
      stretch: source.attrs.get("preserveAspectRatio")?.trim() === "none",
      root,
      clips: builder.clips(),
      gradients: builder.gradients(),
      filters: builder.filters(),
      leaves: builder.leaves,
      moving: builder.moving,
    };
  } catch (error) {
    if (error instanceof MarkupError) return null;
    throw error;
  }
}
