import type { ClientEvent, Effort, Thread, VoiceModel, VoiceSelection } from "@osmo/composer";

export interface SessionSnapshot {
  connection: "disconnected" | "connecting" | "connected";
  state: "idle" | "listening" | "thinking" | "speaking" | "working";
  detail: string | undefined;
  error: string | undefined;
  startedAt: number | undefined;
  thread: Thread | undefined;
  selection: VoiceSelection | undefined;
  models: VoiceModel[];
}

export interface StartOptions {
  voice?: string;
  model?: string;
  effort?: Effort;
  threadId?: string;
}

export interface SessionBridge {
  snapshot(): Promise<SessionSnapshot>;
  start(options: StartOptions): Promise<SessionSnapshot>;
  end(): Promise<SessionSnapshot>;
  interrupt(): Promise<void>;
  send(event: ClientEvent): Promise<void>;
  openThread(threadId: string | undefined): Promise<void>;
  onEvent(callback: (event: unknown) => void): () => void;
  onStatus(callback: (snapshot: SessionSnapshot) => void): () => void;
}

export interface BoxPlacement {
  side: "below" | "above";
  orbLeft: number;
}

export interface OrbBridge {
  showFull(): Promise<void>;
  setBox(height: number): Promise<BoxPlacement>;
  move(dx: number, dy: number): Promise<BoxPlacement>;
}

export interface DesktopStatus { enabled: boolean; platform: string; stopShortcut: string }

export interface DesktopBridge {
  status(): Promise<DesktopStatus>;
  setEnabled(enabled: boolean): Promise<DesktopStatus>;
  onStatus(callback: (status: DesktopStatus) => void): () => void;
  session: SessionBridge;
  orb: OrbBridge;
}

declare global { interface Window { osmoDesktop?: DesktopBridge } }
