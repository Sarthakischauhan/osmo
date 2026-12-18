// The label pill ("Click · the Send button"): Osmo's panel style drawn into a texture, floating in with a slight tilt
// beside the point the agent acts on, and kept on screen.

import * as THREE from "three";
import { placeBox } from "../layout";
import { RADIUS } from "../theme";
import { PILL_FADE_OUT_MS, floatIn, envelope } from "../timeline";
import type { Point } from "../types";
import { createSurface, drawDot, drawPanel, font, measureText, type Surface } from "../textures";
import { Effect } from "./effect";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";

const HEIGHT = 28;
const PAD_X = 11;
const DOT_SPACE = 16;
const SHADOW_PAD = 10; // room around the panel for its drop shadow
const FONT_SIZE = 13;

export interface PillOptions {
  /** The pill shows from `start` until `holdUntil`, then fades. */
  holdUntil: number;
  /** Gap from the anchor, px (to the right and below, flipping near edges). */
  offsetX?: number;
  offsetY?: number;
  /** Puts the pill's top-left (CSS px) exactly, given its size, instead of beside the anchor (annotation labels). */
  place?: (size: { width: number; height: number }) => Point;
}

export class PillEffect extends Effect {
  private readonly surface: Surface;
  private readonly mesh: THREE.Mesh;
  private readonly base = new THREE.Vector3();
  private readonly holdUntil: number;
  private readonly tiltSign: number;

  constructor(private readonly stage: Stage, text: string, anchor: Point, start: number, opts: PillOptions) {
    const textWidth = Math.ceil(measureText(text, font(FONT_SIZE)));
    const w = PAD_X * 2 + DOT_SPACE + textWidth;
    const surface = createSurface(w + SHADOW_PAD * 2, HEIGHT + SHADOW_PAD * 2, stage.dpr);
    const { ctx } = surface;
    drawPanel(ctx, SHADOW_PAD, w, HEIGHT, stage.theme, RADIUS);
    drawDot(ctx, SHADOW_PAD + PAD_X + 3, SHADOW_PAD + HEIGHT / 2, 3);
    ctx.font = font(FONT_SIZE);
    ctx.fillStyle = stage.theme.foreground;
    ctx.textBaseline = "middle";
    ctx.fillText(text, SHADOW_PAD + PAD_X + DOT_SPACE, SHADOW_PAD + HEIGHT / 2 + 0.5);
    surface.texture.needsUpdate = true;

    const mesh = texturedPlane(surface.texture, surface.width, surface.height, LAYER.pill);
    super(mesh, start);
    this.surface = surface;
    this.mesh = mesh;
    this.holdUntil = opts.holdUntil;

    const size = { width: w, height: HEIGHT };
    const place = opts.place
      ? { ...opts.place(size), flippedX: false }
      : placeBox(anchor, size, stage, { offsetX: opts.offsetX ?? 24, offsetY: opts.offsetY ?? 22 });
    // Plane is centered; the panel's center is the placement's center.
    toWorld(stage, place.x + w / 2, place.y + HEIGHT / 2, 4, this.base);
    this.tiltSign = place.flippedX ? -1 : 1;
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const f = floatIn(elapsed, this.stage.reducedMotion);
    const hold = envelope(elapsed, 0, this.holdUntil - this.start, PILL_FADE_OUT_MS);
    const alpha = f.alpha * hold * this.cutAlpha(time);
    const m = this.mesh;
    m.visible = alpha > 0.001;
    (m.material as THREE.MeshBasicMaterial).opacity = alpha;
    m.position.set(this.base.x, this.base.y - f.lift, this.base.z);
    // Swings in about its vertical axis from the side nearest the cursor, and tips back a little.
    m.rotation.set(-f.tilt * 0.5, -this.tiltSign * f.tilt, 0);
    const done = elapsed > this.holdUntil - this.start + PILL_FADE_OUT_MS;
    return !done && !this.isCutDone(time);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.surface.texture.dispose();
  }
}
