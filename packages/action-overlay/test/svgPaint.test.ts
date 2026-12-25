import { describe, expect, it } from "vitest";
import { parseSvg } from "../src/svg/document";
import { SETTLED, type Clock } from "../src/svg/motion";
import { SvgPainter } from "../src/svg/paint";
import { IDENTITY, type Matrix } from "../src/svg/values";
import { FakeCanvas, asContext, type FakeContext } from "./support/fakeCanvas";

function paint(body: string, { drawn = 1, clock = 0 as Clock, view = IDENTITY as Matrix } = {}): { ctx: FakeContext; layers: FakeCanvas[] } {
  const layers: FakeCanvas[] = [];
  const painter = new SvgPainter(parseSvg(`<svg viewBox="0 0 100 100">${body}</svg>`)!, {
    accent: "#6366f1",
    fontFamily: "system-ui",
    layer: () => {
      const canvas = new FakeCanvas(100, 100);
      layers.push(canvas);
      return { canvas: canvas as unknown as HTMLCanvasElement, ctx: asContext(canvas.context) };
    },
  });
  const ctx = new FakeCanvas(100, 100).context;
  painter.paint(asContext(ctx), view, { clock, drawn: () => drawn });
  return { ctx, layers };
}

describe("SvgPainter", () => {
  it("fills and strokes in the drawing's own colors, black by default, and currentColor in the overlay's accent", () => {
    expect(paint('<rect width="9" height="9"/>').ctx.named("fill")[0]!.state.fillStyle).toBe("#000000");
    const { ctx } = paint('<g fill="none" stroke="currentColor" stroke-width="3"><path d="M0 0H9" stroke-dasharray="2 1"/></g>');
    expect(ctx.named("fill")).toHaveLength(0);
    expect(ctx.named("stroke")[0]!.state).toMatchObject({ strokeStyle: "#6366f1", lineWidth: 3 });
    expect(ctx.named("setLineDash")[0]!.args).toEqual([[2, 1]]);
  });

  it("lets an inline style win over the attribute, and ignores a color that is not one", () => {
    expect(paint('<rect width="9" height="9" fill="red" style="fill: rgb(1, 2, 3)"/>').ctx.named("fill")[0]!.state.fillStyle).toBe("rgb(1, 2, 3)");
    expect(paint('<g fill="teal"><rect width="9" height="9" fill="expression(alert(1))"/></g>').ctx.named("fill")[0]!.state.fillStyle).toBe("teal");
  });

  it("composes transforms with the view", () => {
    const { ctx } = paint('<g transform="translate(10 20)"><rect width="9" height="9" transform="scale(2)"/></g>', { view: [3, 0, 0, 3, 5, 5] });
    expect(ctx.named("fill")[0]!.state.transform).toEqual([6, 0, 0, 6, 35, 65]);
  });

  it("paints a gradient in the shape's own box", () => {
    const { ctx } = paint('<defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></linearGradient></defs><rect x="10" y="10" width="40" height="20" fill="url(#g)"/>');
    const { state } = ctx.named("fill")[0]!;
    expect(state.fillStyle).toMatchObject({ kind: "linear", shape: [0, 0, 0, 1], stops: [[0, "#fff"], [1, "rgba(0, 0, 0, 0.5)"]] });
    expect(state.transform).toEqual([40, 0, 0, 20, 10, 10]);
    expect(ctx.named("moveTo")[0]!.args).toEqual([0, 0]);
  });

  it("traces an outline first and lets the ink in after", () => {
    const early = paint('<rect width="10" height="10" fill="red"/>', { drawn: 0.25 }).ctx;
    expect(early.named("fill")).toHaveLength(0);
    expect(early.named("stroke")[0]!.state).toMatchObject({ strokeStyle: "red", globalAlpha: 1 });
    expect(early.named("lineTo").map((call) => call.args)).toEqual([[10, 0]]);
    const later = paint('<rect width="10" height="10" fill="red"/>', { drawn: 0.9 }).ctx;
    expect(later.named("fill")[0]!.state.globalAlpha).toBeGreaterThan(0.8);
    expect(paint('<rect width="10" height="10" fill="red"/>', { drawn: 0 }).ctx.calls.filter((c) => c.name === "stroke" || c.name === "fill")).toHaveLength(0);
  });

  it("draws glows, shadows and see-through groups on a layer of their own", () => {
    const glow = '<defs><filter id="f"><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>';
    const { ctx, layers } = paint(`${glow}<g filter="url(#f)" transform="scale(3)"><rect width="9" height="9"/></g>`);
    expect(ctx.named("drawImage").map((call) => call.state.filter)).toEqual(["blur(6px)", "none"]);
    expect(layers[0]!.context.named("fill")).toHaveLength(1);
    const faded = paint('<g opacity=".4"><rect width="9" height="9"/><rect width="9" height="9"/></g>');
    expect(faded.ctx.named("drawImage")[0]!.state.globalAlpha).toBe(0.4);
    expect(paint('<rect width="9" height="9" opacity=".4"/>').layers).toHaveLength(0);
  });

  it("clips to a clip path, and leaves what is not drawn out of the picture", () => {
    const { ctx } = paint('<defs><clipPath id="c"><circle cx="5" cy="5" r="4"/></clipPath></defs><rect width="9" height="9" clip-path="url(#c)"/>');
    const order = ctx.calls.map((call) => call.name);
    expect(order.indexOf("clip")).toBeLessThan(order.indexOf("fill"));
    expect(ctx.named("fill")).toHaveLength(1);
  });

  it("lays out text by its anchor, run by run", () => {
    const { ctx } = paint('<text x="50" y="20" text-anchor="middle" font-size="10" fill="navy">ab<tspan dx="5" font-weight="700">cd</tspan></text>');
    expect(ctx.named("fillText").map((call) => call.args)).toEqual([["ab", 30, 20], ["cd", 55, 20]]);
    expect(ctx.named("fillText")[1]!.state.font).toBe("normal 700 10px system-ui");
  });

  it("reshapes what is animated", () => {
    const body = '<circle r="10" cx="50" cy="50"><animate attributeName="r" values="10;30" dur="1s" repeatCount="indefinite"/></circle>';
    const top = (clock: Clock) => paint(body, { clock }).ctx.named("moveTo")[0]!.args[1];
    expect([top(0), top(500), top(SETTLED)]).toEqual([40, 30, 40]);
  });
});
