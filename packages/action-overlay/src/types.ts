// The contract between whoever reports the agent's screen actions (the Electron app) and the renderer that draws them.

/** A point on the overlay, normalized to 0..1 of its width and height (0,0 is the top left). */
export interface Point {
  x: number;
  y: number;
}

/** What the agent is doing on the screen, as the overlay draws it. `label` is the agent's own name for what it acts
 * on ("the Send button"); `pointer` is where the real mouse pointer is, for actions that have no point of their own. */
export type OverlayAction =
  | { kind: "click"; x: number; y: number; button?: "left" | "right"; label?: string }
  | { kind: "type"; text: string; label?: string; pointer?: Point }
  | { kind: "key"; keys: string[]; label?: string; pointer?: Point }
  | { kind: "scroll"; amount: number; label?: string; pointer?: Point }
  | { kind: "look" }
  | Annotation;

/** A rectangle on the overlay, normalized to 0..1 like `Point` (x, y is its top left). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The accent an annotation is drawn in. Indigo is Osmo's; the others are for "careful" (amber), "good" (green),
 * "wrong" (red) and plain chalk (white). */
export type Accent = "indigo" | "amber" | "green" | "red" | "white";

/** One data series, the same shape as the chart widget's (`@osmo/widgets` chartPropsSchema). */
export interface ChartSeries {
  name: string;
  points: { x: string; y: number }[];
}

export interface DiagramNode {
  id: string;
  label: string;
  /** box (default), pill (rounded ends: a start or end), diamond (a decision), circle. */
  shape?: "box" | "pill" | "diamond" | "circle";
  accent?: Accent;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
}

/**
 * What the agent draws on the screen to explain or show something, without touching it (Clicky-style teaching): it
 * points at a thing, rings a region, draws an arrow, sketches, draws anything it can write as SVG, or lays a diagram or a chart over
 * the page. Each draws itself on (strokes are traced, boxes and bars grow), stays `holdMs` (clamped to 1..30 s,
 * a default per kind) and fades; `clear()` fades them all.
 */
export type Annotation =
  /** The cursor flies to the point on an arc, turning to face where it goes, and a speech bubble shows `label`. No click. */
  | { kind: "point"; x: number; y: number; label?: string; holdMs?: number }
  /** A region traced round: a box, a circle (ellipse) round it, an underline below it, or a window frame (title bar
   * chip with `label` as the window's name, for a browser or app window or a widget). */
  | { kind: "highlight"; rect: Rect; shape?: "box" | "circle" | "underline" | "window"; label?: string; accent?: Accent; holdMs?: number }
  /** A hand-drawn curved arrow from one point to another, with an optional label at its tail. */
  | { kind: "arrow"; from: Point; to: Point; label?: string; accent?: Accent; holdMs?: number }
  /** Freehand strokes (each a list of points), traced in order. */
  | { kind: "sketch"; strokes: Point[][]; label?: string; accent?: Accent; holdMs?: number }
  /** A drawing the agent wrote as SVG code (`parseSvg` in svg/document.ts says what it may hold), drawn on, then moving
   * if it has animations. It goes in `rect`, or `height` of the screen tall with its `anchor` (viewBox units, default its
   * middle) exactly at `at` (default the middle of the screen). */
  | { kind: "svg"; code: string; rect?: Rect; at?: Point; anchor?: [number, number]; height?: number; label?: string; holdMs?: number }
  /** A flow diagram: boxes laid out in layers (`direction` right or down), drawn on node by node, edges traced after
   * their nodes. Shown in `rect` (default: the middle of the screen) on a translucent board with `title`. */
  | { kind: "diagram"; nodes: DiagramNode[]; edges: DiagramEdge[]; direction?: "right" | "down"; title?: string; rect?: Rect; holdMs?: number }
  /** A chart over the page: 3D bars rising, a line tracing on, or a donut sweeping round, with axis labels. */
  | { kind: "chart"; chart: "bar" | "line" | "pie"; series: ChartSeries[]; title?: string; unit?: string; rect?: Rect; holdMs?: number };

export type AnnotationKind = Annotation["kind"];

export type OverlayTheme = "dark" | "light";

export interface OverlayOptions {
  theme?: OverlayTheme;
  /** Fewer, shorter animations (prefers-reduced-motion). */
  reducedMotion?: boolean;
  /** Draw on every animation frame (default). False: nothing draws until `renderAt` is called (tests, screenshots). */
  autoRender?: boolean;
  /** The clock animations run on, ms. Defaults to performance.now. */
  now?: () => number;
  /** The agent's cursor: a 3D arrow pointer ("arrow", default) or a glossy rounded indigo triangle ("buddy", like
   * Clicky's companion cursor). Both keep the tip on the exact target pixel. */
  cursorStyle?: "arrow" | "buddy";
}

export interface ActionOverlay {
  /** False when the canvas has no WebGL: every call is then a no-op, so a caller never has to check. */
  readonly supported: boolean;
  /** Start drawing one action. A new action takes over from the last one where it is, so nothing jumps. */
  play(action: OverlayAction): void;
  /** Fade everything out (the agent stopped). */
  clear(): void;
  /** The canvas changed size: CSS pixels and device pixel ratio. */
  resize(width: number, height: number, pixelRatio?: number): void;
  /** Draw the frame at `time` (ms on the overlay's clock); with autoRender off, the only way anything draws. */
  renderAt(time: number): void;
  dispose(): void;
}
