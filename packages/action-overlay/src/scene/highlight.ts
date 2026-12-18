// A region the agent wants the user to look at, traced round in its accent: a hand-drawn box, a ring, an underline,
// or a window frame (an exact rounded outline with a soft glow and a title chip carrying the window's name, for "this
// browser window" or "this widget"). A faint fill comes in once the trace is done; the label floats in beside it.

import * as THREE from "three";
import { handBox, inflate, placeLabel, placeWindowChip, toPx, traceSchedule, underlinePath, windowFramePath, type PxRect } from "../annotate";
import { labelText, plainLabel, truncate } from "../text";
import { accentColors } from "../theme";
import { createSurface, drawChip, font, measureText } from "../textures";
import { easeOutBack } from "../timeline";
import type { Annotation } from "../types";
import { handRing, polylineLength, ringRadii } from "../vector";
import { RegionGlow } from "./glow";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";
import { TraceEffect } from "./trace";

type Highlight = Extract<Annotation, { kind: "highlight" }>;

const CHIP_H = 22;
const CHIP_PAD = 9;
const CHIP_MAX_CHARS = 40;
const SHADOW_PAD = 8;

export class HighlightEffect extends TraceEffect {
  constructor(stage: Stage, a: Highlight, start: number, holdMs: number) {
    super(stage, start, holdMs);
    const shape = a.shape ?? "box";
    const colors = accentColors(a.accent, stage.theme);
    const r = toPx(a.rect, stage);
    const reduced = stage.reducedMotion;

    let path: { x: number; y: number }[];
    let region: PxRect;
    switch (shape) {
      case "circle":
        path = handRing(r.x, r.y, r.w, r.h);
        {
          const { rx, ry } = ringRadii(r.w, r.h);
          region = { x: r.x + r.w / 2 - rx, y: r.y + r.h / 2 - ry, w: 2 * rx, h: 2 * ry };
        }
        break;
      case "underline":
        path = underlinePath(r);
        region = { x: r.x, y: r.y, w: r.w, h: r.h + 10 };
        break;
      case "window":
        path = windowFramePath(r);
        region = inflate(r, 4);
        break;
      default:
        path = handBox(r);
        region = inflate(r, 6);
    }

    // A frame goes round briskly (it is a precise outline); a hand-drawn shape at a pen's pace.
    const [step] = traceSchedule(
      [polylineLength(path)],
      shape === "window" ? { pxPerMs: 3.2, minMs: 380, maxMs: 760, totalMs: 760 } : { pxPerMs: 1.9, minMs: 300, maxMs: 950, totalMs: 950 },
      reduced,
    );
    this.addStroke(path, step!, { color: colors.stroke, width: shape === "window" ? 2.5 : shape === "underline" ? 3.6 : 3.2 });
    const fillAt = Math.max(0, this.drawnMs - 120);

    if (shape !== "underline") {
      const isWindow = shape === "window";
      const glow = new RegionGlow(stage, region, {
        color: isWindow ? colors.stroke : colors.fill,
        radius: isWindow ? 14 : 12,
        ellipse: shape === "circle",
        fill: isWindow ? 0.05 : 0.12,
        glow: isWindow ? 0.5 : 0,
        glowWidth: 12,
        renderOrder: LAYER.annotation - 0.1,
      });
      this.addPart(glow.mesh, isWindow ? this.drawnMs * 0.4 : fillAt, 360, (k, alpha) => glow.setOpacity(k * alpha), () => glow.dispose());
    }

    const name = plainLabel(a.label);
    if (shape === "window") {
      if (name) this.addChip(truncate(name, CHIP_MAX_CHARS), region, colors.stroke, a.accent);
    } else {
      const text = labelText(a);
      if (text) this.addLabel(text, fillAt, (size) => placeLabel(region, size, stage));
    }
  }

  /** The window's title chip, on the frame's top edge; it pops up out of the edge after the frame is drawn. */
  private addChip(name: string, frame: PxRect, fill: string, accent: Highlight["accent"]): void {
    const stage = this.stage;
    const w = Math.ceil(measureText(name, font(12, 600))) + CHIP_PAD * 2;
    const at = placeWindowChip(frame, { width: w, height: CHIP_H }, stage);
    const surface = createSurface(w + SHADOW_PAD * 2, CHIP_H + SHADOW_PAD * 2, stage.dpr);
    // The light accents (white chalk on dark, amber) carry dark ink; the rest white.
    const ink = accent === "white" ? stage.theme.background : accent === "amber" ? "#1c1408" : "#ffffff";
    drawChip(surface.ctx, SHADOW_PAD, SHADOW_PAD, w, CHIP_H, fill, name, ink);
    surface.texture.needsUpdate = true;
    const mesh = texturedPlane(surface.texture, surface.width, surface.height, LAYER.bubble - 0.2);
    const material = mesh.material as THREE.MeshBasicMaterial;
    // Anchored at the chip's bottom edge, so it rises out of the frame.
    const pivot = new THREE.Group();
    pivot.add(mesh);
    mesh.position.set(0, surface.height / 2 - SHADOW_PAD, 0);
    toWorld(stage, at.x + w / 2, at.y + CHIP_H, 3, pivot.position);
    const reduced = stage.reducedMotion;
    this.addPart(
      pivot,
      Math.max(0, this.drawnMs - 80),
      reduced ? 160 : 320,
      (k, alpha) => {
        material.opacity = Math.min(1, k * 2) * alpha;
        pivot.visible = material.opacity > 0.001;
        const s = reduced ? 1 : 0.6 + 0.4 * easeOutBack(k, 1.5);
        pivot.scale.set(s, s, 1);
      },
      () => {
        mesh.geometry.dispose();
        material.dispose();
        surface.texture.dispose();
      },
    );
  }
}
