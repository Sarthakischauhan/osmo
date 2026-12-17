// The click ripple: staggered rings spreading over the screen plane plus a soft flash, drawn by one small shader so
// ring edges stay crisp at any radius. Indigo for a left click, amber for a right click.

import * as THREE from "three";
import { rippleFrame } from "../timeline";
import { AMBER, INDIGO } from "../theme";
import type { Point } from "../types";
import { Effect } from "./effect";
import { LAYER, toWorld, type Stage } from "./stage";

const SIZE = 150; // px; the largest ring is well inside this

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uRing;
  uniform vec3 uFlashColor;
  uniform vec3 uRings[3]; // radius, width, alpha (px, px, 0..1)
  uniform vec2 uFlash;    // radius, alpha
  uniform float uSize;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * uSize;
    float ring = 0.0;
    for (int i = 0; i < 3; i++) {
      vec3 R = uRings[i];
      float d = abs(r - R.x) - R.y * 0.5;
      ring = max(ring, R.z * (1.0 - smoothstep(-0.6, 0.6, d)));
    }
    float flash = uFlash.y * exp(-pow(r / max(uFlash.x, 1.0), 2.0) * 2.2);
    float a = max(ring, flash) * uOpacity;
    vec3 color = mix(uFlashColor, uRing, ring / max(ring + flash, 1e-4));
    gl_FragColor = vec4(color, a);
    #include <colorspace_fragment>
    gl_FragColor.rgb *= gl_FragColor.a;
  }
`;

export class RippleEffect extends Effect {
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  constructor(private readonly stage: Stage, at: Point, start: number, right: boolean) {
    const palette = right ? AMBER : INDIGO;
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uRing: { value: new THREE.Color(palette[1]) },
        uFlashColor: { value: new THREE.Color(palette[2]) },
        uRings: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
        uFlash: { value: new THREE.Vector2() },
        uSize: { value: SIZE },
        uOpacity: { value: 1 },
      },
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), material);
    mesh.renderOrder = LAYER.ripple;
    toWorld(stage, at.x, at.y, 0, mesh.position);
    super(mesh, start);
    this.mesh = mesh;
  }

  update(time: number): boolean {
    const f = rippleFrame(time - this.start, this.stage.reducedMotion);
    const u = this.mesh.material.uniforms;
    const rings = u.uRings!.value as THREE.Vector3[];
    rings.forEach((v, i) => {
      const r = f.rings[i];
      v.set(r?.radius ?? 0, r?.width ?? 0, r?.alpha ?? 0);
    });
    (u.uFlash!.value as THREE.Vector2).set(f.flash.radius, f.flash.alpha);
    u.uOpacity!.value = this.cutAlpha(time);
    this.mesh.visible = time >= this.start;
    return !f.done && !this.isCutDone(time);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
