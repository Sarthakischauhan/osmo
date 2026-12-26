import { describe, expect, it } from "vitest";
import * as drawings from "../demo/drawings";
import { SVG_LIMITS, parseSvg, shapeBounds, type GroupNode, type SvgNode } from "../src/svg/document";
import { MarkupError, parseMarkup } from "../src/svg/markup";

const wrap = (body: string, attrs = 'viewBox="0 0 100 100"') => `<svg ${attrs}>${body}</svg>`;
const DOT = '<circle cx="5" cy="5" r="4"/>';
const tags = (node: SvgNode): unknown => (node.kind === "group" ? node.children.map(tags) : node.kind === "shape" ? node.tag : node.runs.map((run) => run.text).join(""));

describe("parseMarkup", () => {
  const limits = { chars: 1000, elements: 10, depth: 4 };

  it("reads elements, attributes, text, comments, CDATA and entities", () => {
    const root = parseMarkup(`<?xml version="1.0"?><!-- hi --><a x='1' y="&lt;2&#x41;"><b/>one &amp; <![CDATA[<two>]]></a>`, limits);
    expect(root.tag).toBe("a");
    expect([...root.attrs]).toEqual([["x", "1"], ["y", "<2A"]]);
    expect(root.children).toEqual([{ tag: "b", attrs: new Map(), children: [] }, "one & ", "<two>"]);
  });

  it.each([
    ["an unclosed element", "<a><b></a>"],
    ["a stray close", "</a>"],
    ["two roots", "<a/><b/>"],
    ["text outside", "<a/>hello"],
    ["an unquoted attribute", "<a x=1/>"],
    ["a repeated attribute", '<a x="1" x="2"/>'],
    ["a bare ampersand", "<a>you & me</a>"],
    ["an unknown entity", "<a>&boom;</a>"],
    ["an inherited name as an entity", "<a>&constructor;</a>"],
    ["a doctype", '<!DOCTYPE a [<!ENTITY boom "boom">]><a>&boom;</a>'],
    ["too many characters", `<a>${"x".repeat(1000)}</a>`],
    ["too many elements", `<a>${"<b/>".repeat(10)}</a>`],
    ["too much nesting", "<a><a><a><a><a></a></a></a></a></a>"],
    ["nothing", ""],
  ])("refuses %s", (_, source) => {
    expect(() => parseMarkup(source, limits)).toThrow(MarkupError);
  });
});

describe("parseSvg", () => {
  it("builds the shapes, groups and text of a drawing, in order", () => {
    const drawing = parseSvg(wrap(`<title> A  cat </title><g fill="red">${DOT}<path d="M0 0L9 9"/></g><text x="5">hi <tspan font-weight="700">there</tspan></text>`))!;
    expect(drawing.title).toBe("A cat");
    expect(tags(drawing.root)).toEqual([["circle", "path"], "hi there"]);
    expect(drawing.leaves.map((leaf) => leaf.order)).toEqual([0, 1, 2]);
    expect(drawing).toMatchObject({ viewBox: [0, 0, 100, 100], stretch: false, moving: false });
  });

  it("takes its size from width and height when it has no viewBox, and needs one of them", () => {
    expect(parseSvg(wrap(DOT, 'width="40" height="20px"'))!.viewBox).toEqual([0, 0, 40, 20]);
    expect(parseSvg(wrap(DOT, ""))).toBeNull();
    expect(parseSvg(wrap(DOT, 'viewBox="0 0 0 10"'))).toBeNull();
    expect(parseSvg(wrap(DOT, 'viewBox="0 0 9 9" preserveAspectRatio="none"'))!.stretch).toBe(true);
  });

  it("draws nothing executable or external: only known shapes get through", () => {
    const hostile = wrap(`
      <script>alert(1)</script>
      <style>@import url(https://evil.example/x.css);</style>
      <image href="https://evil.example/pixel.png" width="10" height="10"/>
      <foreignObject width="10" height="10"><iframe src="https://evil.example"/></foreignObject>
      <a href="javascript:alert(1)">${DOT}</a>
      <use href="https://evil.example/sprite.svg#x"/>
      <circle cx="5" cy="5" r="4" onload="alert(1)" onclick="alert(1)" fill="url(https://evil.example/#p)"/>`);
    const drawing = parseSvg(hostile)!;
    expect(tags(drawing.root)).toEqual(["circle"]);
    expect(parseSvg(wrap("<script>alert(1)</script>"))).toBeNull();
  });

  it("copies what <use> points to, and fits a symbol into its box", () => {
    const drawing = parseSvg(wrap(`<defs><g id="pair">${DOT}${DOT}</g><symbol id="s" viewBox="0 0 10 10">${DOT}</symbol></defs><use href="#pair" x="7" y="3"/><use xlink:href="#s" width="50" height="50"/>`))!;
    expect(tags(drawing.root)).toEqual([[["circle", "circle"]], [["circle"]]]);
    expect(drawing.leaves).toHaveLength(3);
    expect((drawing.root.children[0] as GroupNode).transform).toEqual([1, 0, 0, 1, 7, 3]);
    expect((drawing.root.children[1] as GroupNode).transform).toEqual([5, 0, 0, 5, 0, 0]);
  });

  it("stops a drawing that refers to itself or multiplies itself", () => {
    expect(tags(parseSvg(wrap(`${DOT}<g id="loop"><use href="#loop"/></g>`))!.root)).toEqual(["circle", [[[]]]]);
    const layers = Array.from({ length: 10 }, (_, i) => `<g id="l${i + 1}">${`<use href="#l${i}"/>`.repeat(10)}</g>`).join("");
    expect(parseSvg(wrap(`<defs><g id="l0">${DOT}</g>${layers}</defs><use href="#l10"/>`))).toBeNull();
  });

  it("refuses drawings too big to draw every frame", () => {
    const animated = '<circle r="4"><animate attributeName="r" values="1;2" dur="1s"/></circle>';
    const curve = "C1 2 3 4 5 6";
    expect(parseSvg(wrap(DOT.repeat(SVG_LIMITS.elements)))).toBeNull();
    expect(parseSvg(wrap(animated.repeat(SVG_LIMITS.animations + 1)))).toBeNull();
    expect(parseSvg(wrap('<g filter="url(#f)"/>'.repeat(SVG_LIMITS.filtered + 1) + DOT))).toBeNull();
    expect(parseSvg(wrap(`<path d="M0 0${curve.repeat(2600)}"/>`))).toBeNull();
    expect(parseSvg(wrap(`${DOT}<!--${"x".repeat(SVG_LIMITS.chars)}-->`))).toBeNull();
  });

  it("reads gradients through their links, and filters as passes", () => {
    const drawing = parseSvg(
      wrap(`<defs>
        <linearGradient id="base"><stop offset="0" stop-color="red"/><stop offset="50%" style="stop-color:blue"/></linearGradient>
        <radialGradient id="ball" href="#base" cx=".2"/><linearGradient id="self" href="#self"/>
        <filter id="glow"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        <filter id="lift"><feDropShadow dx="1" dy="3" stdDeviation="2" flood-opacity=".5"/></filter>
      </defs>${DOT}`),
    )!;
    expect(drawing.gradients.get("ball")).toMatchObject({ radial: true, userSpace: false, stops: [{ offset: 0 }, { offset: 0.5 }] });
    expect(drawing.gradients.get("self")!.stops).toEqual([]);
    expect(drawing.filters.get("glow")).toEqual([{ blur: 4, shadow: null }, { blur: 0, shadow: null }]);
    expect(drawing.filters.get("lift")).toEqual([{ blur: 0, shadow: { dx: 1, dy: 3, blur: 2, color: "black", opacity: 0.5 } }]);
  });

  it("knows the box its shapes fill, leaving out what travels", () => {
    const drawing = parseSvg(wrap('<g transform="translate(10 20)"><rect width="30" height="40" transform="scale(2)"/></g><rect width="9" height="9"><animateMotion dur="1s" path="M0 0H9"/></rect>'))!;
    expect(shapeBounds(drawing, [2, 0, 0, 2, 100, 0])).toEqual({ x: 120, y: 40, w: 120, h: 160 });
    expect(shapeBounds(parseSvg(wrap("<text>hi</text>"))!, [1, 0, 0, 1, 0, 0])).toBeNull();
  });

  it("reads every drawing of the demo", () => {
    for (const [name, code] of Object.entries(drawings)) expect(parseSvg(code), name).not.toBeNull();
  });
});
