// The shared frame of reference: a perspective camera placed so that one world unit is one CSS pixel on the screen
// plane (z = 0), with the world origin at the screen's center and y pointing up.

import * as THREE from "three";
import type { ThemeTokens } from "../theme";

export const FOV_DEGREES = 30;

export interface Stage {
  width: number;
  height: number;
  dpr: number;
  distance: number;
  theme: ThemeTokens;
  reducedMotion: boolean;
  softDot: THREE.Texture;
}

export function cameraDistance(height: number): number {
  return height / 2 / Math.tan(THREE.MathUtils.degToRad(FOV_DEGREES / 2));
}

export function toWorld(stage: Stage, px: number, py: number, z = 0, out = new THREE.Vector3()): THREE.Vector3 {
  const k = (stage.distance - z) / stage.distance;
  return out.set((px - stage.width / 2) * k, (stage.height / 2 - py) * k, z);
}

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

export function disposeTree(root: THREE.Object3D, keep: ReadonlySet<object> = new Set()): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!keep.has(mesh.geometry)) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) if (!keep.has(m)) m.dispose();
  });
}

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

export const LAYER = {
  edges: 0,
  board: 0.5,
  boardContent: 0.7,
  annotation: 0.9,
  ripple: 1,
  shadow: 2,
  scroll: 4,
  keycaps: 5,
  card: 6,
  pill: 7,
  bubble: 7.5,
  cursorGlow: 8,
  cursor: 9,
} as const;
