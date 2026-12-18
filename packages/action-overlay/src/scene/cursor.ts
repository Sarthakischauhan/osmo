// The agent's cursor: an extruded, bevelled arrow with a clear-coated white body, an indigo rim, a soft indigo glow
// and a contact shadow on the screen plane; or, as the "buddy" style, a glossy rounded indigo triangle with a pale rim
// (Clicky-style). Its pose comes from CursorTrack; this file only draws it.

import * as THREE from "three";
import { ARROW, BUDDY, offsetPolygon, polygonCentroid } from "../cursorShape";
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

export type CursorStyle = "arrow" | "buddy";

export class CursorView {
  readonly root = new THREE.Group();
  /** Turns (a point's flight faces where it goes) and scales (the swoop) about the tip. */
  private readonly spin = new THREE.Group();
  private readonly pose = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly glow: THREE.Mesh;
  private readonly bodyMaterial: THREE.MeshPhysicalMaterial;
  private readonly center: Point;
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly stage: Stage, style: CursorStyle = "arrow") {
    const buddy = style === "buddy";
    const outline = buddy ? BUDDY : ARROW;
    this.center = polygonCentroid(outline);
    // The bevel grows the outline by BEVEL, so extrude a slightly inset shape: the silhouette is then exactly the
    // outline and the tip lands on the target pixel.
    const body = new THREE.ExtrudeGeometry(shapeOf(offsetPolygon(outline, -BEVEL)), {
      depth: BODY_DEPTH,
      bevelEnabled: true,
      bevelThickness: BEVEL,
      bevelSize: BEVEL,
      bevelSegments: 4,
      curveSegments: 1,
    });
    this.bodyMaterial = buddy
      ? new THREE.MeshPhysicalMaterial({
          // Glossy indigo, lit a little from within so it stays vivid on dark wallpaper.
          color: new THREE.Color(INDIGO[1]),
          emissive: new THREE.Color(INDIGO[0]),
          emissiveIntensity: 0.35,
          roughness: 0.22,
          metalness: 0,
          clearcoat: 1,
          clearcoatRoughness: 0.08,
          sheen: 0.5,
          sheenColor: new THREE.Color(INDIGO[3]),
          transparent: true,
        })
      : new THREE.MeshPhysicalMaterial({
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

    // The rim: a thin plate a little larger than the body, just behind it, reading as an indigo edge (a pale one round
    // the indigo buddy, so it holds its shape on any background).
    const rim = new THREE.ExtrudeGeometry(shapeOf(offsetPolygon(outline, buddy ? RIM * 0.8 : RIM)), {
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
        color: buddy ? INDIGO[4] : INDIGO[1],
        emissive: new THREE.Color(buddy ? INDIGO[3] : INDIGO[0]),
        emissiveIntensity: buddy ? 0.5 : 0.9,
        roughness: 0.4,
        transparent: true,
      }),
    );
    rimMesh.position.z = -BEVEL * 0.6;
    rimMesh.renderOrder = LAYER.cursor - 0.5;
    this.pose.add(rimMesh, bodyMesh);
    this.spin.add(this.pose);
    this.root.add(this.spin);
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
    // In flight it also rises off the screen with the swoop, so its shadow spreads and drifts as it would.
    const swoop = f.scale;
    const spin = f.spin;
    const bob = reduced ? 0 : Math.sin(time / 520) * 1.2;
    const z = THREE.MathUtils.lerp(HOVER_Z + bob + (swoop - 1) * 70, PRESSED_Z, f.press);
    toWorld(this.stage, f.x, f.y, z, this.root.position);
    const s = 1 - 0.09 * f.press;
    this.root.scale.set(s, s, s);
    // In flight: turned about the tip to face where it goes (screen angles are clockwise, world z is anticlockwise)
    // and grown by the swoop.
    this.spin.rotation.set(0, 0, -spin);
    this.spin.scale.set(swoop, swoop, swoop);

    // Lean into the move (the spring's tilt), tip forward a touch when pressed, and rest at a slight angle so the
    // bevel and clearcoat catch the light even when still.
    this.pose.rotation.set(0.1 + f.tiltX + 0.18 * f.press, -0.12 + f.tiltY, -0.25 * f.tiltY);

    setOpacity(this.root, f.alpha);

    // Contact shadow: offset down-right of the body as from a light above-left; tighter and darker when pressed.
    const lift = (z - PRESSED_Z) / (HOVER_Z - PRESSED_Z);
    // The body's middle, turned and scaled with it.
    const cosS = Math.cos(spin);
    const sinS = Math.sin(spin);
    const c = {
      x: (this.center.x * cosS - this.center.y * sinS) * swoop,
      y: (this.center.x * sinS + this.center.y * cosS) * swoop,
    };
    toWorld(this.stage, f.x + c.x + 2 + 4 * lift, f.y + c.y + 3 + 5 * lift, 0, this.tmp);
    this.shadow.position.copy(this.tmp);
    const shadowSize = (34 + 16 * lift) * swoop;
    this.shadow.scale.set(shadowSize, shadowSize * 1.15, 1);
    setOpacity(this.shadow, f.alpha * Math.max(0.3, 0.95 + 0.4 * (1 - lift)));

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
