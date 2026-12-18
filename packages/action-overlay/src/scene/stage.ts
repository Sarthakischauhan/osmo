// The shared frame of reference: a perspective camera placed so that one world unit is one CSS pixel on the screen
// plane (z = 0), with the world origin at the screen's center and y pointing up.

import * as THREE from "three";
import type { ThemeTokens } from "../theme";

export const FOV_DEGREES = 30;

export interface Stage {
  /** CSS px. */
  width: number;
  height: number;
  /** Device pixel ratio the textures are drawn at. */
  dpr: number;
  /** Camera distance from the screen plane, in px. */
  distance: number;
  theme: ThemeTokens;
  reducedMotion: boolean;
  /** Shared soft radial falloff (white), for shadows and glows. */
  softDot: THREE.Texture;
}

export function cameraDistance(height: number): number {
  return height / 2 / Math.tan(THREE.MathUtils.degToRad(FOV_DEGREES / 2));
}

/** The world point at depth `z` that the camera sees at screen pixel (`px`, `py`). Things raised off the screen plane
 * are pulled toward the center by the perspective factor so they still land on the exact pixel. */
export function toWorld(stage: Stage, px: number, py: number, z = 0, out = new THREE.Vector3()): THREE.Vector3 {
  const k = (stage.distance - z) / stage.distance;
  return out.set((px - stage.width / 2) * k, (stage.height / 2 - py) * k, z);
}

/** Sets every material under `root` to `alpha` times the opacity it was built with. */
export function setOpacity(root: THREE.Object3D, alpha: number): void {
  root.visible = alpha > 0.001;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const base = (m.userData.baseOpacity as number | undefined) ?? (m.userData.baseOpacity = m.opacity);
      m.opacity = base * alpha;
    }
  });
}

/** Disposes every geometry and material under `root` (textures are the caller's: some are shared). */
export function disposeTree(root: THREE.Object3D, keep: ReadonlySet<object> = new Set()): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!keep.has(mesh.geometry)) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) if (!keep.has(m)) m.dispose();
  });
}

/** A flat textured quad of `width` x `height` px, drawn over the scene without depth. */
export function texturedPlane(texture: THREE.Texture, width: number, height: number, renderOrder: number): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.renderOrder = renderOrder;
  return mesh;
}

/** Draw order, back to front. */
export const LAYER = {
  edges: 0,
  /** Diagram and chart boards, then what is drawn on them, then annotations (rings, arrows, sketches, SVG paths). */
  board: 0.5,
  boardContent: 0.7,
  annotation: 0.9,
  ripple: 1,
  shadow: 2,
  scroll: 4,
  keycaps: 5,
  card: 6,
  pill: 7,
  /** The speech bubble of a point (and annotation labels). */
  bubble: 7.5,
  cursorGlow: 8,
  cursor: 9,
} as const;
