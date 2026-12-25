import type { Ctx2D } from "../../src/svg/paint";

export interface Call {
  name: string;
  args: unknown[];
  state: { fillStyle: unknown; strokeStyle: unknown; globalAlpha: number; filter: string; lineWidth: number; font: string; transform: number[] };
}

export class FakeContext {
  readonly calls: Call[] = [];
  fillStyle: unknown = "#000000";
  strokeStyle: unknown = "#000000";
  globalAlpha = 1;
  filter = "none";
  lineWidth = 1;
  font = "";
  letterSpacing = "0px";
  private transform = [1, 0, 0, 1, 0, 0];

  constructor(readonly canvas: { width: number; height: number }) {}

  private record(name: string, args: unknown[]): void {
    const { fillStyle, strokeStyle, globalAlpha, filter, lineWidth, font, transform } = this;
    this.calls.push({ name, args, state: { fillStyle, strokeStyle, globalAlpha, filter, lineWidth, font, transform } });
  }

  setTransform(...m: number[]): void { this.transform = m; }
  measureText(text: string): { width: number } { return { width: text.length * 10 }; }
  save(): void { this.record("save", []); }
  restore(): void { this.record("restore", []); }
  clearRect(...args: number[]): void { this.record("clearRect", args); }
  beginPath(): void { this.record("beginPath", []); }
  closePath(): void { this.record("closePath", []); }
  moveTo(...args: number[]): void { this.record("moveTo", args); }
  lineTo(...args: number[]): void { this.record("lineTo", args); }
  clip(): void { this.record("clip", []); }
  fill(rule: string): void { this.record("fill", [rule]); }
  stroke(): void { this.record("stroke", []); }
  setLineDash(dash: number[]): void { this.record("setLineDash", [dash]); }
  fillText(...args: unknown[]): void { this.record("fillText", args); }
  strokeText(...args: unknown[]): void { this.record("strokeText", args); }
  drawImage(...args: unknown[]): void { this.record("drawImage", args); }
  createLinearGradient(...line: number[]): object { return this.gradient("linear", line); }
  createRadialGradient(...circles: number[]): object { return this.gradient("radial", circles); }

  private gradient(kind: string, shape: number[]): object {
    const stops: [number, string][] = [];
    return { kind, shape, stops, addColorStop: (offset: number, color: string) => stops.push([offset, color]) };
  }

  named(name: string): Call[] { return this.calls.filter((call) => call.name === name); }
}

export class FakeCanvas {
  readonly context: FakeContext;

  constructor(readonly width: number, readonly height: number) {
    this.context = new FakeContext(this);
  }

  getContext(): FakeContext { return this.context; }
}

export const asContext = (ctx: FakeContext): Ctx2D => ctx as unknown as Ctx2D;
