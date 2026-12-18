// A hand-drawn arrow from one point to another: the shaft traced on along a curve that always bows the same way, then
// the two strokes of the head, and the label (if any) behind its tail so the arrow reads as coming out of it.

import { arrowShape, placeTailLabel, traceSchedule } from "../annotate";
import { labelText } from "../text";
import { accentColors } from "../theme";
import type { Annotation } from "../types";
import { polylineLength } from "../vector";
import type { Stage } from "./stage";
import { TraceEffect } from "./trace";

type Arrow = Extract<Annotation, { kind: "arrow" }>;

export class ArrowEffect extends TraceEffect {
  constructor(stage: Stage, a: Arrow, start: number, holdMs: number) {
    super(stage, start, holdMs);
    const colors = accentColors(a.accent, stage.theme);
    const from = { x: a.from.x * stage.width, y: a.from.y * stage.height };
    const to = { x: a.to.x * stage.width, y: a.to.y * stage.height };
    const shape = arrowShape(from, to, stage.reducedMotion);

    const [shaft] = traceSchedule([polylineLength(shape.shaft)], { pxPerMs: 1.9, minMs: 260, maxMs: 760, totalMs: 760 }, stage.reducedMotion);
    this.addStroke(shape.shaft, shaft!, { color: colors.stroke, width: 3.2 });
    // The head: two quick strokes once the shaft arrives, the second a beat after the first.
    const headAt = shaft!.at + shaft!.ms;
    const headMs = stage.reducedMotion ? 0 : 120;
    this.addStroke(shape.heads[0], { at: headAt, ms: headMs }, { color: colors.stroke, width: 3.2 });
    this.addStroke(shape.heads[1], { at: headAt + (stage.reducedMotion ? 0 : 70), ms: headMs }, { color: colors.stroke, width: 3.2 });

    const text = labelText(a);
    if (text) {
      const heading = { x: shape.control.x - from.x, y: shape.control.y - from.y };
      this.addLabel(text, stage.reducedMotion ? 0 : 80, (size) => placeTailLabel(from, heading, size, stage));
    }
  }
}
