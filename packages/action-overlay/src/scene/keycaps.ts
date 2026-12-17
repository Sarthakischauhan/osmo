// Key presses as a row of real keycaps: rounded, bevelled boxes with their legends on top, pressed down one after
// another and released together, in a row tipped back a little so their depth shows.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { keyRow, type KeyLegend } from "../keys";
import { placeBox } from "../layout";
import { FONT_FAMILY } from "../theme";
import { KEY_FADE_MS, easeOutBack, envelope, clamp01, keyPress, keyTiming, type KeyTiming } from "../timeline";
import type { Point } from "../types";
import { createSurface, type Surface } from "../textures";
import { Effect } from "./effect";
import { LAYER, setOpacity, toWorld, type Stage } from "./stage";

const UNIT = 46; // px, a square key
const GAP = 8;
const DEPTH = 18;
const TRAVEL = 7; // how far a key goes down, px

interface Cap {
  group: THREE.Group;
  legend: Surface;
}

function legendSurface(k: KeyLegend, width: number, stage: Stage): Surface {
  const s = createSurface(width, UNIT, stage.dpr);
  const { ctx } = s;
  ctx.fillStyle = stage.theme.foreground;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = k.word ? `500 13px ${FONT_FAMILY}` : `500 ${k.legend.length > 1 ? 15 : 21}px ${FONT_FAMILY}`;
  ctx.fillText(k.legend, width / 2, UNIT / 2 + (k.word ? 1 : 1.5));
  s.texture.needsUpdate = true;
  return s;
}

export class KeycapsEffect extends Effect {
  private readonly row: THREE.Group;
  private readonly caps: Cap[];
  private readonly timing: KeyTiming;
  private readonly base = new THREE.Vector3();

  constructor(private readonly stage: Stage, keys: readonly string[], anchor: Point, start: number, private readonly pressAt: number) {
    const legends = keyRow(keys);
    const widths = legends.map((k) => k.width * UNIT + (k.width - 1) * GAP);
    const rowWidth = widths.reduce((a, b) => a + b, 0) + GAP * Math.max(0, widths.length - 1);
    const row = new THREE.Group();
    super(row, start);
    this.row = row;
    this.timing = keyTiming(legends.length, stage.reducedMotion);

    const bodyMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(stage.theme.keycap),
      roughness: 0.55,
      metalness: 0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.4,
      sheen: 0.3,
      sheenColor: new THREE.Color(stage.theme.keycapEdge),
      transparent: true,
    });

    let x = -rowWidth / 2;
    this.caps = legends.map((k, i) => {
      const w = widths[i]!;
      const group = new THREE.Group();
      const body = new THREE.Mesh(new RoundedBoxGeometry(w, UNIT, DEPTH, 4, 7), i === 0 ? bodyMaterial : bodyMaterial.clone());
      body.renderOrder = LAYER.keycaps;
      const legend = legendSurface(k, w, stage);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(w, UNIT),
        new THREE.MeshBasicMaterial({ map: legend.texture, transparent: true, depthWrite: false, toneMapped: false }),
      );
      face.position.z = DEPTH / 2 + 0.05;
      face.renderOrder = LAYER.keycaps + 0.5;
      group.add(body, face);
      group.position.x = x + w / 2;
      x += w + GAP;
      row.add(group);
      return { group, legend };
    });

    // Centered under the pointer, or above it when there is no room below.
    const place = placeBox(anchor, { width: rowWidth, height: UNIT }, stage, { centerX: true, offsetY: 46 });
    toWorld(stage, place.x + rowWidth / 2, place.y + UNIT / 2, 0, this.base);
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    const keysElapsed = time - this.pressAt;
    const end = this.pressAt - this.start + this.timing.endMs;
    const reduced = this.stage.reducedMotion;
    const appear = clamp01(elapsed / (reduced ? 100 : 220));
    const alpha = appear * envelope(elapsed, 0, end - KEY_FADE_MS, KEY_FADE_MS) * this.cutAlpha(time);

    const pop = reduced ? 1 : easeOutBack(appear, 1.3);
    this.row.position.copy(this.base);
    this.row.position.y -= (1 - pop) * 10;
    this.row.scale.setScalar(0.9 + 0.1 * pop);
    // Tipped back so the front faces show, settling flatter once in place.
    this.row.rotation.set(-0.62 + 0.12 * pop, 0, 0);

    this.caps.forEach((cap, i) => {
      const p = keyPress(keysElapsed, i, this.timing);
      cap.group.position.z = -TRAVEL * p;
      cap.group.scale.set(1 - 0.03 * p, 1 - 0.03 * p, 1);
    });
    setOpacity(this.row, alpha);
    return elapsed <= end && !this.isCutDone(time);
  }

  dispose(): void {
    this.row.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    });
    for (const cap of this.caps) cap.legend.texture.dispose();
  }
}
