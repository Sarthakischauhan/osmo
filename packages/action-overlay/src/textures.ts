// 2D-canvas drawing for the overlay's flat parts (pills, the typing card, keycap legends, soft glows), uploaded as
// textures. Everything is drawn at the device pixel ratio so text is as crisp as the rest of the desktop.

import * as THREE from "three";
import { FONT_FAMILY, INDIGO, RADIUS, type ThemeTokens } from "./theme";

export interface Surface {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  /** CSS px. */
  width: number;
  height: number;
  dpr: number;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }
  return new OffscreenCanvas(width, height);
}

/** A canvas of `width` x `height` CSS px at `dpr`, with its context scaled so drawing code works in CSS px. */
export function createSurface(width: number, height: number, dpr: number): Surface {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  const canvas = makeCanvas(Math.ceil(w * dpr), Math.ceil(h * dpr));
  const ctx = canvas.getContext("2d") as Ctx2D | null;
  if (!ctx) throw new Error("2d canvas unavailable");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const texture = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return { canvas, ctx, texture, width: w, height: h, dpr };
}

export function clearSurface(s: Surface): void {
  s.ctx.clearRect(0, 0, s.width, s.height);
}

let measureCtx: Ctx2D | null = null;

/** Width of `text` in CSS px in `font`. */
export function measureText(text: string, font: string): number {
  if (!measureCtx) measureCtx = makeCanvas(1, 1).getContext("2d") as Ctx2D;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export const font = (size: number, weight = 500): string => `${weight} ${size}px ${FONT_FAMILY}`;

export function roundRectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Osmo's panel: rounded rect, ~92% opaque theme background, 1px theme border. `pad` leaves room for the soft shadow. */
export function drawPanel(ctx: Ctx2D, pad: number, w: number, h: number, theme: ThemeTokens, radius = RADIUS): void {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.28)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  roundRectPath(ctx, pad, pad, w, h, radius);
  ctx.globalAlpha = theme.surfaceAlpha;
  ctx.fillStyle = theme.background;
  ctx.fill();
  ctx.restore();
  // The border sits on the half pixel so a 1px line stays 1px.
  roundRectPath(ctx, pad + 0.5, pad + 0.5, w - 1, h - 1, radius - 0.5);
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.border;
  ctx.stroke();
}

/** A small indigo dot with a soft halo, the overlay's mark for "the agent is doing this". */
export function drawDot(ctx: Ctx2D, cx: number, cy: number, r = 3): void {
  ctx.save();
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 2.6);
  halo.addColorStop(0, "rgba(99,102,241,0.45)");
  halo.addColorStop(1, "rgba(99,102,241,0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = INDIGO[2];
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** A white radial falloff, tinted by the material that uses it: contact shadows and glows. */
export function createSoftDotTexture(size = 128, falloff = 1.6): THREE.CanvasTexture {
  const s = createSurface(size, size, 1);
  const r = size / 2;
  const g = s.ctx.createRadialGradient(r, r, 0, r, r, r);
  for (let i = 0; i <= 8; i++) {
    const k = i / 8;
    g.addColorStop(k, `rgba(255,255,255,${Math.pow(1 - k, falloff).toFixed(3)})`);
  }
  s.ctx.fillStyle = g;
  s.ctx.fillRect(0, 0, size, size);
  s.texture.needsUpdate = true;
  return s.texture;
}

/** A speech bubble: Osmo's panel (rounded, ~92% opaque, 1px border, soft shadow) at (`x`, `y`) with a small tail out of
 * its left or right side at `tailY`, `tailLength` long, drawn as one outline so the border runs round the tail too. */
export function drawBubble(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ThemeTokens,
  tail: { side: "left" | "right"; y: number; length: number; halfWidth?: number },
  radius = 10,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  const hw = tail.halfWidth ?? 6;
  const ty = Math.min(y + h - r - hw, Math.max(y + r + hw, y + tail.y));
  const path = (inset: number) => {
    const X = x + inset;
    const Y = y + inset;
    const W = w - 2 * inset;
    const H = h - 2 * inset;
    const rr = Math.max(0, r - inset);
    ctx.beginPath();
    ctx.moveTo(X + rr, Y);
    ctx.arcTo(X + W, Y, X + W, Y + H, rr);
    if (tail.side === "right") {
      ctx.lineTo(X + W, ty - hw);
      ctx.lineTo(X + W + tail.length - inset, ty);
      ctx.lineTo(X + W, ty + hw);
    }
    ctx.arcTo(X + W, Y + H, X, Y + H, rr);
    ctx.arcTo(X, Y + H, X, Y, rr);
    if (tail.side === "left") {
      ctx.lineTo(X, ty + hw);
      ctx.lineTo(X - tail.length + inset, ty);
      ctx.lineTo(X, ty - hw);
    }
    ctx.arcTo(X, Y, X + W, Y, rr);
    ctx.closePath();
  };
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.3)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 5;
  path(0);
  ctx.globalAlpha = theme.surfaceAlpha;
  ctx.fillStyle = theme.background;
  ctx.fill();
  ctx.restore();
  path(0.5);
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.border;
  ctx.stroke();
}

/** A window frame's title chip: a filled tab in the annotation's accent with the window's name in white (dark ink on
 * the light accents), rounded on top like a tab sitting on the frame's edge. */
export function drawChip(ctx: Ctx2D, x: number, y: number, w: number, h: number, fill: string, text: string, ink: string): void {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.25)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  const r = Math.min(7, h / 2);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
  ctx.font = font(12, 600);
  ctx.fillStyle = ink;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 9, y + h / 2 + 0.5);
}
