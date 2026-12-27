/**
 * The app's one connection to the event stream (`GET /api/events`).
 *
 * Every screen in the window shares it. The browser reconnects by itself and resumes from the last saved event it
 * saw; when the browser gives up (the server was down), this opens a new connection from the same place. Listeners hear
 * each event in order, and are told when the connection is (re)opened so they can read their snapshot again.
 */
import { type StreamItem, streamItemSchema } from "@osmo/composer";
import type { Scheduler } from "../lib/scheduler";

export const REOPEN_MS = 1000;
const CLOSED = 2;

export interface EventConnection {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export interface StreamListener {
  onItem: (item: StreamItem) => void;
  onOpen?: () => void;
  onLost?: () => void;
}

export class StreamSource {
  private readonly listeners = new Set<StreamListener>();
  private connection: EventConnection | undefined;
  private opened = false;
  private last: number | undefined;

  constructor(
    private readonly connect: (url: string) => EventConnection,
    private readonly scheduler: Scheduler<number>,
  ) {}

  listen(listener: StreamListener): () => void {
    this.listeners.add(listener);
    if (this.connection === undefined) this.open();
    else if (this.opened) listener.onOpen?.();
    return () => this.listeners.delete(listener);
  }

  private open(): void {
    const connection = this.connect(this.last === undefined ? "/api/events" : `/api/events?after=${this.last}`);
    this.connection = connection;
    connection.onopen = () => {
      this.opened = true;
      for (const listener of [...this.listeners]) listener.onOpen?.();
    };
    connection.onmessage = (message) => this.receive(message.data);
    connection.onerror = () => {
      if (this.opened) for (const listener of [...this.listeners]) listener.onLost?.();
      this.opened = false;
      if (connection.readyState !== CLOSED) return;
      connection.close();
      this.scheduler.after(() => this.open(), REOPEN_MS);
    };
  }

  private receive(data: string): void {
    const item = parseItem(data);
    if (item === undefined) return;
    if (typeof item.seq === "number") this.last = item.seq;
    for (const listener of [...this.listeners]) listener.onItem(item);
  }
}

export function parseItem(data: string): StreamItem | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return undefined;
  }
  const parsed = streamItemSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export const streamSource = new StreamSource((url) => new EventSource(url), {
  after: (callback, ms) => window.setTimeout(callback, ms),
  cancel: (handle) => window.clearTimeout(handle),
});
