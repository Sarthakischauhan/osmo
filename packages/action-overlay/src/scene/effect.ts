// What every transient effect (ripple, pill, card, keycaps, scroll, edge glow) has in common.

import type * as THREE from "three";
import { cutFactor } from "../timeline";

export abstract class Effect {
  /** Set when the effect is replaced or cleared: it fades out from then. */
  private cutAt: number | null = null;
  private cutMs = 0;

  constructor(
    readonly object: THREE.Object3D,
    /** Clock time the effect starts. */
    readonly start: number,
  ) {}

  /** Fade out over `ms` from `time` (no-op if it is already fading out sooner). */
  cut(time: number, ms: number): void {
    if (this.cutAt !== null && this.cutAt + this.cutMs <= time + ms) return;
    this.cutAt = time;
    this.cutMs = ms;
  }

  /** 1, or less while a cut fades it. */
  protected cutAlpha(time: number): number {
    return cutFactor(time, this.cutAt, this.cutMs);
  }

  protected isCutDone(time: number): boolean {
    return this.cutAt !== null && time >= this.cutAt + this.cutMs;
  }

  /** Brings the effect to `time`. Returns false once it has finished and can be disposed. */
  abstract update(time: number): boolean;

  abstract dispose(): void;
}
