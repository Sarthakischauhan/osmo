import { createActionOverlay, fromDesktopAction, type Point } from "@osmo/action-overlay";
import { useEffect, useRef } from "react";
import type { OverlayBridge } from "./overlayBridge";

/** What the overlay needs of the page around it, so `mountOverlay` runs without a browser in tests. */
export interface OverlayHost {
  matches(query: string): boolean;
  /** The window's size in CSS px, and its device pixel ratio. */
  size(): { width: number; height: number; pixelRatio: number };
  onResize(callback: () => void): () => void;
  /** Whether the overlay could draw: `document.documentElement.dataset.overlay`, which the packaged-app smoke test reads. */
  mark(state: "webgl" | "unsupported"): void;
}

/**
 * Draws on `canvas` each action main reports over `bridge`, at the window's size, until the returned function is called.
 * Without WebGL the overlay draws nothing and every call is a no-op; the page only says so.
 */
export function mountOverlay(canvas: HTMLCanvasElement, bridge: OverlayBridge, host: OverlayHost): () => void {
  const overlay = createActionOverlay(canvas, {
    theme: host.matches("(prefers-color-scheme: dark)") ? "dark" : "light",
    reducedMotion: host.matches("(prefers-reduced-motion: reduce)"),
  });
  host.mark(overlay.supported ? "webgl" : "unsupported");
  const fit = () => {
    const { width, height, pixelRatio } = host.size();
    overlay.resize(width, height, pixelRatio);
  };
  fit();
  const drops = [
    host.onResize(fit),
    bridge.onAction((payload) => {
      const action = fromDesktopAction(payload?.action, payload?.pointer as Point | undefined);
      if (action) overlay.play(action);
    }),
    bridge.onClear(() => overlay.clear()),
  ];
  return () => {
    for (const drop of drops) drop();
    overlay.dispose();
  };
}

const browserHost: OverlayHost = {
  matches: (query) => window.matchMedia?.(query).matches ?? false,
  size: () => ({ width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio || 1 }),
  onResize: (callback) => {
    window.addEventListener("resize", callback);
    return () => window.removeEventListener("resize", callback);
  },
  mark: (state) => {
    document.documentElement.dataset.overlay = state;
  },
};

/**
 * The Electron app's overlay window (`#overlay`): transparent and click-through over the primary display while computer
 * support is on, it draws the agent's cursor, clicks, typing, key presses and scrolls as main reports them, and what the
 * agent draws to explain something (pointing, rings, arrows, diagrams, charts). Each mount
 * gets a canvas of its own, so a remount (StrictMode, a reload) never reuses a disposed WebGL context.
 */
export function OverlayApp({ bridge }: { bridge: OverlayBridge }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const canvas = document.createElement("canvas");
    canvas.className = "osmo-overlay-canvas";
    parent.append(canvas);
    const unmount = mountOverlay(canvas, bridge, browserHost);
    return () => {
      unmount();
      canvas.remove();
    };
  }, [bridge]);
  return <div ref={host} className="osmo-overlay" aria-hidden="true" />;
}
