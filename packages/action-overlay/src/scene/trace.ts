// What the traced annotations (highlight, arrow, sketch, SVG) have in common: strokes that draw on in a schedule, parts
// that come in after them (a faint fill, a glow, a title chip), an optional label pill, a hold once fully drawn, and a
// fade. Each subclass only builds its shapes; timing lives in annotate.ts, so a frame is a pure function of time.

import * as THREE from "three";
import { annotationAlpha, annotationEnd, fadeInAfter, traceProgress, type TraceStep } from "../annotate";
import type { Point } from "../types";
import { Effect } from "./effect";
import { PillEffect } from "./pill";
import { LAYER, type Stage } from "./stage";
import { Stroke } from "./stroke";

export interface TraceStrokeOptions {
  color: string;
  width?: number;
  /** A wide, faint copy of the stroke underneath it, like ink bleeding into paper: reads on any background. */
  glow?: boolean;
}

interface Part {
  at: number;
  ms: number;
  /** `k`: 0..1 how far it has come in; `alpha`: the annotation's own opacity. */
  apply: (k: number, alpha: number) => void;
  dispose: () => void;
}

export abstract class TraceEffect extends Effect {
  protected readonly group: THREE.Group;
  private readonly strokes: { stroke: Stroke; step: TraceStep }[] = [];
  private readonly parts: Part[] = [];
  private label: PillEffect | null = null;
  /** ms after the start when everything is drawn. */
  protected drawnMs = 0;

  constructor(
    protected readonly stage: Stage,
    start: number,
    /** How long it stays once fully drawn. */
    protected readonly holdMs: number,
  ) {
    const group = new THREE.Group();
    super(group, start);
    this.group = group;
  }

  /** Adds a stroke along `points` (CSS px) that draws on over `step`. */
  protected addStroke(points: readonly Point[], step: TraceStep, opts: TraceStrokeOptions): void {
    if (points.length < 2) return;
    const width = opts.width ?? 3;
    if (opts.glow !== false) {
      const glow = new Stroke(this.stage, points, { color: opts.color, width: width * 3.2, opacity: 0.16, renderOrder: LAYER.annotation - 0.05, z: 1.5, blendOnce: true });
      this.group.add(glow.line);
      this.strokes.push({ stroke: glow, step });
    }
    const stroke = new Stroke(this.stage, points, { color: opts.color, width, renderOrder: LAYER.annotation, blendOnce: true });
    this.group.add(stroke.line);
    this.strokes.push({ stroke, step });
    this.drawnMs = Math.max(this.drawnMs, step.at + step.ms);
  }

  /** Adds something that comes in over `ms` from `at` (ms after the start), with its own way to show progress. */
  protected addPart(object: THREE.Object3D, at: number, ms: number, apply: Part["apply"], dispose: () => void): void {
    this.group.add(object);
    this.parts.push({ at, ms, apply, dispose });
  }

  /** A label pill that floats in at `at` (ms after the start) and stays as long as the annotation. Call after the
   * strokes are added, so the hold is known. */
  protected addLabel(text: string, at: number, place: (size: { width: number; height: number }) => Point): void {
    const pill = new PillEffect(this.stage, text, { x: 0, y: 0 }, this.start + at, {
      holdUntil: this.start + this.drawnMs + this.holdMs,
      place,
    });
    this.label = pill;
    this.group.add(pill.object);
  }

  override cut(time: number, ms: number): void {
    super.cut(time, ms);
    this.label?.cut(time, ms);
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const alpha = annotationAlpha(elapsed, this.drawnMs, this.holdMs, this.stage.reducedMotion) * this.cutAlpha(time);
    this.group.visible = elapsed >= 0 && alpha > 0.001;
    for (const { stroke, step } of this.strokes) {
      stroke.setProgress(traceProgress(elapsed, step));
      stroke.setOpacity(alpha);
    }
    for (const part of this.parts) part.apply(fadeInAfter(elapsed, part.at, part.ms), alpha);
    this.label?.update(time);
    return elapsed < annotationEnd(this.drawnMs, this.holdMs) && !this.isCutDone(time);
  }

  dispose(): void {
    for (const { stroke } of this.strokes) stroke.dispose();
    for (const part of this.parts) part.dispose();
    this.label?.dispose();
  }
}
