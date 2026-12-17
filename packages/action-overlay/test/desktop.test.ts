import { describe, expect, it } from "vitest";
import { fromDesktopAction } from "../src/desktop";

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
