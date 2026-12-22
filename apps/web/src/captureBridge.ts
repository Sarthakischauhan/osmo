/** The hidden capture window's side of the Electron app's IPC contract (apps/desktop/src/session-contract.js). */
export interface CaptureOptions {
  /** How often the screen is sampled, how often a still screen is sent anyway, the widest frame and JPEG quality. */
  fps: number;
  keyframeMs: number;
  maxWidth: number;
  quality: number;
}

export interface CaptureFrame {
  /** The primary display as base64 JPEG (no data: prefix). */
  image: string;
  width: number;
  height: number;
  /** How much of the screen changed since the last sample, 0..1. */
  motion: number;
  keyframe: boolean;
}

export interface CaptureBridge {
  frame(frame: CaptureFrame): Promise<unknown>;
  failed(reason: string): Promise<unknown>;
  onStart(callback: (options: CaptureOptions) => void): () => void;
  onStop(callback: () => void): () => void;
}

declare global { interface Window { osmoCapture?: CaptureBridge } }
