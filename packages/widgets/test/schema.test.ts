import { describe, expect, it } from "vitest";
import { describeWidget, isActionableWidget, widgetSchema } from "../src/schema";

describe("widgetSchema", () => {
  it("accepts a valid options widget and describes it", () => {
    const parsed = widgetSchema.parse({
      type: "options",
      props: {
        prompt: "Pick a dinner spot",
        choices: [
          { id: "a", label: "Italian, wood-fired", detail: "0.4 mi" },
          { id: "b", label: "Ramen counter" },
        ],
      },
    });
    expect(describeWidget(parsed)).toBe(
      'options "Pick a dinner spot", 2 choices: 1. Italian, wood-fired; 2. Ramen counter',
    );
  });

  it("rejects unknown props and unknown types", () => {
    expect(widgetSchema.safeParse({ type: "card", props: { title: "x", body: "y", extra: 1 } }).success).toBe(false);
    expect(widgetSchema.safeParse({ type: "video", props: {} }).success).toBe(false);
  });

  it("accepts http(s) and inline picture card images, nothing else", () => {
    const card = (image: string) => widgetSchema.safeParse({ type: "card", props: { title: "x", body: "y", image } }).success;
    expect(card("https://example.com/a.png")).toBe(true);
    expect(card("data:image/jpeg;base64,/9j/4AAQ")).toBe(true);
    expect(card("javascript:alert(1)")).toBe(false);
    expect(card("data:text/html;base64,PGI+")).toBe(false);
  });

  it("rejects non-finite chart values", () => {
    const bad = { type: "chart", props: { kind: "line", series: [{ name: "TSLA", points: [{ x: "d1", y: Number.NaN }] }] } };
    expect(widgetSchema.safeParse(bad).success).toBe(false);
  });

  it("validates the optional html title and describes it", () => {
    const parsed = widgetSchema.parse({ type: "html", props: { html: "<p>x</p>", title: "Tip calculator" } });
    expect(describeWidget(parsed)).toBe('interactive html widget "Tip calculator"');
    expect(widgetSchema.safeParse({ type: "html", props: { html: "<p>x</p>", title: "" } }).success).toBe(false);
    expect(widgetSchema.safeParse({ type: "html", props: { html: "<p>x</p>", title: "t".repeat(81) } }).success).toBe(false);
  });

  it("accepts declared html actions, describes them, and counts them as waiting on the user", () => {
    const props = { html: "<p>x</p>", title: "Review", actions: [{ id: "ok", label: "Looks good" }] };
    expect(describeWidget(widgetSchema.parse({ type: "html", props }))).toBe('interactive html widget "Review" with 1 actions');
    expect(isActionableWidget("html", props)).toBe(true);
    expect(isActionableWidget("html", { html: "<p>x</p>" })).toBe(false);
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, label: "x" }));
    expect(widgetSchema.safeParse({ type: "html", props: { html: "<p>x</p>", actions: nine } }).success).toBe(false);
  });

  it("accepts an agent browser with or without a frame, and nothing but a picture as the frame", () => {
    const browser = (props: object) => widgetSchema.safeParse({ type: "browser", props }).success;
    expect(browser({ status: "live" })).toBe(true);
    expect(browser({ status: "ended", url: "https://example.com/", frame: "data:image/jpeg;base64,/9j/4AAQ" })).toBe(true);
    expect(browser({ status: "paused" })).toBe(false);
    expect(browser({ status: "live", frame: "https://example.com/a.png" })).toBe(false);
    expect(browser({ status: "live", frame: "data:text/html;base64,PGI+" })).toBe(false);
    expect(browser({ status: "live", extra: 1 })).toBe(false);
    expect(describeWidget(widgetSchema.parse({ type: "browser", props: { status: "live" } }))).toBe("agent browser");
  });
});

describe("chart widget", () => {
  const series = [{ name: "Spend", points: [{ x: "Rent", y: 1500 }, { x: "Food", y: 500 }] }];
  const chart = (props: object) => widgetSchema.safeParse({ type: "chart", props });

  it("takes area and pie charts with a title and a unit, and describes them", () => {
    expect(describeWidget(widgetSchema.parse({ type: "chart", props: { kind: "pie", title: "May", unit: "$", series } }))).toBe('pie chart "May", Spend, 2 slices');
    expect(describeWidget(widgetSchema.parse({ type: "chart", props: { kind: "area", series } }))).toBe("area chart, Spend, 2 points");
    expect(describeWidget(widgetSchema.parse({ type: "chart", props: { kind: "line", title: "TSLA", series } }))).toBe('line chart "TSLA", Spend, 2 points');
    expect(isActionableWidget("chart", { kind: "pie", series })).toBe(false);
  });

  it("rejects an unknown kind, an empty or long title or unit, and unknown props", () => {
    expect(chart({ kind: "donut", series }).success).toBe(false);
    expect(chart({ kind: "pie", title: "", series }).success).toBe(false);
    expect(chart({ kind: "pie", title: "t".repeat(81), series }).success).toBe(false);
    expect(chart({ kind: "bar", unit: "", series }).success).toBe(false);
    expect(chart({ kind: "bar", unit: "u".repeat(13), series }).success).toBe(false);
    expect(chart({ kind: "bar", subtitle: "x", series }).success).toBe(false);
    expect(chart({ kind: "bar", unit: "u".repeat(12), title: "t".repeat(80), series }).success).toBe(true);
  });
});

describe("the agent's action on the browser widget", () => {
  const browser = (agent: object) => widgetSchema.safeParse({ type: "browser", props: { status: "live", agent } }).success;

  it("takes each kind of action, with a place, a box, a label and typed text", () => {
    expect(browser({ kind: "click", seq: 0, x: 0.5, y: 0.25, label: "Buy now" })).toBe(true);
    expect(browser({ kind: "type", seq: 7, x: 0.3, y: 0.2, box: { x: 0.1, y: 0.15, w: 0.4, h: 0.1 }, label: "Search", text: "boots" })).toBe(true);
    expect(browser({ kind: "scroll", seq: 1, label: "down" })).toBe(true);
    expect(browser({ kind: "key", seq: 2, label: "Enter" })).toBe(true);
    expect(browser({ kind: "open", seq: 3, label: "shop.test" })).toBe(true);
  });

  it("rejects places off the page, a bad seq, long words and unknown fields", () => {
    expect(browser({ kind: "drag", seq: 0 })).toBe(false);
    expect(browser({ kind: "click", seq: -1 })).toBe(false);
    expect(browser({ kind: "click", seq: 1.5 })).toBe(false);
    expect(browser({ kind: "click", seq: 0, x: 1.01 })).toBe(false);
    expect(browser({ kind: "click", seq: 0, y: -0.1 })).toBe(false);
    expect(browser({ kind: "type", seq: 0, box: { x: 0, y: 0, w: 1.5, h: 0.1 } })).toBe(false);
    expect(browser({ kind: "type", seq: 0, box: { x: 0, y: 0, w: 0.5, h: 0.1, z: 0 } })).toBe(false);
    expect(browser({ kind: "click", seq: 0, label: "l".repeat(121) })).toBe(false);
    expect(browser({ kind: "type", seq: 0, text: "t".repeat(201) })).toBe(false);
    expect(browser({ kind: "click", seq: 0, extra: 1 })).toBe(false);
  });
});

describe("agenda widget", () => {
  it("accepts the calendar tool's agenda and describes it", () => {
    const parsed = widgetSchema.parse({
      type: "agenda",
      props: { title: "Today", subtitle: "Sat Nov 21", items: [{ time: "9:00", title: "Farmers market", state: "past", tag: "done" }], footer: { label: "Next automation", value: "Weekly notes", detail: "3:00 PM · in 3 min" } },
    });
    expect(describeWidget(parsed)).toBe('agenda "Today" with 1 items');
    expect(isActionableWidget("agenda", parsed.props)).toBe(false);
    expect(widgetSchema.safeParse({ type: "agenda", props: { title: "Today", items: [{ time: "9:00", title: "x", state: "soon" }] } }).success).toBe(false);
  });
});
