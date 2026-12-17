// Scrolling: a small capsule beside the pointer with lit chevrons rippling in the scroll direction.

import * as THREE from "three";
import { INDIGO } from "../theme";
import { clamp, clamp01, scrollDuration, scrollFrame } from "../timeline";
import type { Point } from "../types";
import { createSurface, drawPanel, type Surface } from "../textures";
import { Effect } from "./effect";
import { LAYER, setOpacity, texturedPlane, toWorld, type Stage } from "./stage";

const CAPSULE_W = 34;
const CAPSULE_H = 64;
const PAD = 10;

/** A chevron pointing down the screen (world -y), centered on the origin. */
function chevronGeometry(): THREE.ExtrudeGeometry {
  const arm = 7.5;
  const t = 2.4; // stroke thickness
  const s = new THREE.Shape();
  s.moveTo(-arm, arm / 2);
  s.lineTo(0, -arm / 2);
  s.lineTo(arm, arm / 2);
  s.lineTo(arm, arm / 2 + t);
  s.lineTo(0, -arm / 2 + t);
  s.lineTo(-arm, arm / 2 + t);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 2,
    bevelEnabled: true,
    bevelThickness: 0.6,
    bevelSize: 0.45,
    bevelSegments: 2,
    curveSegments: 1,
  });
  g.center();
  return g;
}

export class ScrollEffect extends Effect {
  private readonly group = new THREE.Group();
  private readonly capsule: Surface;
  private readonly chevrons: THREE.Mesh<THREE.ExtrudeGeometry, THREE.MeshStandardMaterial>[] = [];

  constructor(private readonly stage: Stage, private readonly amount: number, anchor: Point, start: number, private readonly scrollAt: number) {
    const group = new THREE.Group();
    super(group, start);
    this.group = group;

    this.capsule = createSurface(CAPSULE_W + PAD * 2, CAPSULE_H + PAD * 2, stage.dpr);
    drawPanel(this.capsule.ctx, PAD, CAPSULE_W, CAPSULE_H, stage.theme, CAPSULE_W / 2);
    this.capsule.texture.needsUpdate = true;
    const back = texturedPlane(this.capsule.texture, this.capsule.width, this.capsule.height, LAYER.scroll);
    group.add(back);

    const geometry = chevronGeometry();
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(INDIGO[2]),
      emissive: new THREE.Color(INDIGO[0]),
      emissiveIntensity: 0.7,
      roughness: 0.35,
      transparent: true,
      depthTest: false,
    });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(i === 0 ? geometry : geometry.clone(), i === 0 ? material : material.clone());
      m.renderOrder = LAYER.scroll + 0.5;
      m.position.z = 3;
      group.add(m);
      this.chevrons.push(m);
    }

    // To the left of the pointer, since the cursor's own body takes the space to its right; to the right of the
    // cursor's body only when there is no room on the left.
    const margin = 12;
    let x = anchor.x - 18 - CAPSULE_W;
    if (x < margin) x = anchor.x + 40;
    const y = clamp(anchor.y - CAPSULE_H / 2, margin, Math.max(margin, stage.height - margin - CAPSULE_H));
    toWorld(stage, x + CAPSULE_W / 2, y + CAPSULE_H / 2, 2, group.position);
  }

  update(time: number): boolean {
    const elapsed = time - this.start;
    if (elapsed < 0) {
      this.group.visible = false;
      return true;
    }
    // The capsule shows from the start; the chevrons move once the real scroll begins.
    const scrolled = time - this.scrollAt;
    const f = scrollFrame(scrolled, this.amount, this.stage.reducedMotion);
    const total = scrollDuration(this.amount, this.stage.reducedMotion);
    const fadeOut = 1 - clamp01((scrolled - (total - 260)) / 260);
    const alpha = clamp01(elapsed / 120) * fadeOut * this.cutAlpha(time);
    const rise = clamp01(scrolled / 140);
    this.chevrons.forEach((m, i) => {
      const c = f.chevrons[i];
      m.visible = c !== undefined;
      if (!c) return;
      m.position.y = -c.offset; // offsets are screen px (y down); world y is up
      m.rotation.z = f.direction === 1 ? 0 : Math.PI;
      m.material.userData.baseOpacity = c.alpha * rise;
    });
    setOpacity(this.group, alpha);
    return (scrolled < 0 || !f.done) && !this.isCutDone(time);
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    });
    this.capsule.texture.dispose();
  }
}
