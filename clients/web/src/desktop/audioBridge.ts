/** The hidden audio renderer's side of the Electron app's IPC contract (clients/desktop/src/session-contract.js). */
export interface AudioBridge {
  ready(): void;
  started(result: { error?: string }): void;
  frame(pcm16: ArrayBuffer): void;
  bargeIn(): void;
  onStart(callback: () => void): () => void;
  onStop(callback: () => void): () => void;
  onPlay(callback: (pcm16: ArrayBuffer) => void): () => void;
  onFlush(callback: () => void): () => void;
  onMusic(callback: (playing: boolean) => void): () => void;
}

declare global { interface Window { osmoAudio?: AudioBridge } }
