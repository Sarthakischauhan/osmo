// SVG paths the agent sends (an icon, a logo, a shape it wants to show), fitted into their rect like an <svg> with the
// default xMidYMid meet, traced on path by path (staggered, like a stroke-dashoffset animation), and, for paths marked
// `fill`, filled in faintly once each path is drawn (holes such as the inside of an "o" stay open).

import * as THREE from "three";
import { boundsOf, defaultSvgRect, fitViewBox, placeLabel, toPx, traceSchedule } from "../annotate";
import { nestSubpaths, parseSvgPath } from "../svgPath";
import { labelText } from "../text";
import { accentColors } from "../theme";
import type { Annotation, Point } from "../types";
import { polylineLength } from "../vector";
import { LAYER, toWorld, type Stage } from "./stage";
import { TraceEffect } from "./trace";

type Svg = Extract<Annotation, { kind: "svg" }>;

export const SVG_TOTAL_MS = 2000;
const FILL_OPACITY = 0.26;
const FILL_MS = 380;

export class SvgEffect extends TraceEffect {
  constructor(stage: Stage, a: Svg, start: number, holdMs: number) {
    super(stage, start, holdMs);
    const rect = a.rect ? toPx(a.rect, stage) : defaultSvgRect(stage);
    const map = fitViewBox(a.viewBox ?? [0, 0, 100, 100], rect);
    const paths = a.paths.map((p) => ({
      ...p,
      subpaths: parseSvgPath(p.d).map((s) => ({ closed: s.closed, points: s.points.map(map) })),
    }));

    // One schedule over every subpath of every path, in order, overlapping a little so it reads as one drawing.
    const flat = paths.flatMap((p, pi) => p.subpaths.map((s) => ({ pi, points: s.points })));
    const steps = traceSchedule(
      flat.map((s) => polylineLength(s.points)),
      { pxPerMs: 1.4, minMs: 160, maxMs: 1000, totalMs: SVG_TOTAL_MS, gapMs: 20, overlap: 0.35 },
      stage.reducedMotion,
    );
    const pathDrawn = paths.map(() => 0);
    flat.forEach((s, i) => {
      const step = steps[i]!;
      const color = accentColors(paths[s.pi]!.accent, stage.theme).stroke;
      this.addStroke(s.points, step, { color, width: 2.6 });
      pathDrawn[s.pi] = Math.max(pathDrawn[s.pi]!, step.at + step.ms);
    });

    paths.forEach((p, pi) => {
      if (!p.fill || p.subpaths.length === 0) return;
      const mesh = fillMesh(stage, p.subpaths.map((s) => s.points), accentColors(p.accent, stage.theme).fill);
      if (!mesh) return;
      const material = mesh.material as THREE.MeshBasicMaterial;
      this.addPart(
        mesh,
        Math.max(0, pathDrawn[pi]! - 100),
        stage.reducedMotion ? 0 : FILL_MS,
        (k, alpha) => {
          material.opacity = FILL_OPACITY * k * alpha;
          mesh.visible = material.opacity > 0.001;
        },
        () => {
          mesh.geometry.dispose();
          material.dispose();
        },
      );
    });

    const text = labelText(a);
    if (text) {
      const drawn = boundsOf(flat.map((s) => s.points));
      const region = drawn.w > 0 || drawn.h > 0 ? drawn : rect;
      this.addLabel(text, Math.max(0, this.drawnMs - 200), (size) => placeLabel(region, size, stage));
    }
  }
}

/** A flat fill of the polylines (CSS px), outlines with their holes nested even-odd; null when nothing is fillable. */
function fillMesh(stage: Stage, polys: Point[][], color: string): THREE.Mesh | null {
  const usable = polys.filter((p) => p.length >= 3);
  if (usable.length === 0) return null;
  const v = new THREE.Vector3();
  const world = (p: Point) => {
    toWorld(stage, p.x, p.y, 1, v);
    return new THREE.Vector2(v.x, v.y);
  };
  const shapes = nestSubpaths(usable).map(({ outer, holes }) => {
    const shape = new THREE.Shape(usable[outer]!.map(world));
    for (const h of holes) shape.holes.push(new THREE.Path(usable[h]!.map(world)));
    return shape;
  });
  if (shapes.length === 0) return null;
  const material = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes, 1), material);
  mesh.position.z = 1;
  mesh.renderOrder = LAYER.annotation - 0.2;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}
