// The typing card: the text the agent types, revealed a character at a time with a caret, in Osmo's panel style.
// The card's size is fixed up front (from the widest thing it will show) so it never jumps while text arrives.

import * as THREE from "three";
import { placeBox } from "../layout";
import { typedWindow } from "../text";
import { INDIGO, RADIUS } from "../theme";
import { TYPE_FADE_MS, caretVisible, envelope, floatIn, revealedCount, typingTiming, type TypingTiming } from "../timeline";
import type { Point } from "../types";
import { clearSurface, createSurface, drawDot, drawPanel, font, measureText, type Surface } from "../textures";
import { Effect } from "./effect";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";

const PAD_X = 14;
const HEADER_H = 26;
const BODY_H = 30;
const SHADOW_PAD = 12;
const MIN_W = 180;
const MAX_W = 460;
const HEADER_FONT = font(12, 500);
const BODY_FONT = font(15, 450);
const CARET_W = 1.5;

export class TypingEffect extends Effect {
  private readonly surface: Surface;
  private readonly mesh: THREE.Mesh;
  private readonly base = new THREE.Vector3();
  private readonly chars: string[];
  private readonly timing: TypingTiming;
  private readonly width: number;
  private readonly height = HEADER_H + BODY_H + 6;
  /** Reveal begins here (the real keystrokes follow the overlay by the input lead). */
  private readonly revealAt: number;
  private drawn = "";

  constructor(
    private readonly stage: Stage,
    text: string,
    private readonly header: string,
    anchor: Point,
    start: number,
    revealAt: number,
  ) {
    const chars = Array.from(text);
    const timing = typingTiming(chars.length, stage.reducedMotion);
    // Widest window the reveal will show (sampled, so long text stays cheap).
    let widest = measureText(header, HEADER_FONT) + 16;
    const step = Math.max(1, Math.floor(chars.length / 200));
    for (let n = 0; n <= chars.length; n += step) widest = Math.max(widest, measureText(typedWindow(text, n), BODY_FONT));
    widest = Math.max(widest, measureText(typedWindow(text, chars.length), BODY_FONT));
    const width = Math.round(Math.min(MAX_W, Math.max(MIN_W, widest + PAD_X * 2 + 8)));
    const height = HEADER_H + BODY_H + 6;
    const surface = createSurface(width + SHADOW_PAD * 2, height + SHADOW_PAD * 2, stage.dpr);
    const mesh = texturedPlane(surface.texture, surface.width, surface.height, LAYER.card);
    super(mesh, start);
    this.surface = surface;
    this.mesh = mesh;
    this.chars = chars;
    this.timing = timing;
    this.width = width;
    this.revealAt = revealAt;

    const place = placeBox(anchor, { width, height }, stage, { offsetX: 18, offsetY: 34 });
    toWorld(stage, place.x + width / 2, place.y + height / 2, 4, this.base);
  }

  /** Redraws the texture only when what it shows changes (characters or caret). */
  private draw(count: number, caret: boolean): void {
    const key = `${count}|${caret ? 1 : 0}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const { ctx } = this.surface;
    const { theme } = this.stage;
    clearSurface(this.surface);
    drawPanel(ctx, SHADOW_PAD, this.width, this.height, theme, RADIUS);

    const x0 = SHADOW_PAD + PAD_X;
    drawDot(ctx, x0 + 3, SHADOW_PAD + HEADER_H / 2 + 2, 3);
    ctx.font = HEADER_FONT;
    ctx.fillStyle = theme.muted;
    ctx.textBaseline = "middle";
    ctx.fillText(this.header, x0 + 14, SHADOW_PAD + HEADER_H / 2 + 2.5);

    // A hairline between header and body, in the border color.
    ctx.fillStyle = theme.border;
    ctx.fillRect(SHADOW_PAD + 1, SHADOW_PAD + HEADER_H + 1, this.width - 2, 1);

    const shown = typedWindow(this.chars.join(""), count);
    const baseline = SHADOW_PAD + HEADER_H + 3 + BODY_H / 2;
    ctx.font = BODY_FONT;
    ctx.fillStyle = theme.foreground;
    ctx.fillText(shown, x0, baseline + 0.5);
    if (caret) {
      const cx = x0 + ctx.measureText(shown).width + 2;
      ctx.fillStyle = INDIGO[2];
      ctx.fillRect(Math.round(cx), baseline - 9, CARET_W, 18);
    }
    this.surface.texture.needsUpdate = true;
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const typed = time - this.revealAt;
    const f = floatIn(elapsed, this.stage.reducedMotion);
    const endHold = this.revealAt - this.start + this.timing.endMs - TYPE_FADE_MS;
    const alpha = f.alpha * envelope(elapsed, 0, endHold, TYPE_FADE_MS) * this.cutAlpha(time);
    const m = this.mesh;
    m.visible = alpha > 0.001;
    if (m.visible) this.draw(revealedCount(this.chars.length, typed, this.timing), caretVisible(Math.max(0, typed), this.timing));
    (m.material as THREE.MeshBasicMaterial).opacity = alpha;
    m.position.set(this.base.x, this.base.y - f.lift, this.base.z);
    m.rotation.set(-f.tilt * 0.6, -f.tilt * 0.35, 0);
    return elapsed <= endHold + TYPE_FADE_MS && !this.isCutDone(time);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.surface.texture.dispose();
  }
}
