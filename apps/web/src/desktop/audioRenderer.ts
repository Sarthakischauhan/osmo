import { AUDIO_SAMPLE_RATE, EchoGuard, MicCapture, PcmPlayer, SileroVad } from "@osmo/composer";
import type { AudioBridge } from "./audioBridge";

export interface AudioRuntime {
  start(onFrame: (pcm16: ArrayBuffer) => void, onBargeIn: () => void): Promise<void>;
  stop(): void;
  enqueue(pcm16: ArrayBuffer): void;
  flush(): void;
  music(playing: boolean): void;
}

export function browserRuntime(): AudioRuntime {
  const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
  const mic = new MicCapture(context);
  const player = new PcmPlayer(context, () => undefined);
  const guard = new EchoGuard(AUDIO_SAMPLE_RATE);
  const silero = new SileroVad();
  let music = false;
  const debugAudio = new URLSearchParams(window.location.search).has("debugAudio");
  let captured = 0;
  let forwarded = 0;
  let guarded = 0;
  let bargeIns = 0;
  return {
    async start(onFrame, onBargeIn) {
      await context.resume();
      await mic.start((frame) => {
        const now = performance.now();
        const step = guard.push(frame, player.playing, player.rms(), now, music, silero.ready ? silero.speaking(now) : undefined);
        captured++;
        forwarded += step.send.length;
        if (step.send.length === 0) guarded++;
        if (step.bargeIn) bargeIns++;
        if (debugAudio && captured % 50 === 0) {
          console.info("[osmo audio] desktop capture/forwarded/held/bargeIns", { captured, forwarded, guarded, bargeIns, playing: player.playing, music });
        }
        if (step.bargeIn) {
          player.cut();
          onBargeIn();
        }
        for (const held of step.send) onFrame(held);
      });
      const stream = mic.mediaStream;
      if (stream) void silero.start(stream);
    },
    stop() {
      silero.stop();
      mic.stop();
      player.flush();
      void context.close();
    },
    enqueue: (pcm16) => player.enqueue(pcm16),
    flush: () => player.flush(),
    music: (playing) => {
      music = playing;
    },
  };
}

export function runAudioRenderer(bridge: AudioBridge, open: () => AudioRuntime): void {
  let runtime: AudioRuntime | undefined;
  let music = false;

  const release = () => {
    const current = runtime;
    runtime = undefined;
    current?.stop();
  };

  bridge.onStart(async () => {
    release();
    const current = open();
    runtime = current;
    if (music) current.music(true);
    try {
      await current.start(bridge.frame, bridge.bargeIn);
    } catch (cause) {
      if (runtime !== current) return;
      release();
      bridge.started({ error: cause instanceof Error ? cause.message : String(cause) });
      return;
    }
    if (runtime !== current) current.stop();
    else bridge.started({});
  });
  bridge.onStop(release);
  bridge.onPlay((pcm16) => runtime?.enqueue(pcm16));
  bridge.onFlush(() => runtime?.flush());
  bridge.onMusic((playing) => {
    music = playing;
    runtime?.music(playing);
  });
  bridge.ready();
}
