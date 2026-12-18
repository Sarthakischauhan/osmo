import { describe, expect, it } from "vitest";
import { keyLegend, keyRow } from "../src/keys";
import { displayText, labelText, truncate, typedWindow, windowText } from "../src/text";

describe("keyLegend", () => {
  it("uses the Mac glyphs for modifiers and named keys", () => {
    expect(keyLegend("command").legend).toBe("⌘");
    expect(keyLegend("shift").legend).toBe("⇧");
    expect(keyLegend("alt").legend).toBe("⌥");
    expect(keyLegend("ctrl").legend).toBe("⌃");
    expect(keyLegend("enter").legend).toBe("↵");
    expect(keyLegend("tab").legend).toBe("⇥");
    expect(keyLegend("escape").legend).toBe("esc");
    expect(keyLegend("backspace").legend).toBe("⌫");
    expect(keyLegend("delete").legend).toBe("⌦");
    expect(keyLegend("pageup").legend).toBe("pgup");
    expect(keyLegend("pagedown").legend).toBe("pgdn");
    expect(["up", "down", "left", "right"].map((k) => keyLegend(k).legend)).toEqual(["↑", "↓", "←", "→"]);
  });

  it("uppercases letters, keeps digits, and makes space wide", () => {
    expect(keyLegend("a").legend).toBe("A");
    expect(keyLegend("7").legend).toBe("7");
    expect(keyLegend("space")).toMatchObject({ legend: "space", word: true });
    expect(keyLegend("space").width).toBeGreaterThan(2);
    expect(keyLegend("a").width).toBe(1);
  });

  it("caps a row at six keys", () => {
    expect(keyRow(["a", "b", "c", "d", "e", "f", "g", "h"]).length).toBe(6);
  });
});

describe("typed text", () => {
  it("shows newline and tab as glyphs and drops other control characters", () => {
    expect(displayText("a\nb\tc\r\u0007d")).toBe("a↵b⇥cd");
  });

  it("keeps the last 48 characters behind a leading ellipsis", () => {
    const text = "x".repeat(10) + "y".repeat(48);
    expect(windowText(text)).toBe("…" + "y".repeat(48));
    expect(windowText("short")).toBe("short");
    expect(Array.from(windowText("z".repeat(48)))).toHaveLength(48);
  });

  it("windows by code point so emoji stay whole", () => {
    const text = "🙂".repeat(60);
    const w = windowText(text);
    expect(w.startsWith("…")).toBe(true);
    expect(Array.from(w).slice(1).every((c) => c === "🙂")).toBe(true);
  });

  it("windows the part typed so far", () => {
    expect(typedWindow("hello\nworld", 7)).toBe("hello↵w");
    expect(typedWindow("hello", 0)).toBe("");
  });
});

describe("labels", () => {
  it("names the action and its target", () => {
    expect(labelText({ kind: "click", x: 0, y: 0, label: "the Send button" })).toBe("Click · the Send button");
    expect(labelText({ kind: "click", x: 0, y: 0, button: "right", label: "the file" })).toBe("Right-click · the file");
    expect(labelText({ kind: "type", text: "hi", label: "the search field" })).toBe("Type · the search field");
    expect(labelText({ kind: "key", keys: ["command", "space"], label: "Spotlight" })).toBe("Press · Spotlight");
    expect(labelText({ kind: "scroll", amount: -3, label: "the feed" })).toBe("Scroll down · the feed");
    expect(labelText({ kind: "scroll", amount: 3, label: "the feed" })).toBe("Scroll up · the feed");
  });

  it("shows an annotation's label in the agent's own words, with no verb in front", () => {
    expect(labelText({ kind: "highlight", rect: { x: 0, y: 0, w: 0.1, h: 0.1 }, label: "They want a patio" })).toBe("They want a patio");
    expect(labelText({ kind: "arrow", from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, label: "Reply here" })).toBe("Reply here");
  });

  it("shows nothing without a label, and shortens long ones", () => {
    expect(labelText({ kind: "click", x: 0, y: 0 })).toBeNull();
    expect(labelText({ kind: "click", x: 0, y: 0, label: "   " })).toBeNull();
    expect(labelText({ kind: "look" })).toBeNull();
    const long = labelText({ kind: "click", x: 0, y: 0, label: "a ".repeat(100) })!;
    expect(long.endsWith("…")).toBe(true);
    expect(Array.from(long).length).toBeLessThanOrEqual("Click · ".length + 56);
    expect(truncate("abcdef", 4)).toBe("abc…");
  });
});
