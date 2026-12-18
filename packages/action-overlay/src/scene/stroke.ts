// One traced line: a fat, round-capped line (three's Line2) that draws itself on from its start, like an SVG
// stroke-dashoffset animation. Annotations, diagram edges and chart lines are all made of these.

import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { Point } from "../types";
import { resample } from "../vector";
import { toWorld, type Stage } from "./stage";

export interface StrokeOptions {
  /** CSS px. */
  width?: number;
  color: string;
  /** Height off the screen plane, px. */
  z?: number;
  renderOrder: number;
  opacity?: number;
  /** Draw each pixel of the line once. A line's segments overlap at every joint (each has round caps), so a
   * translucent line shows darker beads there; with this, the line writes depth at its own height and a fragment at
   * the same height is rejected, so overlaps blend once. Things nearer the camera (the cursor) still draw over it. */
  blendOnce?: boolean;
}

export class Stroke {
  readonly line: Line2;
  private readonly geometry: LineGeometry;
  private readonly material: LineMaterial;
  private readonly segments: number;

  /** `points` are screen px (y down). They are resampled so the reveal is smooth. */
  constructor(private readonly stage: Stage, points: readonly Point[], opts: StrokeOptions) {
    const pts = resample(points, 5);
    if (pts.length === 1) pts.push({ x: pts[0]!.x + 0.01, y: pts[0]!.y });
    const z = opts.z ?? 2;
    const v = new THREE.Vector3();
    const positions: number[] = [];
    for (const p of pts) {
      toWorld(stage, p.x, p.y, z, v);
      positions.push(v.x, v.y, v.z);
    }
    this.geometry = new LineGeometry();
    this.geometry.setPositions(positions);
    this.segments = Math.max(1, pts.length - 1);
    this.material = new LineMaterial({
      color: new THREE.Color(opts.color),
      linewidth: opts.width ?? 3,
      transparent: true,
      opacity: opts.opacity ?? 1,
      depthTest: opts.blendOnce ?? false,
      depthWrite: opts.blendOnce ?? false,
      depthFunc: THREE.LessDepth,
      toneMapped: false,
      worldUnits: false,
    });
    this.material.userData.baseOpacity = opts.opacity ?? 1;
    this.material.resolution.set(stage.width, stage.height);
    this.line = new Line2(this.geometry, this.material);
    this.line.renderOrder = opts.renderOrder;
    this.line.frustumCulled = false;
    this.setProgress(0);
  }

  /** How much of the line shows, 0..1 by segment count (the segments are near equal in length). */
  setProgress(progress: number): void {
    const p = Math.min(1, Math.max(0, progress));
    const n = p >= 1 ? this.segments : Math.floor(p * this.segments);
    this.geometry.instanceCount = n;
    this.line.visible = n > 0;
  }

  /** `alpha` times the opacity it was built with. Also keeps the line width right if the overlay was resized. */
  setOpacity(alpha: number): void {
    this.material.opacity = (this.material.userData.baseOpacity as number) * alpha;
    this.material.resolution.set(this.stage.width, this.stage.height);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
