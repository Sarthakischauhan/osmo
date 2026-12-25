// The overlay: owns the WebGL renderer, the scene and the agent's cursor, turns each played action into effects, and
// draws frames (on its own animation loop, only while something is moving, or on request with renderAt).

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { labelText, plainLabel } from "./text";
import { themeTokens } from "./theme";
import {
  ANNOTATION_FADE_MS,
  ANNOTATION_HOLD_MS,
  BUBBLE_DELAY_MS,
  CLEAR_FADE_MS,
  INPUT_LEAD_MS,
  PILL_HOLD_AFTER_MS,
  REPLACE_FADE_MS,
  keyTiming,
  scrollDuration,
  typingTiming,
} from "./timeline";
import { CursorTrack } from "./track";
import type { ActionOverlay, Annotation, OverlayAction, OverlayOptions, Point } from "./types";
import { ArrowEffect } from "./scene/arrow";
import { BubbleEffect } from "./scene/bubble";
import { ChartEffect } from "./scene/chart";
import { CursorView } from "./scene/cursor";
import { DiagramEffect } from "./scene/diagram";
import type { Effect } from "./scene/effect";
import { EdgeGlowEffect } from "./scene/edges";
import { HighlightEffect } from "./scene/highlight";
import { KeycapsEffect } from "./scene/keycaps";
import { PillEffect } from "./scene/pill";
import { RippleEffect } from "./scene/ripple";
import { ScrollEffect } from "./scene/scroll";
import { SketchEffect } from "./scene/sketch";
import { FOV_DEGREES, cameraDistance, type Stage } from "./scene/stage";
import { SvgEffect } from "./scene/svg";
import { TypingEffect } from "./scene/typing";
import { createSoftDotTexture } from "./textures";

/** Effects that replace an earlier one of their kind (a new label pill fades out the old one, and so on). The board is
 * the one diagram or chart on screen; the bubble is a point's speech bubble. */
type Slot = "pill" | "card" | "keys" | "scroll" | "board" | "bubble";

/** At most this many traced annotations (rings, arrows, sketches, SVG drawings) at once: the oldest fades for a new one. */
const MAX_ANNOTATIONS = 8;

const unsupported: ActionOverlay = Object.freeze({
  supported: false,
  play() {},
  clear() {},
  resize() {},
  renderAt() {},
  dispose() {},
});

function defaultClock(): () => number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") return () => performance.now();
  return () => Date.now();
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const unit = (v: number): number => Math.min(1, Math.max(0, v));

/** Creates the overlay on `canvas`. Returns an inert overlay (`supported: false`) when WebGL is unavailable. Never throws. */
export function createActionOverlay(canvas: HTMLCanvasElement, options: OverlayOptions = {}): ActionOverlay {
  try {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      depth: true,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) return unsupported;
    return new Overlay(canvas, gl, options);
  } catch {
    return unsupported;
  }
}

class Overlay implements ActionOverlay {
  readonly supported = true;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly environment: THREE.WebGLRenderTarget;
  private readonly stage: Stage;
  private readonly cursor: CursorView;
  private readonly track = new CursorTrack();
  private readonly now: () => number;
  private readonly autoRender: boolean;
  private effects: Effect[] = [];
  private slots = new Map<Slot, Effect>();
  /** The traced annotations on screen, oldest first. */
  private annotations: Effect[] = [];
  private frame: number | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, options: OverlayOptions) {
    this.now = options.now ?? defaultClock();
    this.autoRender = options.autoRender ?? true;

    this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true, premultipliedAlpha: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.NoToneMapping;

    // Studio lighting: a soft room for reflections (it is what gives the clearcoat its sheen), a sky/ground fill, and
    // a key light from the top left like the light desktop UI shadows assume.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.75;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6366f1, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-0.6, 0.9, 1.2);
    this.scene.add(key);

    const width = canvas.clientWidth || canvas.width || 1;
    const height = canvas.clientHeight || canvas.height || 1;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    this.camera = new THREE.PerspectiveCamera(FOV_DEGREES, width / height, 1, 20000);
    this.stage = {
      width,
      height,
      dpr: Math.min(2, dpr),
      distance: cameraDistance(height),
      theme: themeTokens(options.theme),
      reducedMotion: options.reducedMotion ?? false,
      softDot: createSoftDotTexture(),
    };
    this.cursor = new CursorView(this.stage, options.cursorStyle === "buddy" ? "buddy" : "arrow");
    this.scene.add(...this.cursor.objects);
    this.resize(width, height, dpr);
  }

  // --------------------------------------------------------------------------------------------- public API

  play(action: OverlayAction): void {
    if (this.disposed || !action || typeof action !== "object") return;
    const t = this.now();
    try {
      switch (action.kind) {
        case "click":
          this.playClick(action, t);
          break;
        case "type":
          this.playType(action, t);
          break;
        case "key":
          this.playKey(action, t);
          break;
        case "scroll":
          this.playScroll(action, t);
          break;
        case "look":
          this.add(new EdgeGlowEffect(this.stage, t));
          break;
        case "point":
          this.playPoint(action, t);
          break;
        case "highlight":
        case "arrow":
        case "sketch":
        case "svg":
        case "diagram":
        case "chart":
          this.playAnnotation(action, t);
          break;
        default:
          return;
      }
    } catch {
      // A malformed action or a failed texture never takes the overlay down.
      return;
    }
    this.wake();
  }

  clear(): void {
    if (this.disposed) return;
    const t = this.now();
    this.track.hide(t);
    for (const e of this.effects) e.cut(t, CLEAR_FADE_MS);
    this.wake();
  }

  resize(width: number, height: number, pixelRatio?: number): void {
    if (this.disposed || !finite(width) || !finite(height) || width <= 0 || height <= 0) return;
    const ratio = Math.min(2, finite(pixelRatio) && pixelRatio > 0 ? pixelRatio : this.stage.dpr);
    this.stage.width = width;
    this.stage.height = height;
    this.stage.dpr = ratio;
    this.stage.distance = cameraDistance(height);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.near = 1;
    this.camera.far = this.stage.distance * 4;
    this.camera.position.set(0, 0, this.stage.distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.wake();
  }

  renderAt(time: number): void {
    if (this.disposed || !finite(time)) return;
    this.draw(time);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    for (const e of this.effects) {
      this.scene.remove(e.object);
      e.dispose();
    }
    this.effects = [];
    this.annotations = [];
    this.slots.clear();
    this.cursor.dispose();
    this.stage.softDot.dispose();
    this.environment.dispose();
    this.renderer.dispose();
  }

  // --------------------------------------------------------------------------------------------- actions

  private px(p: Point): Point {
    return { x: unit(p.x) * this.stage.width, y: unit(p.y) * this.stage.height };
  }

  private playClick(a: Extract<OverlayAction, { kind: "click" }>, t: number): void {
    if (!finite(a.x) || !finite(a.y)) return;
    const target = this.px(a);
    // The cursor leaves whatever it was pointing at, so its speech bubble goes too.
    this.replace("bubble", null, t);
    const arrival = this.track.moveTo(target, t, { reducedMotion: this.stage.reducedMotion, viewport: this.stage });
    // The press, ripple and real click all land at arrival (which is never later than CLICK_LEAD_MS).
    this.track.press(arrival);
    this.add(new RippleEffect(this.stage, target, arrival, a.button === "right"));
    this.showLabel(a, target, t, arrival + PILL_HOLD_AFTER_MS);
  }

  private playType(a: Extract<OverlayAction, { kind: "type" }>, t: number): void {
    if (typeof a.text !== "string" || a.text.length === 0) return;
    const anchor = this.anchorFor(a.pointer, t);
    const revealAt = t + INPUT_LEAD_MS;
    const timing = typingTiming(Array.from(a.text).length, this.stage.reducedMotion);
    this.track.keepAlive(revealAt + timing.endMs);
    const header = labelText(a) ?? "Typing";
    this.replace("pill", null, t);
    this.replace("card", new TypingEffect(this.stage, a.text, header, anchor, t, revealAt), t);
  }

  private playKey(a: Extract<OverlayAction, { kind: "key" }>, t: number): void {
    if (!Array.isArray(a.keys) || a.keys.length === 0) return;
    const keys = a.keys.filter((k): k is string => typeof k === "string");
    if (keys.length === 0) return;
    const anchor = this.anchorFor(a.pointer, t);
    const pressAt = t + INPUT_LEAD_MS;
    this.track.keepAlive(pressAt + keyTiming(keys.length, this.stage.reducedMotion).endMs);
    this.replace("keys", new KeycapsEffect(this.stage, keys, anchor, t, pressAt), t);
    // Above the pointer: the keycaps take the space below it.
    this.showLabel(a, anchor, t, pressAt + 1100, -44);
  }

  private playScroll(a: Extract<OverlayAction, { kind: "scroll" }>, t: number): void {
    if (!finite(a.amount) || a.amount === 0) return;
    const anchor = this.anchorFor(a.pointer, t);
    const scrollAt = t + INPUT_LEAD_MS;
    const end = scrollAt + scrollDuration(a.amount, this.stage.reducedMotion);
    this.track.keepAlive(end);
    this.replace("scroll", new ScrollEffect(this.stage, a.amount, anchor, t, scrollAt), t);
    this.showLabel(a, anchor, t, end);
  }

  /** A point: the cursor flies to the target on a long arc, facing where it goes and swooping, with no click; then a
   * speech bubble beside it says the agent's label, and the cursor stays while the bubble does. */
  private playPoint(a: Extract<OverlayAction, { kind: "point" }>, t: number): void {
    if (!finite(a.x) || !finite(a.y)) return;
    const target = this.px(a);
    const arrival = this.track.flyTo(target, t, { reducedMotion: this.stage.reducedMotion, viewport: this.stage });
    const hold = holdFor(a);
    this.track.keepAlive(arrival + hold);
    // A click's label pill would now be beside the wrong thing.
    this.replace("pill", null, t);
    const text = plainLabel(a.label);
    const at = arrival + (this.stage.reducedMotion ? 0 : BUBBLE_DELAY_MS);
    this.replace("bubble", text ? new BubbleEffect(this.stage, text, target, at, at + hold) : null, t);
  }

  /** Rings, arrows, sketches and SVG drawings stack (the oldest fading past MAX_ANNOTATIONS); a diagram or chart takes
   * the board, replacing the one before. */
  private playAnnotation(a: Exclude<Annotation, { kind: "point" }>, t: number): void {
    const hold = holdFor(a);
    const stage = this.stage;
    let effect: Effect;
    switch (a.kind) {
      case "diagram":
        this.replace("board", new DiagramEffect(stage, { ...a, holdMs: hold }, t), t);
        return;
      case "chart":
        this.replace("board", new ChartEffect(stage, { ...a, holdMs: hold }, t), t);
        return;
      case "highlight":
        effect = new HighlightEffect(stage, a, t, hold);
        break;
      case "arrow":
        effect = new ArrowEffect(stage, a, t, hold);
        break;
      case "sketch":
        effect = new SketchEffect(stage, a, t, hold);
        break;
      case "svg":
        effect = new SvgEffect(stage, a, t, hold);
        break;
    }
    this.annotations.push(effect);
    while (this.annotations.length > MAX_ANNOTATIONS) this.annotations.shift()!.cut(t, ANNOTATION_FADE_MS);
    this.add(effect);
  }

  /** Where a type, key or scroll action shows: the reported pointer (the cursor moves there), else the cursor, else
   * low in the middle of the screen, where a caption would be. */
  private anchorFor(pointer: Point | undefined, t: number): Point {
    if (pointer && finite(pointer.x) && finite(pointer.y)) {
      const at = this.px(pointer);
      const here = this.track.target;
      if (!here || Math.hypot(here.x - at.x, here.y - at.y) > 2 || !this.track.visible(t)) {
        this.track.moveTo(at, t, { reducedMotion: this.stage.reducedMotion, from: at, viewport: this.stage });
        if (here && Math.hypot(here.x - at.x, here.y - at.y) > 2) this.replace("bubble", null, t);
      }
      this.track.touch(t);
      return at;
    }
    if (this.track.known) {
      this.track.touch(t);
      return this.track.target!;
    }
    return { x: this.stage.width / 2, y: this.stage.height * 0.78 };
  }

  private showLabel(a: OverlayAction, anchor: Point, t: number, holdUntil: number, offsetY?: number): void {
    const text = labelText(a);
    this.replace("pill", text ? new PillEffect(this.stage, text, anchor, t, { holdUntil, offsetY }) : null, t);
  }

  // --------------------------------------------------------------------------------------------- effects

  private add(effect: Effect): void {
    this.effects.push(effect);
    this.scene.add(effect.object);
    // Bring it to its first frame now so it never flashes at a default pose.
    effect.update(effect.start);
  }

  /** Puts `effect` in `slot`, fading out whatever was there. */
  private replace(slot: Slot, effect: Effect | null, t: number): void {
    this.slots.get(slot)?.cut(t, REPLACE_FADE_MS);
    if (effect) {
      this.slots.set(slot, effect);
      this.add(effect);
    } else {
      this.slots.delete(slot);
    }
  }

  // --------------------------------------------------------------------------------------------- drawing

  /** Brings everything to `time` and renders. Returns whether anything is still on screen or still to come. */
  private draw(time: number): boolean {
    const live: Effect[] = [];
    for (const e of this.effects) {
      if (stillShowing(e, time)) live.push(e);
      else {
        this.scene.remove(e.object);
        e.dispose();
        for (const [slot, s] of this.slots) if (s === e) this.slots.delete(slot);
      }
    }
    this.effects = live;
    if (this.annotations.length > 0) this.annotations = this.annotations.filter((e) => live.includes(e));
    this.cursor.update(this.track.frame(time), time);
    this.renderer.render(this.scene, this.camera);
    return live.length > 0 || this.track.visible(time);
  }

  /** Starts the animation loop if it is not running (autoRender only). */
  private wake(): void {
    if (!this.autoRender || this.disposed || this.frame !== null) return;
    if (typeof requestAnimationFrame !== "function") return;
    const tick = () => {
      this.frame = null;
      if (this.disposed) return;
      // Keep going while anything is visible; stop (and leave a cleared canvas) once all has faded.
      if (this.draw(this.now())) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private stop(): void {
    if (this.frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}

function stillShowing(effect: Effect, time: number): boolean {
  try {
    return effect.update(time);
  } catch {
    return false;
  }
}

/** How long an annotation stays once drawn: the agent's `holdMs` (already clamped by parseAnnotation, clamped again
 * here for callers that build actions directly), else the default for its kind. */
function holdFor(a: Annotation): number {
  const h = a.holdMs;
  if (typeof h === "number" && Number.isFinite(h)) return Math.min(30_000, Math.max(1000, h));
  return ANNOTATION_HOLD_MS[a.kind];
}
