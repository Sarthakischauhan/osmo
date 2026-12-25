import { useEffect, useRef } from "react";
import { createOrbGl } from "./orbGl";
import { type OrbMood, drawOrb, initialFrame, step, voiceEnvelope } from "./orbVisual";

/** Canvas size in CSS pixels; larger than the 64px button so the wobble has room. */
export const ORB_CANVAS = 140;

export interface GlassOrbProps {
  /** A session state, or one of the floating orb's moods (working, attention, happy, error, sleepy). */
  mode: OrbMood;
  /** Current playback level, 0..1; read every frame. */
  outputLevel: () => number;
  /** Mic level 0..1; read every frame. The louder of the two drives the blob. */
  inputLevel?: () => number;
  /** No audio reaches this orb (the desktop orb window): while speaking, it moves to a made-up voice instead. */
  simulateVoice?: boolean;
}

/**
 * The orb: a solid `--foreground` canvas blob redrawn every frame from `mode` and the
 * playback level. It draws only; the parent owns the button and what a tap does.
 */
export function GlassOrb({ mode, outputLevel, inputLevel, simulateVoice = false }: GlassOrbProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef<OrbMood>(mode);
  modeRef.current = mode;
  const simulate = useRef(simulateVoice);
  simulate.current = simulateVoice;

  // One rAF loop for the component's lifetime; it reads mode and level through refs, so audio never re-renders React.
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
