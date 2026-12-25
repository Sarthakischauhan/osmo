import { describe, expect, it } from "vitest";
import { ANNOTATION_KINDS, ANNOTATION_LIMITS, fromDesktopAction, parseAnnotation } from "../src/desktop";

describe("fromDesktopAction", () => {
  it("maps a click, defaulting to the left button and clamping to the screen", () => {
    expect(fromDesktopAction({ action: "click", x: 0.25, y: 0.5 })).toEqual({ kind: "click", x: 0.25, y: 0.5, button: "left" });
    expect(fromDesktopAction({ action: "click", x: -1, y: 4, button: "right" })).toEqual({
      kind: "click",
      x: 0,
      y: 1,
      button: "right",
    });
  });

  it("passes a label through, trimmed and capped at 200 characters", () => {
    expect(fromDesktopAction({ action: "click", x: 0.1, y: 0.1, label: "  the Send button " })).toMatchObject({
      label: "the Send button",
    });
    const long = fromDesktopAction({ action: "type", text: "hi", label: "x".repeat(500) });
    expect(long && "label" in long ? long.label?.length : 0).toBe(200);
    expect(fromDesktopAction({ action: "click", x: 0.1, y: 0.1, label: "   " })).not.toHaveProperty("label");
    expect(fromDesktopAction({ action: "click", x: 0.1, y: 0.1, label: 42 })).not.toHaveProperty("label");
  });

  it("attaches the pointer to type, key and scroll, but not to clicks", () => {
    const pointer = { x: 0.4, y: 1.3 };
    expect(fromDesktopAction({ action: "type", text: "hello" }, pointer)).toEqual({
      kind: "type",
      text: "hello",
      pointer: { x: 0.4, y: 1 },
    });
    expect(fromDesktopAction({ action: "key", keys: ["command", "space"] }, pointer)).toEqual({
      kind: "key",
      keys: ["command", "space"],
      pointer: { x: 0.4, y: 1 },
    });
    expect(fromDesktopAction({ action: "scroll", amount: -4 }, pointer)).toEqual({
      kind: "scroll",
      amount: -4,
      pointer: { x: 0.4, y: 1 },
    });
    expect(fromDesktopAction({ action: "click", x: 0.5, y: 0.5 }, pointer)).not.toHaveProperty("pointer");
    expect(fromDesktopAction({ action: "type", text: "a" }, { x: NaN, y: 0 } as never)).not.toHaveProperty("pointer");
  });

  it("maps a screenshot to a look", () => {
    expect(fromDesktopAction({ action: "screenshot" })).toEqual({ kind: "look" });
  });

  it("returns null for anything malformed, and never throws", () => {
    const bad: unknown[] = [
      null,
      undefined,
      "click",
      42,
      [],
      {},
      { action: "drag" },
      { action: "click" },
      { action: "click", x: "0.5", y: 0.5 },
      { action: "click", x: NaN, y: 0.5 },
      { action: "click", x: 0.5, y: Infinity },
      { action: "click", x: 0.5, y: 0.5, button: "middle" },
      { action: "type" },
      { action: "type", text: "" },
      { action: "type", text: 5 },
      { action: "key", keys: [] },
      { action: "key", keys: "command" },
      { action: "key", keys: ["command", "hyper"] },
      { action: "key", keys: ["A"] },
      { action: "scroll" },
      { action: "scroll", amount: 0 },
      { action: "scroll", amount: "3" },
    ];
    for (const b of bad) expect(fromDesktopAction(b)).toBeNull();
    const hostile = {
      get action(): string {
        throw new Error("boom");
      },
    };
    expect(fromDesktopAction(hostile)).toBeNull();
  });

  it("clamps scroll amounts to -10..10", () => {
    expect(fromDesktopAction({ action: "scroll", amount: -50 })).toEqual({ kind: "scroll", amount: -10 });
  });
});

describe("annotate actions", () => {
  it("map {action: 'annotate', annotation} through parseAnnotation, and reject a bad one", () => {
    expect(fromDesktopAction({ action: "annotate", annotation: { kind: "point", x: 0.5, y: 0.25, label: "the Send button" } })).toEqual({
      kind: "point",
      x: 0.5,
      y: 0.25,
      label: "the Send button",
    });
    expect(fromDesktopAction({ action: "annotate" })).toBeNull();
    expect(fromDesktopAction({ action: "annotate", annotation: { kind: "laser" } })).toBeNull();
  });

  it("lists every kind it accepts", () => {
    expect([...ANNOTATION_KINDS]).toEqual(["point", "highlight", "arrow", "sketch", "svg", "diagram", "chart"]);
  });
});

describe("parseAnnotation", () => {
  it("never throws and rejects anything that is not an annotation", () => {
    for (const v of [null, undefined, 4, "point", [], {}, { kind: 1 }, { kind: "point" }]) expect(parseAnnotation(v)).toBeNull();
  });

  it("clamps points to the screen, trims and caps labels, and drops control characters", () => {
    const p = parseAnnotation({ kind: "point", x: -2, y: 3, label: `  hi\u0007 there ${"x".repeat(300)}` });
    expect(p).toMatchObject({ kind: "point", x: 0, y: 1 });
    const label = (p as { label: string }).label;
    expect(label).toMatch(/^hi\s+there x/);
    expect(label).not.toContain("\u0007");
    expect(Array.from(label)).toHaveLength(ANNOTATION_LIMITS.label);
    expect(parseAnnotation({ kind: "point", x: 0.5, y: Number.NaN })).toBeNull();
    // No undefined keys: optional fields are left out, not set to undefined.
    expect(Object.keys(parseAnnotation({ kind: "point", x: 0.5, y: 0.5 })!)).toEqual(["kind", "x", "y"]);
  });

  it("clamps holdMs to 1..30 s", () => {
    expect(parseAnnotation({ kind: "point", x: 0.5, y: 0.5, holdMs: 10 })).toMatchObject({ holdMs: 1000 });
    expect(parseAnnotation({ kind: "point", x: 0.5, y: 0.5, holdMs: 1e9 })).toMatchObject({ holdMs: 30_000 });
    expect(parseAnnotation({ kind: "point", x: 0.5, y: 0.5, holdMs: "long" })).not.toHaveProperty("holdMs");
  });

  it("accepts highlight shapes and accents, and keeps rects on screen", () => {
    expect(parseAnnotation({ kind: "highlight", rect: { x: 0.9, y: 0.1, w: 0.5, h: 0.2 }, shape: "window", label: "Safari", accent: "green" })).toEqual({
      kind: "highlight",
      rect: { x: 0.9, y: 0.1, w: expect.closeTo(0.1, 9), h: 0.2 },
      shape: "window",
      label: "Safari",
      accent: "green",
    });
    expect(parseAnnotation({ kind: "highlight", rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, shape: "star" })).toBeNull();
    expect(parseAnnotation({ kind: "highlight", rect: { x: 0.1, y: 0.1, w: 0, h: 0.2 } })).toBeNull();
    expect(parseAnnotation({ kind: "highlight", rect: { x: 0.1, y: 0.1, w: 0.2 } })).toBeNull();
    // An unknown accent is dropped, not fatal.
    expect(parseAnnotation({ kind: "highlight", rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, accent: "plaid" })).not.toHaveProperty("accent");
  });

  it("needs an arrow to go somewhere", () => {
    expect(parseAnnotation({ kind: "arrow", from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 } })).toEqual({
      kind: "arrow",
      from: { x: 0.1, y: 0.1 },
      to: { x: 0.5, y: 0.5 },
    });
    expect(parseAnnotation({ kind: "arrow", from: { x: 0.1, y: 0.1 }, to: { x: 0.1, y: 0.101 } })).toBeNull();
    expect(parseAnnotation({ kind: "arrow", from: { x: 0.1, y: 0.1 } })).toBeNull();
  });

  it("checks sketch strokes and their limits", () => {
    const stroke = [
      { x: 0.1, y: 0.1 },
      { x: 0.2, y: 2 },
    ];
    expect(parseAnnotation({ kind: "sketch", strokes: [stroke] })).toEqual({
      kind: "sketch",
      strokes: [
        [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 1 },
        ],
      ],
    });
    expect(parseAnnotation({ kind: "sketch", strokes: [] })).toBeNull();
    expect(parseAnnotation({ kind: "sketch", strokes: [[{ x: 0.1, y: 0.1 }]] })).toBeNull();
    expect(parseAnnotation({ kind: "sketch", strokes: [[{ x: 0.1, y: 0.1 }, { x: "a", y: 0 }]] })).toBeNull();
    const many = Array.from({ length: ANNOTATION_LIMITS.strokes + 1 }, () => stroke);
    expect(parseAnnotation({ kind: "sketch", strokes: many })).toBeNull();
    const long = Array.from({ length: ANNOTATION_LIMITS.pointsPerStroke + 1 }, (_, i) => ({ x: i / 1000, y: 0.5 }));
    expect(parseAnnotation({ kind: "sketch", strokes: [long] })).toBeNull();
  });

  it("accepts a drawing written as SVG code, with where it goes", () => {
    const code = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="gold"/></svg>';
    expect(parseAnnotation({ kind: "svg", code })).toEqual({ kind: "svg", code });
    expect(parseAnnotation({ kind: "svg", code, at: { x: 0.5, y: 2 }, anchor: [5, 9], height: 3, label: " a sun ", holdMs: 9000 })).toEqual({
      kind: "svg",
      code,
      at: { x: 0.5, y: 1 },
      anchor: [5, 9],
      height: 1,
      label: "a sun",
      holdMs: 9000,
    });
    expect(parseAnnotation({ kind: "svg", code, height: 0 })).toMatchObject({ height: ANNOTATION_LIMITS.drawingMinHeight });
    expect(parseAnnotation({ kind: "svg", code, rect: { x: 0, y: 0, w: 1, h: 1 } })).toMatchObject({ rect: { x: 0, y: 0, w: 1, h: 1 } });
  });

  it("rejects a drawing that is not SVG it can draw, or goes nowhere", () => {
    const code = '<svg viewBox="0 0 10 10"><circle r="4"/></svg>';
    for (const bad of [undefined, 7, "", "a cat", "<svg", '<svg viewBox="0 0 10 10"></svg>', "<html><body/></html>"]) expect(parseAnnotation({ kind: "svg", code: bad })).toBeNull();
    expect(parseAnnotation({ kind: "svg", code, at: { x: "left", y: 0 } })).toBeNull();
    expect(parseAnnotation({ kind: "svg", code, anchor: [1] })).toBeNull();
  });

  it("checks diagrams: unique node ids, known shapes, and edges only between real nodes", () => {
    const d = parseAnnotation({
      kind: "diagram",
      nodes: [
        { id: "a", label: "Voice" },
        { id: "b", label: "Agent", shape: "diamond" },
      ],
      edges: [
        { from: "a", to: "b", label: "asks" },
        { from: "a", to: "ghost" },
        { from: "b", to: "b" },
      ],
      direction: "down",
      title: "How it works",
    });
    expect(d).toEqual({
      kind: "diagram",
      nodes: [
        { id: "a", label: "Voice" },
        { id: "b", label: "Agent", shape: "diamond" },
      ],
      edges: [{ from: "a", to: "b", label: "asks" }],
      direction: "down",
      title: "How it works",
    });
    expect(parseAnnotation({ kind: "diagram", nodes: [{ id: "a", label: "x" }, { id: "a", label: "y" }], edges: [] })).toBeNull();
    expect(parseAnnotation({ kind: "diagram", nodes: [{ id: "a", label: "x", shape: "hexagon" }] })).toBeNull();
    expect(parseAnnotation({ kind: "diagram", nodes: [{ id: "a", label: "x" }], direction: "left" })).toBeNull();
    expect(parseAnnotation({ kind: "diagram", nodes: [] })).toBeNull();
  });

  it("checks charts, thinning long series", () => {
    const points = Array.from({ length: 200 }, (_, i) => ({ x: `d${i}`, y: i }));
    const c = parseAnnotation({ kind: "chart", chart: "line", series: [{ name: "Signups", points }], unit: "k" });
    expect(c).toMatchObject({ kind: "chart", chart: "line", unit: "k" });
    const thinned = (c as { series: { points: { x: string; y: number }[] }[] }).series[0]!.points;
    expect(thinned).toHaveLength(ANNOTATION_LIMITS.chartPoints);
    expect(thinned[0]).toEqual({ x: "d0", y: 0 });
    expect(thinned[thinned.length - 1]).toEqual({ x: "d199", y: 199 });
    expect(parseAnnotation({ kind: "chart", chart: "radar", series: [{ name: "a", points: [{ x: "a", y: 1 }] }] })).toBeNull();
    expect(parseAnnotation({ kind: "chart", chart: "bar", series: [{ name: "a", points: [{ x: "a", y: "1" }] }] })).toBeNull();
    expect(parseAnnotation({ kind: "chart", chart: "pie", series: [] })).toBeNull();
  });
});
