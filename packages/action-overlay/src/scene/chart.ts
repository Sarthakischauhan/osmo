// A chart drawn over the page, on the same board as the diagram:
//   bar  — gridlines trace on, then 3D bars (rounded, clear-coated, extruded toward the viewer) rise off the zero line
//          left to right with a little overshoot, each value fading in over its bar.
//   line — gridlines, then each series traces on, a soft gradient fills in under the first, glossy dots pop as the
//          line reaches them, and each line's last value is called out in a pill.
//   pie  — a 3D donut sweeps round clockwise from 12 o'clock, slice by slice with small gaps, each slice settling up
//          off the board as it completes; labels ("Name 42%") with leader lines outside, the total in the middle.
// Where everything goes comes from chartGeometry.ts; this file only draws it.

import * as THREE from "three";
import {
  areaQuads,
  CHART_FONT_SIZE,
  chartTiming,
  layoutCartesian,
  layoutPie,
  polar,
  SERIES_COLORS,
  seriesColor,
  type CartesianLayout,
  type ChartTiming,
} from "../chartGeometry";
import type { Measure } from "../diagram";
import { ANNOTATION_HOLD_MS, clamp01, easeInOutCubic, easeOutBack, easeOutCubic } from "../timeline";
import type { Annotation, Point } from "../types";
import { font, measureText } from "../textures";
import { BoardEffect, fillFitted } from "./diagram";
import { LAYER, type Stage } from "./stage";

type ChartAnnotation = Extract<Annotation, { kind: "chart" }>;

/** How far bars and the donut stand out from the board toward the viewer, px. */
const BAR_DEPTH = 12;
const BEVEL = 0.8;
const FRONT = BAR_DEPTH + BEVEL * 2;
const DONUT_DEPTH = 10;
const DOT_RADIUS = 4;

function glossy(color: string): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(color),
    roughness: 0.34,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.18,
    transparent: true,
  });
}

/** A bar's outline: `w` wide and `h` tall from the origin, up (or down) the screen, its far corners rounded. */
function barShape(w: number, h: number, r: number, down: boolean): THREE.Shape {
  const sign = down ? -1 : 1;
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, sign * (h - rr));
  s.quadraticCurveTo(w / 2, sign * h, w / 2 - rr, sign * h);
  s.lineTo(-w / 2 + rr, sign * h);
  s.quadraticCurveTo(-w / 2, sign * h, -w / 2, sign * (h - rr));
  s.closePath();
  return s;
}

/**
 * One donut slice from angle a0 to a1 (radians clockwise from 12 o'clock), its front face at z = 0 and its back at
 * -depth, in px with y up. Triangles are stored in angular order (the start cap first, the end cap last), so drawing
 * only the first part of the index buffer sweeps the slice round.
 */
export function ringSegmentGeometry(inner: number, outer: number, a0: number, a1: number, depth: number): { geometry: THREE.BufferGeometry; steps: number; capIndices: number; stepIndices: number } {
  const steps = Math.max(2, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 120));
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    pos.push(x, y, z);
    nrm.push(nx, ny, nz);
    return pos.length / 3 - 1;
  };
  const at = (r: number, a: number): [number, number] => [r * Math.sin(a), r * Math.cos(a)];
  const quad = (a: number, b: number, c: number, d: number): void => {
    idx.push(a, b, c, a, c, d);
  };
  const cap = (a: number, sign: 1 | -1): void => {
    // Normal along the direction of travel (end cap) or against it (start cap).
    const nx = sign * Math.cos(a);
    const ny = -sign * Math.sin(a);
    const [ix, iy] = at(inner, a);
    const [ox, oy] = at(outer, a);
    const v0 = vert(ix, iy, 0, nx, ny, 0);
    const v1 = vert(ox, oy, 0, nx, ny, 0);
    const v2 = vert(ox, oy, -depth, nx, ny, 0);
    const v3 = vert(ix, iy, -depth, nx, ny, 0);
    if (sign > 0) quad(v0, v1, v2, v3);
    else quad(v0, v3, v2, v1);
  };
  cap(a0, -1);
  const capIndices = idx.length;
  for (let i = 0; i < steps; i++) {
    const u0 = a0 + ((a1 - a0) * i) / steps;
    const u1 = a0 + ((a1 - a0) * (i + 1)) / steps;
    const [i0x, i0y] = at(inner, u0);
    const [o0x, o0y] = at(outer, u0);
    const [i1x, i1y] = at(inner, u1);
    const [o1x, o1y] = at(outer, u1);
    // Front and back faces.
    quad(vert(i0x, i0y, 0, 0, 0, 1), vert(i1x, i1y, 0, 0, 0, 1), vert(o1x, o1y, 0, 0, 0, 1), vert(o0x, o0y, 0, 0, 0, 1));
    quad(vert(i0x, i0y, -depth, 0, 0, -1), vert(o0x, o0y, -depth, 0, 0, -1), vert(o1x, o1y, -depth, 0, 0, -1), vert(i1x, i1y, -depth, 0, 0, -1));
    // Outer and inner walls, with radial normals so they shade round.
    const s0 = Math.sin(u0);
    const c0 = Math.cos(u0);
    const s1 = Math.sin(u1);
    const c1 = Math.cos(u1);
    quad(vert(o0x, o0y, 0, s0, c0, 0), vert(o1x, o1y, 0, s1, c1, 0), vert(o1x, o1y, -depth, s1, c1, 0), vert(o0x, o0y, -depth, s0, c0, 0));
    quad(vert(i0x, i0y, 0, -s0, -c0, 0), vert(i0x, i0y, -depth, -s0, -c0, 0), vert(i1x, i1y, -depth, -s1, -c1, 0), vert(i1x, i1y, 0, -s1, -c1, 0));
  }
  const stepIndices = steps > 0 ? (idx.length - capIndices) / steps : 0;
  cap(a1, 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  geometry.setIndex(idx);
  return { geometry, steps, capIndices, stepIndices };
}

/** The pie's slice colors: the series palette, then lighter tints of it; "Other" is neutral. */
function sliceColor(i: number, other: boolean, stage: Stage): string {
  if (other) return stage.theme.muted;
  if (i < SERIES_COLORS.length) return seriesColor(i);
  const c = new THREE.Color(seriesColor(i)).lerp(new THREE.Color(0xffffff), 0.42);
  return `#${c.getHexString()}`;
}

/** The time at which an easeInOutCubic run over [start, start + ms] reaches `progress` (0..1). */
function timeAtProgress(progress: number, start: number, ms: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (easeInOutCubic(mid) < progress) lo = mid;
    else hi = mid;
  }
  return start + ((lo + hi) / 2) * ms;
}

export class ChartEffect extends BoardEffect {
  private drawPart: (t: number) => void = () => {};
  private readonly measure: Measure = (t, size) => measureText(t, font(size));

  constructor(stage: Stage, annotation: ChartAnnotation, start: number) {
    const multi = annotation.chart !== "pie" && annotation.series.length > 1;
    super(stage, start, {
      rect: annotation.rect,
      title: annotation.title,
      legend: multi ? annotation.series.map((s) => s.name) : undefined,
      holdMs: annotation.holdMs ?? ANNOTATION_HOLD_MS.chart,
    });
    if (annotation.chart === "pie") this.drawPart = this.buildPie(annotation);
    else this.drawPart = this.buildCartesian(annotation, annotation.chart);
  }

  protected draw(t: number): void {
    this.drawPart(t);
  }

  // ----------------------------------------------------------------------------------------------- axes

  private buildGrid(l: CartesianLayout, timing: ChartTiming): (t: number) => void {
    const muted = this.stage.theme.muted;
    const strokes = l.ticks.map((tick) => {
      const base = Math.abs(tick.y - l.baselineY) < 0.5;
      return this.addStroke(
        [
          { x: l.plot.x, y: tick.y },
          { x: l.plot.x + l.plot.w, y: tick.y },
        ],
        { color: muted, width: base ? 1.5 : 1, z: 0.4, renderOrder: LAYER.boardContent - 0.2, opacity: base ? 0.55 : 0.16 },
      );
    });
    // Tick and category labels: one texture over the drawing area.
    const area = this.area;
    const fg = this.stage.theme.muted;
    const labels = this.add(
      this.flat(area.w, area.h, LAYER.boardContent - 0.15, (ctx) => {
        ctx.font = font(CHART_FONT_SIZE);
        ctx.fillStyle = fg;
        ctx.textBaseline = "middle";
        ctx.textAlign = "right";
        for (const tick of l.ticks) ctx.fillText(tick.label, l.plot.x - 8 - area.x, tick.y - area.y + 0.5);
        ctx.textAlign = "center";
        for (const x of l.xLabels) if (x.show) ctx.fillText(x.text, x.x - area.x, l.xLabelY - area.y);
      }),
    );
    this.put(labels, area.x + area.w / 2, area.y + area.h / 2, 0.5);
    return (t) => {
      strokes.forEach((s, i) => this.trace(s, easeOutCubic((t - i * timing.gridStagger) / timing.gridMs), t >= 0 ? 1 : 0));
      this.fade(labels, clamp01((t - timing.gridMs * 0.4) / 260));
    };
  }

  private buildCartesian(a: ChartAnnotation, kind: "bar" | "line"): (t: number) => void {
    const l = layoutCartesian(kind, a.series, this.area, { measure: this.measure, unit: a.unit });
    const timing = chartTiming(kind, { bars: l.bars.length, series: a.series.length }, this.stage.reducedMotion);
    this.drawnMs = timing.totalMs;
    const grid = this.buildGrid(l, timing);
    const marks = kind === "bar" ? this.buildBars(l, timing) : this.buildLines(l, timing);
    return (t) => {
      grid(t);
      marks(t);
    };
  }

  // ----------------------------------------------------------------------------------------------- bar

  private buildBars(l: CartesianLayout, timing: ChartTiming): (t: number) => void {
    const reduced = this.stage.reducedMotion;
    const materials = new Map<number, THREE.MeshPhysicalMaterial>();
    const fg = this.stage.theme.foreground;
    // Bars rise in order across the chart (left to right, series within a category).
    const order = l.bars
      .map((b, i) => ({ b, i }))
      .sort((p, q) => p.b.x - q.b.x)
      .map((p) => p.i);
    const rank = new Map(order.map((barIndex, r) => [barIndex, r]));
    const parts = l.bars.map((b, i) => {
      const startAt = timing.marksAt + rank.get(i)! * timing.barStagger;
      const h = b.bottom - b.top;
      let pivot: THREE.Group | undefined;
      if (h >= 0.75) {
        let material = materials.get(b.series);
        if (!material) {
          material = glossy(seriesColor(b.series));
          materials.set(b.series, material);
        }
        const w = Math.max(1, b.w - BEVEL * 2);
        const geometry = new THREE.ExtrudeGeometry(barShape(w, Math.max(0.5, h - BEVEL), Math.min(4, w / 3), b.value < 0), {
          depth: BAR_DEPTH,
          bevelEnabled: true,
          bevelThickness: BEVEL,
          bevelSize: BEVEL,
          bevelSegments: 2,
          curveSegments: 4,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = LAYER.boardContent;
        mesh.position.z = -(BAR_DEPTH + BEVEL);
        pivot = new THREE.Group();
        pivot.add(mesh);
        this.add(pivot);
        // The pivot sits on the zero line at the bar's front face, so the bar's top lands on its value's pixel.
        this.put(pivot, b.x + b.w / 2, b.baseY, FRONT);
      }
      let label: THREE.Mesh | undefined;
      if (b.showLabel) {
        const w = Math.ceil(measureText(b.label, font(CHART_FONT_SIZE, 600))) + 4;
        label = this.add(
          this.flat(w, 16, LAYER.boardContent + 0.1, (ctx, cw, ch) => {
            ctx.font = font(CHART_FONT_SIZE, 600);
            ctx.fillStyle = fg;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(b.label, cw / 2, ch / 2 + 0.5);
          }),
        );
        this.put(label, b.labelAt.x, b.labelAt.y, FRONT);
      }
      return { startAt, pivot, label };
    });
    const k = (this.stage.distance - FRONT) / this.stage.distance;
    return (t) => {
      for (const p of parts) {
        const u = clamp01((t - p.startAt) / timing.barRiseMs);
        if (p.pivot) {
          const rise = reduced ? easeOutCubic(u) : easeOutBack(u, 1.25);
          // Bars of a series share one material, so a bar is shown or hidden, never faded on its own: its zero
          // height hides it until it rises.
          this.fade(p.pivot, u > 0 ? 1 : 0);
          p.pivot.scale.set(k, k * Math.max(0.001, rise), k);
        }
        if (p.label) this.fade(p.label, clamp01((t - p.startAt - timing.barRiseMs * 0.8) / timing.labelFadeMs));
      }
    };
  }

  // ----------------------------------------------------------------------------------------------- line

  private buildLines(l: CartesianLayout, timing: ChartTiming): (t: number) => void {
    const reduced = this.stage.reducedMotion;
    const sphere = new THREE.SphereGeometry(DOT_RADIUS, 18, 12);
    const draws: ((t: number) => void)[] = [];

    l.lines.forEach((line, si) => {
      const color = seriesColor(line.series);
      const startAt = timing.marksAt + si * timing.seriesStagger;
      const stroke = this.addStroke(line.points, { color, width: 3, z: 3, renderOrder: LAYER.boardContent + 0.05 });

      // The soft fill under the first series: a vertical gradient from the line down to the baseline.
      let area: THREE.Mesh | undefined;
      if (si === 0 && line.points.length > 1) {
        const pos: number[] = [];
        const col: number[] = [];
        const c = new THREE.Color(color);
        const v = new THREE.Vector3();
        const push = (p: Point, alpha: number): void => {
          // Positions straight from the stage mapping (the mesh sits at the origin).
          const k = (this.stage.distance - 0.3) / this.stage.distance;
          v.set((p.x - this.stage.width / 2) * k, (this.stage.height / 2 - p.y) * k, 0.3);
          pos.push(v.x, v.y, v.z);
          col.push(c.r, c.g, c.b, alpha);
        };
        for (const [a, b, bb, ab] of areaQuads(line.points, l.baselineY)) {
          for (const [p, al] of [
            [a, 0.3],
            [b, 0.3],
            [bb, 0],
            [a, 0.3],
            [bb, 0],
            [ab, 0],
          ] as [Point, number][])
            push(p, al);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
        area = this.add(
          new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false })),
        );
        area.renderOrder = LAYER.boardContent - 0.1;
      }

      // Dots at each point (just the last on a long series), popping as the line reaches them.
      const material = glossy(color);
      const showAll = line.points.length <= 24;
      const dots = line.points
        .map((p, i) => ({ p, i }))
        .filter(({ i }) => showAll || i === line.points.length - 1)
        .map(({ p }) => {
          const mesh = this.add(new THREE.Mesh(sphere, material));
          mesh.renderOrder = LAYER.boardContent + 0.08;
          this.put(mesh, p.x, p.y, 3 + DOT_RADIUS);
          return { mesh, at: timeAtProgress(p.at, startAt, timing.traceMs), k: mesh.scale.x };
        });

      // The last value, called out beside the line's end.
      let callout: THREE.Mesh | undefined;
      if (line.end) {
        const e = line.end;
        const { mesh } = this.labelPill(e.label, CHART_FONT_SIZE, e.pill.h, LAYER.boardContent + 0.2, color);
        callout = this.add(mesh);
        // The pill texture carries 4px of shadow room on each side.
        this.put(callout, e.pill.x + e.pill.w / 2, e.pill.y + e.pill.h / 2, 4);
      }

      draws.push((t) => {
        const u = clamp01((t - startAt) / timing.traceMs);
        this.trace(stroke, easeInOutCubic(u), t >= startAt ? 1 : 0);
        if (area) this.fade(area, clamp01((t - startAt - timing.traceMs * 0.55) / 380));
        for (const d of dots) {
          const v = clamp01((t - d.at) / 260);
          const pop = reduced ? easeOutCubic(v) : easeOutBack(v, 2.2);
          this.fade(d.mesh, v > 0 ? 1 : 0);
          const s = d.k * Math.max(0.001, pop);
          d.mesh.scale.set(s, s, s);
        }
        if (callout) this.fade(callout, clamp01((t - startAt - timing.traceMs) / timing.labelFadeMs));
      });
    });
    return (t) => draws.forEach((d) => d(t));
  }

  // ----------------------------------------------------------------------------------------------- pie

  private buildPie(a: ChartAnnotation): (t: number) => void {
    const reduced = this.stage.reducedMotion;
    const p = layoutPie(a.series[0], this.area, { measure: this.measure, unit: a.unit });
    const timing = chartTiming("pie", {}, reduced);
    this.drawnMs = timing.totalMs;
    const theme = this.stage.theme;
    const k = (this.stage.distance - DONUT_DEPTH) / this.stage.distance;

    const slices = p.slices.map((s, i) => {
      // Small gaps between slices: each is trimmed by a fixed width at its middle radius.
      const mid = (p.inner + p.outer) / 2;
      const span = s.end - s.start;
      const gap = p.slices.length > 1 ? Math.min(span * 0.2, 1.6 / mid) : 0;
      const { geometry, steps, capIndices, stepIndices } = ringSegmentGeometry(p.inner, p.outer, s.start + gap, s.end - gap, DONUT_DEPTH);
      const mesh = new THREE.Mesh(geometry, glossy(sliceColor(i, s.index < 0, this.stage)));
      (mesh.material as THREE.MeshPhysicalMaterial).side = THREE.DoubleSide;
      mesh.renderOrder = LAYER.boardContent;
      const group = new THREE.Group();
      group.add(mesh);
      this.add(group);
      this.put(group, p.cx, p.cy, DONUT_DEPTH);

      let leader: ReturnType<BoardEffect["addStroke"]> | undefined;
      let label: THREE.Mesh | undefined;
      if (s.show) {
        leader = this.addStroke(s.leader, { color: theme.muted, width: 1, z: 0.6, renderOrder: LAYER.boardContent - 0.1, opacity: 0.6 });
        const name = s.text.slice(0, Math.max(0, s.text.length - s.percent.length)).trimEnd();
        const nameFont = font(CHART_FONT_SIZE);
        const pctFont = font(CHART_FONT_SIZE, 600);
        const nameW = name ? Math.ceil(measureText(`${name} `, nameFont)) : 0;
        const w = nameW + Math.ceil(measureText(s.percent, pctFont)) + 4;
        label = this.add(
          this.flat(w, 16, LAYER.boardContent + 0.1, (ctx, _w, ch) => {
            ctx.textBaseline = "middle";
            ctx.font = nameFont;
            ctx.fillStyle = theme.muted;
            ctx.fillText(name, 2, ch / 2 + 0.5);
            ctx.font = pctFont;
            ctx.fillStyle = theme.foreground;
            ctx.fillText(s.percent, 2 + nameW, ch / 2 + 0.5);
          }),
        );
        const cx = s.align === "left" ? s.labelAt.x + w / 2 - 2 : s.labelAt.x - w / 2 + 2;
        this.put(label, cx, s.labelAt.y, 0.6);
      }
      return { s, group, mesh, geometry, steps, capIndices, stepIndices, leader, label };
    });

    // No data: a faint empty ring so the board still reads as a chart.
    let empty: ReturnType<BoardEffect["addStroke"]> | undefined;
    if (slices.length === 0) {
      const ring = Array.from({ length: 97 }, (_, i) => polar(p.cx, p.cy, (p.inner + p.outer) / 2, (i / 96) * Math.PI * 2));
      empty = this.addStroke(ring, { color: theme.muted, width: Math.max(2, p.outer - p.inner), z: 0.5, renderOrder: LAYER.boardContent, opacity: 0.15 });
    }

    // The total in the hole.
    const holeW = Math.max(40, p.inner * 1.6);
    const totalFont = font(Math.max(13, Math.min(22, p.inner * 0.32)), 600);
    const center = this.add(
      this.flat(holeW, 44, LAYER.boardContent + 0.1, (ctx, cw) => {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = totalFont;
        ctx.fillStyle = theme.foreground;
        fillFitted(ctx, p.totalLabel, cw / 2, 17, cw);
        ctx.font = font(10);
        ctx.fillStyle = theme.muted;
        ctx.fillText("total", cw / 2, 35);
      }),
    );
    this.put(center, p.cx, p.cy, 0.6);

    return (t) => {
      const sweep = Math.PI * 2 * easeInOutCubic((t - timing.marksAt) / timing.sweepMs);
      const started = t >= timing.marksAt;
      for (const x of slices) {
        const span = x.s.end - x.s.start;
        const f = span > 0 ? clamp01((sweep - x.s.start) / span) : 0;
        const complete = f >= 1;
        const shown = started && sweep > x.s.start;
        this.fade(x.group, shown ? 1 : 0);
        const count = complete ? x.capIndices * 2 + x.steps * x.stepIndices : x.capIndices + Math.ceil(f * x.steps) * x.stepIndices;
        x.geometry.setDrawRange(0, count);
        // Once a slice is complete it settles up off the board and out from the center a touch.
        const doneAt = timing.marksAt + this.sweepTime(x.s.end, timing);
        const settle = clamp01((t - doneAt) / 320);
        const e = reduced ? settle : easeOutBack(settle, 1.6);
        const out = p.slices.length > 1 ? 2.5 * e : 0;
        const dir = polar(0, 0, 1, x.s.mid);
        x.mesh.position.set(dir.x * out, -dir.y * out, 2.5 * e);
        x.group.scale.set(k, k, k);
        if (x.leader) this.trace(x.leader, easeOutCubic((t - doneAt + 120) / 260), t >= doneAt - 120 ? 1 : 0);
        if (x.label) this.fade(x.label, clamp01((t - doneAt) / timing.labelFadeMs));
      }
      if (empty) this.trace(empty, easeInOutCubic((t - timing.marksAt) / timing.sweepMs), started ? 1 : 0);
      this.fade(center, clamp01((t - timing.marksAt - 200) / 300));
    };
  }

  /** ms into the sweep at which it reaches `angle`. */
  private sweepTime(angle: number, timing: ChartTiming): number {
    return timeAtProgress(Math.min(1, angle / (Math.PI * 2)), 0, timing.sweepMs);
  }
}

