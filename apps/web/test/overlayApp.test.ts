import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayBridge, OverlayPayload } from "../src/desktop/overlayBridge";

// The renderer itself is the package's (and needs WebGL): here it is a recorder, with the package's own action mapping.
const created: { options: unknown; calls: unknown[][] }[] = [];
let supported = true;
vi.mock("@osmo/action-overlay", async () => {
  const { fromDesktopAction } = await vi.importActual<typeof import("@osmo/action-overlay")>("@osmo/action-overlay");
  return {
    fromDesktopAction,
    createActionOverlay: (_canvas: unknown, options: unknown) => {
      const record = { options, calls: [] as unknown[][] };
      created.push(record);
      const log = (name: string) => (...args: unknown[]) => void record.calls.push([name, ...args]);
      return { supported, play: log("play"), clear: log("clear"), resize: log("resize"), renderAt: log("renderAt"), dispose: log("dispose") };
    },
  };
});

const { mountOverlay } = await import("../src/desktop/OverlayApp");

function fakeBridge() {
  const listeners = { action: new Set<(payload: OverlayPayload) => void>(), clear: new Set<() => void>() };
  const bridge: OverlayBridge = {
    onAction: (callback) => (listeners.action.add(callback), () => void listeners.action.delete(callback)),
    onClear: (callback) => (listeners.clear.add(callback), () => void listeners.clear.delete(callback)),
  };
  return { bridge, listeners, action: (payload: OverlayPayload) => listeners.action.forEach((cb) => cb(payload)), clear: () => listeners.clear.forEach((cb) => cb()) };
}

function fakeHost(queries: string[] = []) {
  const state = { size: { width: 1600, height: 900, pixelRatio: 2 }, resize: new Set<() => void>(), marks: [] as string[] };
  return {
    state,
    host: {
      matches: (query: string) => queries.includes(query),
      size: () => state.size,
      onResize: (callback: () => void) => (state.resize.add(callback), () => void state.resize.delete(callback)),
      mark: (value: "webgl" | "unsupported") => void state.marks.push(value),
    },
  };
}

const canvas = {} as HTMLCanvasElement;

describe("the overlay window", () => {
  beforeEach(() => {
    created.length = 0;
    supported = true;
  });

  it("follows the system appearance and motion settings, and says whether it can draw", () => {
    const { bridge } = fakeBridge();
    mountOverlay(canvas, bridge, fakeHost(["(prefers-color-scheme: dark)", "(prefers-reduced-motion: reduce)"]).host);
    expect(created[0]?.options).toEqual({ theme: "dark", reducedMotion: true });
    const light = fakeHost();
    supported = false;
    mountOverlay(canvas, bridge, light.host);
    expect(created[1]?.options).toEqual({ theme: "light", reducedMotion: false });
    expect(light.state.marks).toEqual(["unsupported"]);
  });

  it("draws at the window's size and pixel ratio, and again when it resizes", () => {
    const { bridge } = fakeBridge();
    const { host, state } = fakeHost();
    mountOverlay(canvas, bridge, host);
    expect(state.marks).toEqual(["webgl"]);
    state.size = { width: 1280, height: 800, pixelRatio: 1 };
    state.resize.forEach((cb) => cb());
    expect(created[0]?.calls).toEqual([["resize", 1600, 900, 2], ["resize", 1280, 800, 1]]);
  });

  it("plays each desktop action main reports, with its label and the pointer, and skips malformed ones", () => {
    const { bridge, action, clear } = fakeBridge();
    mountOverlay(canvas, bridge, fakeHost().host);
    action({ action: { action: "click", x: 0.5, y: 0.25, label: "the Send button" }, pointer: { x: 0.1, y: 0.2 } });
    action({ action: { action: "type", text: "hello" }, pointer: { x: 0.1, y: 0.2 } });
    action({ action: { action: "screenshot" } });
    action({ action: { action: "exec", command: "ls" } });
    action({ action: null });
    clear();
    expect(created[0]?.calls.slice(1)).toEqual([
      ["play", { kind: "click", x: 0.5, y: 0.25, button: "left", label: "the Send button" }],
      ["play", { kind: "type", text: "hello", pointer: { x: 0.1, y: 0.2 } }],
      ["play", { kind: "look" }],
      ["clear"],
    ]);
  });

  it("draws what the agent annotates, parsed by the package, and drops what it cannot draw", () => {
    const { bridge, action } = fakeBridge();
    mountOverlay(canvas, bridge, fakeHost().host);
    action({ action: { action: "annotate", annotation: { kind: "point", x: 0.62, y: 1.4, label: "  Wi-Fi  " } } });
    action({
      action: {
        action: "annotate",
        annotation: { kind: "diagram", nodes: [{ id: "a", label: "Sign in" }, { id: "b", label: "Pay", shape: "pill" }], edges: [{ from: "a", to: "b" }] },
      },
    });
    action({ action: { action: "annotate", annotation: { kind: "chart", chart: "radar", series: [] } } });
    action({ action: { action: "annotate", annotation: { kind: "exec", command: "ls" } } });
    action({ action: { action: "annotate" } });
    expect(created[0]?.calls.slice(1)).toEqual([
      ["play", { kind: "point", x: 0.62, y: 1, label: "Wi-Fi" }],
      ["play", { kind: "diagram", nodes: [{ id: "a", label: "Sign in" }, { id: "b", label: "Pay", shape: "pill" }], edges: [{ from: "a", to: "b" }] }],
    ]);
  });

  it("unmounting drops every subscription and disposes the renderer, so a remount starts clean", () => {
    const { bridge, listeners } = fakeBridge();
    const { host, state } = fakeHost();
    const unmount = mountOverlay(canvas, bridge, host);
    unmount();
    expect([listeners.action.size, listeners.clear.size, state.resize.size]).toEqual([0, 0, 0]);
    expect(created[0]?.calls.at(-1)).toEqual(["dispose"]);
    const again = mountOverlay(canvas, bridge, host);
    expect([listeners.action.size, listeners.clear.size, state.resize.size]).toEqual([1, 1, 1]);
    again();
    expect(created).toHaveLength(2);
  });
});
