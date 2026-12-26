import { describe, expect, it } from "vitest";
import { parseSvg, type SvgNode } from "../src/svg/document";
import { SETTLED, poseAt, type Clock } from "../src/svg/motion";
import { mix } from "../src/svg/values";

function animated(inside: string, attrs = ""): SvgNode {
  return parseSvg(`<svg viewBox="0 0 100 100"><path id="track" d="M0 0H100"/><rect width="10" height="10" ${attrs}>${inside}</rect></svg>`)!.root.children[1]!;
}
const pose = (node: SvgNode, clock: Clock) => poseAt(node.attrs, node.animations, node.transform, clock);

describe("animations", () => {
  it("move an attribute through its values, over and over", () => {
    const node = animated('<animate attributeName="x" values="0;10;0" dur="2s" repeatCount="indefinite"/>');
    const x = (clock: number) => Number(pose(node, clock).attrs.get("x"));
    expect([x(0), x(500), x(1000), x(1500), x(2500)]).toEqual([0, 5, 10, 5, 5]);
  });

  it("wait for begin, end after their repeats, and freeze when asked", () => {
    const once = animated('<animate attributeName="x" from="4" to="8" begin="1s" dur="500ms"/>', 'x="2"');
    expect([0, 1250, 1600].map((t) => pose(once, t).attrs.get("x")!.trim())).toEqual(["2", "6", "2"]);
    const kept = animated('<animate attributeName="opacity" to="0" dur="1s" fill="freeze"/>');
    expect([500, 5000].map((t) => Number(pose(kept, t).attrs.get("opacity")))).toEqual([0.5, 0]);
    const placed = animated('<set attributeName="fill" to="red" begin="1s"/>', 'fill="blue"');
    expect([0, 1500].map((t) => pose(placed, t).attrs.get("fill"))).toEqual(["blue", "red"]);
  });

  it("follow key times, splines and steps", () => {
    const keyed = animated('<animate attributeName="x" values="0;10;20" keyTimes="0;.9;1" dur="1s"/>');
    expect(Number(pose(keyed, 450).attrs.get("x"))).toBeCloseTo(5);
    const eased = animated('<animate attributeName="x" values="0;10" calcMode="spline" keySplines=".5 0 .5 1" dur="1s"/>');
    expect(Number(pose(eased, 200).attrs.get("x"))).toBeLessThan(1.5);
    expect(Number(pose(eased, 500).attrs.get("x"))).toBeCloseTo(5, 1);
    const stepped = animated('<animate attributeName="x" values="1;2;3" calcMode="discrete" dur="3s"/>');
    expect([500, 1500, 2500].map((t) => pose(stepped, t).attrs.get("x"))).toEqual(["1", "2", "3"]);
  });

  it("replace the transform, or add to it", () => {
    const replaced = animated('<animateTransform attributeName="transform" type="translate" values="0;40" dur="1s"/>', 'transform="translate(9 9)"');
    expect(pose(replaced, 500).transform).toEqual([1, 0, 0, 1, 20, 0]);
    const added = animated('<animateTransform attributeName="transform" type="scale" values="1;3" additive="sum" dur="1s"/>', 'transform="translate(9 9)"');
    expect(pose(added, 500).transform).toEqual([2, 0, 0, 2, 9, 9]);
  });

  it("travel along a path, turning with it", () => {
    const node = animated('<animateMotion dur="1s" rotate="auto"><mpath href="#track"/></animateMotion>');
    expect(pose(node, 500).motion).toEqual([1, 0, 0, 1, 50, 0]);
    const down = animated('<animateMotion dur="1s" rotate="auto" path="M0 0V10"/>');
    expect(pose(down, 500).motion.map((v) => Math.round(v))).toEqual([0, 1, -1, 0, 0, 5]);
    const back = animated('<animateMotion dur="1s" keyPoints="0;1;0" keyTimes="0;.5;1" path="M0 0H10"/>');
    expect(pose(back, 750).motion[4]).toBeCloseTo(5);
  });

  it("stand still for reduced motion: loops at rest, one-off changes at their end", () => {
    expect(pose(animated('<animate attributeName="x" values="5;9" dur="1s" repeatCount="indefinite"/>', 'x="2"'), SETTLED).attrs.get("x")).toBe("2");
    expect(pose(animated('<animate attributeName="opacity" values="0;1" dur="1s" fill="freeze"/>', 'opacity="0"'), SETTLED).attrs.get("opacity")).toBe("1");
  });
});

describe("mix", () => {
  it("blends numbers inside any text, and colors", () => {
    expect(mix("M0 0L10 0", "M0 10L10 20", 0.5).replace(/\s+/g, " ")).toBe("M 0 5L 10 10");
    expect(mix("#000", "#ff0000", 0.5)).toBe("rgba(128, 0, 0, 1)");
  });

  it("jumps halfway between things that do not blend", () => {
    expect(mix("gold", "red", 0.4)).toBe("gold");
    expect(mix("M0 0L1 1", "M0 0H1", 0.6)).toBe("M0 0H1");
  });
});
