// Freehand strokes, traced in the order the agent drew them, each in time with its length (the whole at most ~1.6 s),
// with an optional label under the drawing.

import { boundsOf, inflate, placeLabel, traceSchedule } from "../annotate";
import { labelText } from "../text";
import { accentColors } from "../theme";
import type { Annotation } from "../types";
import { polylineLength } from "../vector";
import type { Stage } from "./stage";
import { TraceEffect } from "./trace";

type Sketch = Extract<Annotation, { kind: "sketch" }>;

export const SKETCH_TOTAL_MS = 1600;

export class SketchEffect extends TraceEffect {
  constructor(stage: Stage, a: Sketch, start: number, holdMs: number) {
    super(stage, start, holdMs);
    const colors = accentColors(a.accent, stage.theme);
    const strokes = a.strokes.map((s) => s.map((p) => ({ x: p.x * stage.width, y: p.y * stage.height })));
    const steps = traceSchedule(
      strokes.map((s) => polylineLength(s)),
      { pxPerMs: 1.5, minMs: 90, maxMs: 900, totalMs: SKETCH_TOTAL_MS, gapMs: 50 },
      stage.reducedMotion,
    );
    strokes.forEach((s, i) => this.addStroke(s, steps[i]!, { color: colors.stroke, width: 3 }));
    const text = labelText(a);
    if (text) {
      const region = inflate(boundsOf(strokes), 6);
      this.addLabel(text, Math.max(0, this.drawnMs - 150), (size) => placeLabel(region, size, stage));
    }
  }
}
