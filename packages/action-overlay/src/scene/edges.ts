// The "look" (screenshot) cue: a thin indigo frame glowing on the screen edges, with one highlight sweeping round.
// Kept subtle: it says "the agent looked", not "something went wrong".

import * as THREE from "three";
import { INDIGO } from "../theme";
import { lookFrame } from "../timeline";
import { Effect } from "./effect";
import { LAYER, type Stage } from "./stage";

const fragmentShader = /* glsl */ `
  uniform vec2 uSize;     // px
  uniform float uAlpha;
  uniform float uSweep;   // 0..1 round the perimeter, < 0 for none
  uniform vec3 uColor;
  uniform vec3 uHighlight;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * uSize;
    float dl = p.x, dr = uSize.x - p.x, db = p.y, dt = uSize.y - p.y;
    float d = min(min(dl, dr), min(db, dt));
    // Position round the perimeter, clockwise from the top-left corner.
    float W = uSize.x, H = uSize.y, L = 2.0 * (W + H);
    float s;
    if (d == dt) s = p.x;
    else if (d == dr) s = W + (H - p.y);
    else if (d == db) s = W + H + (W - p.x);
    else s = 2.0 * W + H + p.y;
    float along = s / L;
    float gap = abs(along - uSweep);
    gap = min(gap, 1.0 - gap) * L;
    float highlight = uSweep < 0.0 ? 0.0 : exp(-pow(gap / 220.0, 2.0));
    float line = 1.0 - smoothstep(1.0, 2.2, d);
    float glow = exp(-d / 9.0);
    float a = uAlpha * (line * (0.55 + 0.45 * highlight) + glow * (0.18 + 0.32 * highlight));
    vec3 color = mix(uColor, uHighlight, highlight);
    gl_FragColor = vec4(color, clamp(a, 0.0, 1.0));
    #include <colorspace_fragment>
    gl_FragColor.rgb *= gl_FragColor.a;
  }
`;

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export class EdgeGlowEffect extends Effect {
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  constructor(private readonly stage: Stage, start: number) {
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uSize: { value: new THREE.Vector2(stage.width, stage.height) },
        uAlpha: { value: 0 },
        uSweep: { value: -1 },
        uColor: { value: new THREE.Color(INDIGO[1]) },
        uHighlight: { value: new THREE.Color(INDIGO[3]) },
      },
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
    });
    // A unit plane scaled to the screen every frame, so a resize mid-effect still fits.
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    mesh.renderOrder = LAYER.edges;
    super(mesh, start);
    this.mesh = mesh;
  }

  update(time: number): boolean {
    const f = lookFrame(time - this.start, this.stage.reducedMotion);
    const { width, height } = this.stage;
    this.mesh.scale.set(width, height, 1);
    const u = this.mesh.material.uniforms;
    (u.uSize!.value as THREE.Vector2).set(width, height);
    u.uAlpha!.value = f.alpha * 0.7 * this.cutAlpha(time);
    u.uSweep!.value = f.sweep;
    this.mesh.visible = f.alpha > 0;
    return !f.done && !this.isCutDone(time);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
