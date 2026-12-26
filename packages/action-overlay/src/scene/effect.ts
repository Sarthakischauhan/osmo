// What every transient effect (ripple, pill, card, keycaps, scroll, edge glow) has in common.

import type * as THREE from "three";
import { cutFactor } from "../timeline";

export abstract class Effect {
  private cutAt: number | null = null;
  private cutMs = 0;

  constructor(
    readonly object: THREE.Object3D,
    readonly start: number,
  ) {}

  cut(time: number, ms: number): void {
    if (this.cutAt !== null && this.cutAt + this.cutMs <= time + ms) return;
    this.cutAt = time;
    this.cutMs = ms;
  }

  protected cutAlpha(time: number): number {
    return cutFactor(time, this.cutAt, this.cutMs);
  }

  protected isCutDone(time: number): boolean {
    return this.cutAt !== null && time >= this.cutAt + this.cutMs;
  }

  abstract update(time: number): boolean;

  abstract dispose(): void;
}
