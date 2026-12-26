import { createActionOverlay, fromDesktopAction, type Point } from "@osmo/action-overlay";
import { useEffect, useRef } from "react";
import type { OverlayBridge } from "./overlayBridge";

export interface OverlayHost {
  matches(query: string): boolean;
  size(): { width: number; height: number; pixelRatio: number };
  onResize(callback: () => void): () => void;
  mark(state: "webgl" | "unsupported"): void;
}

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
