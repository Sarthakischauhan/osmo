// The contract between whoever reports the agent's screen actions (the Electron app) and the renderer that draws them.

/** A point on the overlay, normalized to 0..1 of its width and height (0,0 is the top left). */
export interface Point {
  x: number;
  y: number;
}

export type OverlayAction =
  | { kind: "click"; x: number; y: number; button?: "left" | "right"; label?: string }
  | { kind: "type"; text: string; label?: string; pointer?: Point }
  | { kind: "key"; keys: string[]; label?: string; pointer?: Point }
  | { kind: "scroll"; amount: number; label?: string; pointer?: Point }
  | { kind: "look" }
  | Annotation;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Accent = "indigo" | "amber" | "green" | "red" | "white";

export interface ChartSeries {
  name: string;
  points: { x: string; y: number }[];
}

export interface DiagramNode {
  id: string;
  label: string;
  shape?: "box" | "pill" | "diamond" | "circle";
  accent?: Accent;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
}

export type Annotation =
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
  reducedMotion?: boolean;
  autoRender?: boolean;
  now?: () => number;
  cursorStyle?: "arrow" | "buddy";
}

export interface ActionOverlay {
  readonly supported: boolean;
  play(action: OverlayAction): void;
  clear(): void;
  resize(width: number, height: number, pixelRatio?: number): void;
  renderAt(time: number): void;
  dispose(): void;
}
