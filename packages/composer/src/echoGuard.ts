import { pcm16ToFloat } from "./pcm";

export interface EchoGuardOptions {
  floor: number;
  ratio: number;
  blocks: number;
  blockMs: number;
  tailMs: number;
  preroll: number;
  musicFloor: number;
  musicHangMs: number;
}

export const ECHO_GUARD: EchoGuardOptions = { floor: 0.012, ratio: 0.35, blocks: 3, blockMs: 50, tailMs: 0, preroll: 5, musicFloor: 0.045, musicHangMs: 1000 };

export function rms(samples: Float32Array, start = 0, end = samples.length): number {
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) {
    const sample = samples[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / (end - start));
}

export function isUserSpeech(mic: number, output: number, options: EchoGuardOptions = ECHO_GUARD): boolean {
  return mic >= options.floor && mic >= output * options.ratio;
}

export interface GuardStep {
  send: ArrayBuffer[];
  bargeIn: boolean;
}

export class EchoGuard {
  private held: ArrayBuffer[] = [];
  private run = 0;
  private open = false;
  private heardOverMusic = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly sampleRate: number,
    private readonly options: EchoGuardOptions = ECHO_GUARD,
  ) {}

  push(frame: ArrayBuffer, playing: boolean, output: number, now: number, music = false, sileroSpeech?: boolean): GuardStep {
    if (!playing && sileroSpeech !== undefined) {
      if (!music) return this.pass(frame);
      return this.overMusicSilero(frame, now, sileroSpeech);
    }
    const guarded = playing;
    if (!guarded && music) return this.overMusic(frame, now);
    if (!guarded || this.open) {
      if (!playing) this.open = false;
      return this.pass(frame);
    }
    const options = sileroSpeech === undefined
      ? this.options
      : sileroSpeech
        ? { ...this.options, floor: 0.006, ratio: 0.20, blocks: 1 }
        : { ...this.options, floor: Number.POSITIVE_INFINITY };
    const tripped = this.judge(frame, playing ? output : 0, options);
    if (!tripped) return { send: [], bargeIn: false };
    const send = this.held;
    this.held = [];
    this.run = 0;
    this.open = playing;
    return { send, bargeIn: playing };
  }

  private overMusicSilero(frame: ArrayBuffer, now: number, speaking: boolean): GuardStep {
    this.open = false;
    if (speaking) {
      this.heardOverMusic = now;
      const send = [...this.held, frame];
      this.held = [];
      return { send, bargeIn: false };
    }
    if (now - this.heardOverMusic < this.options.musicHangMs) {
      return { send: [frame], bargeIn: false };
    }
    this.held.push(frame);
    if (this.held.length > this.options.preroll) this.held.shift();
    return { send: [new ArrayBuffer(frame.byteLength)], bargeIn: false };
  }

  private overMusic(frame: ArrayBuffer, now: number): GuardStep {
    this.open = false;
    if (this.judge(frame, 0, { ...this.options, floor: this.options.musicFloor })) {
      this.heardOverMusic = now;
      const send = this.held;
      this.held = [];
      this.run = 0;
      return { send, bargeIn: false };
    }
    if (now - this.heardOverMusic < this.options.musicHangMs) {
      this.held = [];
      return { send: [frame], bargeIn: false };
    }
    return { send: [new ArrayBuffer(frame.byteLength)], bargeIn: false };
  }

  private judge(frame: ArrayBuffer, output: number, options: EchoGuardOptions): boolean {
    const samples = pcm16ToFloat(frame);
    const size = Math.max(1, Math.round((this.sampleRate * options.blockMs) / 1000));
    let tripped = false;
    for (let start = 0; start < samples.length; start += size) {
      const speech = isUserSpeech(rms(samples, start, Math.min(samples.length, start + size)), output, options);
      this.run = speech ? this.run + 1 : 0;
      if (this.run >= options.blocks) tripped = true;
    }
    this.held.push(frame);
    if (this.held.length > options.preroll) this.held.shift();
    return tripped;
  }

  private pass(frame: ArrayBuffer): GuardStep {
    this.held = [];
    this.run = 0;
    return { send: [frame], bargeIn: false };
  }
}
