// A point's speech bubble: what the agent says about the thing its cursor rests on ("This is where you add a card"),
// in Osmo's panel style with a small tail pointing back at the cursor. It wraps to at most 3 lines about 280 px wide,
// sits beside the cursor (flipping to its left near the right edge), and pops out of its tail when the cursor lands.

import * as THREE from "three";
import { placeBubble } from "../layout";
import { wrapText } from "../text";
import { createSurface, drawBubble, font, measureText, type Surface } from "../textures";
import { BUBBLE_FADE_OUT_MS, easeOutBack, envelope, floatIn } from "../timeline";
import type { Point } from "../types";
import { Effect } from "./effect";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";

const MAX_WIDTH = 280;
const MAX_LINES = 3;
const PAD_X = 12;
const PAD_Y = 9;
const LINE_H = 19;
const TAIL = 9;
const SHADOW_PAD = 14;
const FONT = font(14, 500);

export class BubbleEffect extends Effect {
  private readonly surface: Surface;
  private readonly mesh: THREE.Mesh;
  private readonly group: THREE.Group;
  private readonly base = new THREE.Vector3();
  private readonly holdUntil: number;
  private readonly tiltSign: number;

  /** Shows `text` beside the cursor resting at `tip` from `start` until `holdUntil`, then fades. */
  constructor(private readonly stage: Stage, text: string, tip: Point, start: number, holdUntil: number) {
    const lines = wrapText(text, MAX_WIDTH - PAD_X * 2, (s) => measureText(s, FONT), MAX_LINES);
    const textWidth = Math.ceil(Math.max(0, ...lines.map((l) => measureText(l, FONT))));
    const w = Math.max(44, textWidth + PAD_X * 2);
    const h = lines.length * LINE_H + PAD_Y * 2;
    const place = placeBubble(tip, { width: w, height: h }, stage);

    // The texture holds the body, the tail on one side and room for the shadow all round.
    const left = SHADOW_PAD + (place.tailSide === "left" ? TAIL : 0);
    const surface = createSurface(w + TAIL + SHADOW_PAD * 2, h + SHADOW_PAD * 2, stage.dpr);
    const { ctx } = surface;
    drawBubble(ctx, left, SHADOW_PAD, w, h, stage.theme, { side: place.tailSide, y: place.tailY, length: TAIL });
    ctx.font = FONT;
    ctx.fillStyle = stage.theme.foreground;
    ctx.textBaseline = "middle";
    lines.forEach((line, i) => ctx.fillText(line, left + PAD_X, SHADOW_PAD + PAD_Y + LINE_H * (i + 0.5) + 0.5));
    surface.texture.needsUpdate = true;

    const mesh = texturedPlane(surface.texture, surface.width, surface.height, LAYER.bubble);
    // The group sits at the tail's point, so the bubble grows out of it; the mesh is offset to put the body in place.
    const group = new THREE.Group();
    group.add(mesh);
    super(group, start);
    this.surface = surface;
    this.mesh = mesh;
    this.group = group;
    this.holdUntil = holdUntil;
    this.tiltSign = place.tailSide === "left" ? 1 : -1;

    const tailX = place.tailSide === "left" ? place.x - TAIL : place.x + w + TAIL;
    const tailY = place.y + place.tailY;
    toWorld(stage, tailX, tailY, 5, this.base);
    // Texture center relative to the tail point, in px (y down), then to world (y up).
    const texLeft = place.x - left;
    const texTop = place.y - SHADOW_PAD;
    mesh.position.set(texLeft + surface.width / 2 - tailX, -(texTop + surface.height / 2 - tailY), 0);
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const reduced = this.stage.reducedMotion;
    const f = floatIn(elapsed, reduced);
    const hold = envelope(elapsed, 0, this.holdUntil - this.start, BUBBLE_FADE_OUT_MS);
    const alpha = f.alpha * hold * this.cutAlpha(time);
    this.group.visible = alpha > 0.001;
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = alpha;
    // Pops out of the tail: from 70% to full size with a little overshoot.
    const k = reduced ? 1 : 0.7 + 0.3 * easeOutBack(Math.min(1, Math.max(0, elapsed / 300)), 1.6);
    this.group.scale.set(k, k, 1);
    this.group.position.set(this.base.x, this.base.y - f.lift * 0.5, this.base.z);
    this.group.rotation.set(-f.tilt * 0.3, -this.tiltSign * f.tilt * 0.6, 0);
    const done = elapsed > this.holdUntil - this.start + BUBBLE_FADE_OUT_MS;
    return !done && !this.isCutDone(time);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.surface.texture.dispose();
  }
}
