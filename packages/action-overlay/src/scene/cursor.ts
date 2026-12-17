// The agent's cursor: an extruded, bevelled arrow with a clear-coated white body, an indigo rim, a soft indigo glow
// and a contact shadow on the screen plane. Its pose comes from CursorTrack; this file only draws it.

import * as THREE from "three";
import { ARROW, offsetPolygon, polygonCentroid } from "../cursorShape";
import { INDIGO } from "../theme";
import type { CursorFrame } from "../track";
import type { Point } from "../types";
import { LAYER, disposeTree, setOpacity, toWorld, type Stage } from "./stage";

const BODY_DEPTH = 3.4;
const BEVEL = 1.1;
const HOVER_Z = 14;
const PRESSED_Z = 2;
const RIM = 1.6;

/** A THREE.Shape from a y-down px outline (world y is up). */
function shapeOf(points: readonly Point[]): THREE.Shape {
  const s = new THREE.Shape();
  points.forEach((p, i) => (i === 0 ? s.moveTo(p.x, -p.y) : s.lineTo(p.x, -p.y)));
  s.closePath();
  return s;
}

export class CursorView {
  readonly root = new THREE.Group();
  private readonly pose = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly glow: THREE.Mesh;
  private readonly bodyMaterial: THREE.MeshPhysicalMaterial;
  private readonly center = polygonCentroid(ARROW);
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly stage: Stage) {
    // The bevel grows the outline by BEVEL, so extrude a slightly inset shape: the silhouette is then exactly ARROW
    // and the tip lands on the target pixel.
    const body = new THREE.ExtrudeGeometry(shapeOf(offsetPolygon(ARROW, -BEVEL)), {
      depth: BODY_DEPTH,
      bevelEnabled: true,
      bevelThickness: BEVEL,
      bevelSize: BEVEL,
      bevelSegments: 4,
      curveSegments: 1,
    });
    this.bodyMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.12,
      sheen: 0.4,
      sheenColor: new THREE.Color(INDIGO[4]),
      transparent: true,
    });
    const bodyMesh = new THREE.Mesh(body, this.bodyMaterial);
    bodyMesh.renderOrder = LAYER.cursor;

    // The rim: a thin plate a little larger than the body, just behind it, reading as an indigo edge.
    const rim = new THREE.ExtrudeGeometry(shapeOf(offsetPolygon(ARROW, RIM)), {
      depth: BODY_DEPTH * 0.6,
      bevelEnabled: true,
      bevelThickness: 0.5,
      bevelSize: 0.4,
      bevelSegments: 2,
      curveSegments: 1,
    });
    const rimMesh = new THREE.Mesh(
      rim,
      new THREE.MeshStandardMaterial({
        color: INDIGO[1],
        emissive: new THREE.Color(INDIGO[0]),
        emissiveIntensity: 0.9,
        roughness: 0.4,
        transparent: true,
      }),
    );
    rimMesh.position.z = -BEVEL * 0.6;
    rimMesh.renderOrder = LAYER.cursor - 0.5;
    this.pose.add(rimMesh, bodyMesh);
    this.root.add(this.pose);
    this.root.renderOrder = LAYER.cursor;

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: stage.softDot,
        color: 0x000000,
        transparent: true,
        opacity: 0.32,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.shadow.renderOrder = LAYER.shadow;

    this.glow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: stage.softDot,
        color: new THREE.Color(INDIGO[1]),
        transparent: true,
        opacity: 0.32,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.glow.renderOrder = LAYER.cursorGlow;
  }

  /** The objects to add to the scene. */
  get objects(): THREE.Object3D[] {
    return [this.shadow, this.glow, this.root];
  }

  update(f: CursorFrame, time: number): void {
    const visible = f.alpha > 0.001;
    for (const o of this.objects) o.visible = visible;
    if (!visible) return;
    const reduced = this.stage.reducedMotion;

    // Hover above the screen, sink into it on a press; a slow breathing bob while idle.
    const bob = reduced ? 0 : Math.sin(time / 520) * 1.2;
    const z = THREE.MathUtils.lerp(HOVER_Z + bob, PRESSED_Z, f.press);
    toWorld(this.stage, f.x, f.y, z, this.root.position);
    const s = 1 - 0.09 * f.press;
    this.root.scale.set(s, s, s);

    // Lean into the move (the spring's tilt), tip forward a touch when pressed, and rest at a slight angle so the
    // bevel and clearcoat catch the light even when still.
    this.pose.rotation.set(0.1 + f.tiltX + 0.18 * f.press, -0.12 + f.tiltY, -0.25 * f.tiltY);

    setOpacity(this.root, f.alpha);

    // Contact shadow: offset down-right of the body as from a light above-left; tighter and darker when pressed.
    const lift = (z - PRESSED_Z) / (HOVER_Z - PRESSED_Z);
    const c = this.center;
    toWorld(this.stage, f.x + c.x + 2 + 4 * lift, f.y + c.y + 3 + 5 * lift, 0, this.tmp);
    this.shadow.position.copy(this.tmp);
    const shadowSize = 34 + 16 * lift;
    this.shadow.scale.set(shadowSize, shadowSize * 1.15, 1);
    setOpacity(this.shadow, f.alpha * (0.95 + 0.4 * (1 - lift)));

    // Glow: a soft indigo halo that blooms with speed and on a press.
    toWorld(this.stage, f.x + c.x, f.y + c.y, 0.5, this.tmp);
    this.glow.position.copy(this.tmp);
    const glowSize = 58 + 18 * f.press + Math.min(24, f.speed * 10);
    this.glow.scale.set(glowSize, glowSize, 1);
    setOpacity(this.glow, f.alpha * (0.55 + 0.45 * f.press + Math.min(0.4, f.speed * 0.2)));
  }

  dispose(): void {
    for (const o of this.objects) disposeTree(o);
  }
}
