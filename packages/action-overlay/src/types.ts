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
  | { kind: "look" };

export type OverlayTheme = "dark" | "light";

export interface OverlayOptions {
  theme?: OverlayTheme;
  /** Fewer, shorter animations (prefers-reduced-motion). */
  reducedMotion?: boolean;
  /** Draw on every animation frame (default). False: nothing draws until `renderAt` is called (tests, screenshots). */
  autoRender?: boolean;
  /** The clock animations run on, ms. Defaults to performance.now. */
  now?: () => number;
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
