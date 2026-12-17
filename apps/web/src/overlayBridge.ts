/** The overlay window's side of the Electron app's IPC contract (apps/desktop/src/session-contract.js): it only listens. */
export interface OverlayPayload {
  /** The desktop action the agent is about to take, as main validated it (`{ action: 'click', x, y, label? }`, ...). */
  action: unknown;
  /** Where the real mouse pointer is, 0..1 of the primary display. */
  pointer?: { x: number; y: number };
}

export interface OverlayBridge {
  /** An action the agent is about to take on the screen, or a screenshot it just took. */
  onAction(callback: (payload: OverlayPayload) => void): () => void;
  /** The agent stopped: fade out whatever is drawn. */
  onClear(callback: () => void): () => void;
}

declare global { interface Window { osmoOverlay?: OverlayBridge } }
