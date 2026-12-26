import { useEffect, useRef } from "react";
import { createOrbGl } from "./orbGl";
import { type OrbMood, drawOrb, initialFrame, step, voiceEnvelope } from "./orbVisual";

export const ORB_CANVAS = 140;

export interface GlassOrbProps {
  mode: OrbMood;
  outputLevel: () => number;
  inputLevel?: () => number;
  simulateVoice?: boolean;
}

export function GlassOrb({ mode, outputLevel, inputLevel, simulateVoice = false }: GlassOrbProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef<OrbMood>(mode);
  modeRef.current = mode;
  const simulate = useRef(simulateVoice);
  simulate.current = simulateVoice;

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const gl = createOrbGl(element);
    const ctx = gl ? null : element.getContext("2d");
    if (!gl && !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = Math.round(ORB_CANVAS * dpr);
    element.width = size;
    element.height = size;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const frame = initialFrame(modeRef.current);
    let last = performance.now();
    let handle = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const heard = Math.max(outputLevel(), inputLevel?.() ?? 0);
      const level = simulate.current && modeRef.current === "speaking" && heard < 0.01 ? voiceEnvelope(frame.clock) : heard;
      step(frame, modeRef.current, motion.matches ? 0 : level, motion.matches ? 1 : dt, motion.matches);
      if (gl && !gl.lost()) gl.draw(size, frame, modeRef.current);
      else if (ctx) drawOrb(ctx, size, frame, modeRef.current);
      element.dataset.level = frame.level.toFixed(2);
      element.dataset.renderer = gl && !gl.lost() ? "webgl" : "2d";
      element.dataset.mood = modeRef.current;
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(handle);
      gl?.dispose();
    };
  }, [outputLevel, inputLevel]);

  return <canvas ref={canvas} className="orb-canvas" aria-hidden style={{ width: ORB_CANVAS, height: ORB_CANVAS }} />;
}
