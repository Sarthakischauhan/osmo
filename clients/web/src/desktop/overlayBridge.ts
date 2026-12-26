/** The overlay window's side of the Electron app's IPC contract (clients/desktop/src/session-contract.js): it only listens. */
export interface OverlayPayload {
  action: unknown;
  pointer?: { x: number; y: number };
}

export interface OverlayBridge {
  onAction(callback: (payload: OverlayPayload) => void): () => void;
  onClear(callback: () => void): () => void;
}

declare global { interface Window { osmoOverlay?: OverlayBridge } }
