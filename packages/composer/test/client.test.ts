import { describe, expect, it } from "vitest";
import { OsmoClient } from "../src/client";
import type { SessionEvent } from "../src/protocol";

class FakeSocket {
  static OPEN = 1;
  readyState = FakeSocket.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent<ArrayBuffer | string>) => void) | null = null;
  sent: Array<string | ArrayBuffer> = [];

  constructor(public readonly url: string) {
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("OsmoClient", () => {
  it("ignores malformed JSON frames without disrupting subsequent events or audio", async () => {
    const sockets: FakeSocket[] = [];
    const OriginalWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    } as unknown as typeof WebSocket;

    try {
      const events: SessionEvent[] = [];
      const audio: ArrayBuffer[] = [];
      const client = new OsmoClient("ws://127.0.0.1:9999/ws", {
        onEvent: (event) => events.push(event),
        onAudio: (frame) => audio.push(frame),
        onClose: () => {},
      });
      await client.connect();
      const socket = sockets[0]!;

      socket.onmessage?.({ data: "{not valid json" } as MessageEvent<string>);
      socket.onmessage?.({ data: JSON.stringify({ type: "state", state: "listening" }) } as MessageEvent<string>);
      const pcm = new Uint8Array([1, 2, 3, 4]).buffer;
      socket.onmessage?.({ data: pcm } as MessageEvent<ArrayBuffer>);

      expect(events).toEqual([{ type: "state", state: "listening" }]);
      expect(audio).toHaveLength(1);
      client.close();
    } finally {
      globalThis.WebSocket = OriginalWebSocket;
    }
  });
});
