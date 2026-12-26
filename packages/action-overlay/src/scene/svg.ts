import * as THREE from "three";
import { annotationAlpha, intersect, placeDrawing, placeLabel, traceProgress, traceSchedule, type PxRect, type TraceStep } from "../annotate";
import { parseSvg, shapeBounds, type SvgDrawing } from "../svg/document";
import { SETTLED } from "../svg/motion";
import { SvgPainter } from "../svg/paint";
import type { Matrix } from "../svg/values";
import { labelText } from "../text";
import { FONT_FAMILY, accentColors } from "../theme";
import type { Annotation, Point } from "../types";
import { polylineLength } from "../vector";
import { createSurface, makeCanvas, type Surface } from "../textures";
import { LAYER, texturedPlane, toWorld, type Stage } from "./stage";
import { TraceEffect } from "./trace";

type Svg = Extract<Annotation, { kind: "svg" }>;

const DRAW_MS = 2200;
const MAX_PIXELS = 3_000_000;
const TEXT_LENGTH_PX = 240;
const SHADOW_PX = 12;
const SHADOW_OPACITY = 0.4;

export class SvgEffect extends TraceEffect {
  private readonly surface: Surface;
  private readonly painter: SvgPainter;
  private readonly steps: readonly TraceStep[];
  private readonly view: Matrix;
  private readonly moving: boolean;
  private painted: number | null = null;

  constructor(stage: Stage, a: Svg, start: number, holdMs: number) {
    super(stage, start, holdMs);
    const drawing = parseSvg(a.code);
    if (!drawing) throw new Error("the drawing is not SVG the overlay can draw");
    const region = placeDrawing(a, drawing.viewBox, drawing.stretch, stage);
    const shown = intersect(region, { x: 0, y: 0, w: stage.width, h: stage.height });
    if (!shown) throw new Error("the drawing is off the screen");

    const dpr = Math.min(stage.dpr, Math.sqrt(MAX_PIXELS / (shown.w * shown.h)));
    this.surface = createSurface(shown.w, shown.h, dpr);
    const { width, height } = this.surface.canvas;
    this.view = viewMatrix(drawing, region, shown, dpr);
    this.painter = new SvgPainter(drawing, {
      accent: accentColors(undefined, stage.theme).stroke,
      fontFamily: FONT_FAMILY,
      layer: () => {
        const canvas = makeCanvas(width, height);
        const ctx = canvas.getContext("2d") as Surface["ctx"] | null;
        if (!ctx) throw new Error("2d canvas unavailable");
        return { canvas, ctx };
      },
    });
    this.moving = drawing.moving && !stage.reducedMotion;
    this.steps = drawingSchedule(drawing, region, stage.reducedMotion);
    this.drawnMs = Math.max(0, ...this.steps.map((step) => step.at + step.ms));
    this.addPlanes(shown);

    const bounds = shapeBounds(drawing, viewMatrix(drawing, region, { x: 0, y: 0 }, 1));
    const drawn = (bounds && intersect(bounds, shown)) ?? shown;
    const text = labelText(a);
    if (text) this.addLabel(text, Math.max(0, this.drawnMs - 200), (size) => placeLabel(centered(drawn, size.width), size, stage));
  }

  private addPlanes(shown: PxRect): void {
    const { stage, surface } = this;
    const picture = texturedPlane(surface.texture, surface.width, surface.height, LAYER.annotation);
    const shadow = shadowPlane(surface, LAYER.annotation - 0.1);
    for (const mesh of [shadow, picture]) {
      toWorld(stage, shown.x + surface.width / 2, shown.y + surface.height / 2, 0, mesh.position);
      mesh.frustumCulled = false;
    }
    this.addPart(
      shadow,
      0,
      0,
      (_, alpha) => {
        shadow.material.uniforms.opacity!.value = SHADOW_OPACITY * alpha;
      },
      () => {
        shadow.geometry.dispose();
        shadow.material.dispose();
      },
    );
    const material = picture.material as THREE.MeshBasicMaterial;
    this.addPart(
      picture,
      0,
      0,
      (_, alpha) => {
        material.opacity = alpha;
      },
      () => {
        picture.geometry.dispose();
        material.dispose();
        surface.texture.dispose();
      },
    );
  }

  override update(time: number): boolean {
    const live = super.update(time);
    const elapsed = time - this.start;
    const moment = this.moving ? elapsed : Math.min(elapsed, this.drawnMs);
    if (elapsed < 0 || moment === this.painted || annotationAlpha(elapsed, this.drawnMs, this.holdMs, this.stage.reducedMotion) <= 0) return live;
    this.painted = moment;
    this.painter.paint(this.surface.ctx, this.view, {
      clock: this.stage.reducedMotion ? SETTLED : Math.max(0, elapsed - this.drawnMs),
      drawn: (order) => traceProgress(elapsed, this.steps[order]!),
    });
    this.surface.texture.needsUpdate = true;
    return live;
  }
}

const centered = (box: PxRect, width: number): PxRect => ({ ...box, x: box.x + (box.w - width) / 2, w: width });

function viewMatrix({ viewBox: [x, y, w, h] }: SvgDrawing, region: PxRect, origin: Point, dpr: number): Matrix {
  const sx = region.w / w;
  const sy = region.h / h;
  return [sx * dpr, 0, 0, sy * dpr, (region.x - origin.x - x * sx) * dpr, (region.y - origin.y - y * sy) * dpr];
}

function drawingSchedule({ leaves, viewBox }: SvgDrawing, region: PxRect, reducedMotion: boolean): TraceStep[] {
  const scale = Math.min(region.w / viewBox[2], region.h / viewBox[3]);
  const lengths = leaves.map((leaf) => (leaf.kind === "text" ? TEXT_LENGTH_PX : scale * Math.max(0, ...leaf.subpaths.map((s) => polylineLength(s.points)))));
  return traceSchedule(lengths, { pxPerMs: 1.6, minMs: 260, maxMs: 900, totalMs: DRAW_MS, gapMs: 0, overlap: 0.72 }, reducedMotion);
}

const SHADOW_VERTEX = `
varying vec2 at;
uniform vec2 grow;
void main() {
  at = (uv - 0.5) * grow + 0.5;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SHADOW_FRAGMENT = `
varying vec2 at;
uniform sampler2D map;
uniform vec2 reach;
uniform float opacity;
float ink(vec2 p) {
  vec2 inside = step(vec2(0.0), p) * step(p, vec2(1.0));
  return texture2D(map, p).a * inside.x * inside.y;
}
void main() {
  float sum = 0.0;
  for (int i = 0; i < 24; i++) {
    float k = sqrt((float(i) + 0.5) / 24.0);
    float turn = float(i) * 2.399963;
    sum += ink(at + vec2(cos(turn), sin(turn)) * k * reach + vec2(0.0, reach.y * 0.35));
  }
  gl_FragColor = vec4(0.0, 0.0, 0.0, sum / 24.0 * opacity);
}`;

function shadowPlane(surface: Surface, renderOrder: number): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const width = surface.width + 4 * SHADOW_PX;
  const height = surface.height + 4 * SHADOW_PX;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: surface.texture },
      grow: { value: new THREE.Vector2(width / surface.width, height / surface.height) },
      reach: { value: new THREE.Vector2(SHADOW_PX / surface.width, SHADOW_PX / surface.height) },
      opacity: { value: 0 },
    },
    vertexShader: SHADOW_VERTEX,
    fragmentShader: SHADOW_FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.renderOrder = renderOrder;
  return mesh;
}
