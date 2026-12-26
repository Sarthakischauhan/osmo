import { MicVAD } from "@ricky0123/vad-web";

export class SileroVad {
  private detector: MicVAD | undefined;
  private recentUntil = 0;
  private disposed = false;
  private initialized = false;

  get ready(): boolean {
    return this.initialized && !this.disposed;
  }

  speaking(now: number): boolean {
    return this.ready && now < this.recentUntil;
  }

  async start(stream: MediaStream): Promise<void> {
    try {
      const detector = await MicVAD.new({
        model: "v5",
        baseAssetPath: "/vad/",
        onnxWASMBasePath: "/vad/",
        getStream: async () => stream,
        pauseStream: async () => {},
        resumeStream: async () => stream,
        positiveSpeechThreshold: 0.45,
        negativeSpeechThreshold: 0.30,
        minSpeechMs: 160,
        redemptionMs: 350,
        onFrameProcessed: ({ isSpeech }) => {
          if (isSpeech >= 0.45 && !this.disposed) {
            this.recentUntil = performance.now() + 250;
          }
        },
      });
      if (this.disposed) {
        detector.pause();
        return;
      }
      this.detector = detector;
      detector.start();
      this.initialized = true;
    } catch (error) {
      console.warn("[osmo vad] Silero unavailable; using RMS fallback", error);
    }
  }

  stop(): void {
    this.disposed = true;
    this.recentUntil = 0;
    this.initialized = false;
    this.detector?.pause();
    this.detector = undefined;
  }
}
