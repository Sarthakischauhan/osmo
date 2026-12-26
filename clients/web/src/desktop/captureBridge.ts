/** The hidden capture window's side of the Electron app's IPC contract (clients/desktop/src/session-contract.js). */
export interface CaptureOptions {
  fps: number;
  keyframeMs: number;
  maxWidth: number;
  quality: number;
}

export interface CaptureFrame {
  image: string;
  width: number;
  height: number;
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
