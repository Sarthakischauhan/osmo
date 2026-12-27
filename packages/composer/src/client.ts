import { type ClientEvent, type SessionEvent, sessionEventSchema } from "./protocol";

export interface OsmoClientHandlers {
  onEvent: (event: SessionEvent) => void;
  onAudio: (frame: ArrayBuffer) => void;
  onClose: () => void;
}

export class OsmoClient {
  private socket: WebSocket | null = null;

  constructor(
    private readonly url: string,
    private readonly handlers: OsmoClientHandlers,
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error(`could not connect to ${this.url}`));
      socket.onclose = () => {
        this.socket = null;
        this.handlers.onClose();
      };
      socket.onmessage = (message: MessageEvent<ArrayBuffer | string>) => {
        if (typeof message.data !== "string") {
          this.handlers.onAudio(message.data);
          return;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(message.data);
        } catch {
          return;
        }
        const parsed = sessionEventSchema.safeParse(raw);
        if (parsed.success) this.handlers.onEvent(parsed.data);
      };
      this.socket = socket;
    });
  }

  send(event: ClientEvent): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(event));
  }

  sendAudio(frame: ArrayBuffer): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(frame);
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}

export function sameOriginSocketUrl(location: Location): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}
