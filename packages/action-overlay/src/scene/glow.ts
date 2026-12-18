// A soft region: a rounded rectangle (or an ellipse) filled faintly and/or glowing just outside its edge, drawn by one
// small distance-field shader so the edge stays smooth at any size. The faint fill of a highlight and the glow round a
// framed window are both this.

import * as THREE from "three";
import type { PxRect } from "../annotate";
import { toWorld, type Stage } from "./stage";

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec2 uPlane;   // the quad's size, px
  uniform vec2 uHalf;    // the region's half size, px
  uniform float uRadius; // corner radius, px
  uniform float uEllipse;
  uniform vec3 uColor;
  uniform float uFill;   // alpha inside
  uniform float uGlow;   // alpha of the glow at the edge
  uniform float uGlowWidth;
  uniform float uOpacity;
  varying vec2 vUv;

  float roundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 p = (vUv - 0.5) * uPlane;
    float d = uEllipse > 0.5
      ? (length(p / uHalf) - 1.0) * min(uHalf.x, uHalf.y)
      : roundBox(p, uHalf, uRadius);
    float fill = uFill * (1.0 - smoothstep(-0.75, 0.75, d));
    float glow = uGlow * exp(-max(d, 0.0) / uGlowWidth) * smoothstep(-6.0, 0.0, d);
    float a = clamp(max(fill, glow), 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
    gl_FragColor.rgb *= gl_FragColor.a;
  }
`;

export interface RegionOptions {
  color: string;
  radius?: number;
  ellipse?: boolean;
  fill?: number;
  glow?: number;
  glowWidth?: number;
  renderOrder: number;
}

/** A mesh covering `rect` plus room for the glow; set its strength with `setOpacity`. */
export class RegionGlow {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  constructor(stage: Stage, rect: PxRect, opts: RegionOptions) {
    const glowWidth = opts.glowWidth ?? 10;
    const room = (opts.glow ?? 0) > 0 ? glowWidth * 5 : 2;
    const plane = { x: rect.w + room * 2, y: rect.h + room * 2 };
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uPlane: { value: new THREE.Vector2(plane.x, plane.y) },
        uHalf: { value: new THREE.Vector2(rect.w / 2, rect.h / 2) },
        uRadius: { value: Math.min(opts.radius ?? 10, rect.w / 2, rect.h / 2) },
        uEllipse: { value: opts.ellipse ? 1 : 0 },
        uColor: { value: new THREE.Color(opts.color) },
        uFill: { value: opts.fill ?? 0 },
        uGlow: { value: opts.glow ?? 0 },
        uGlowWidth: { value: glowWidth },
        uOpacity: { value: 0 },
      },
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(plane.x, plane.y), material);
    this.mesh.renderOrder = opts.renderOrder;
    this.mesh.frustumCulled = false;
    toWorld(stage, rect.x + rect.w / 2, rect.y + rect.h / 2, 0, this.mesh.position);
    this.setOpacity(0);
  }

  setOpacity(alpha: number): void {
    this.mesh.material.uniforms.uOpacity!.value = alpha;
    this.mesh.visible = alpha > 0.001;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
