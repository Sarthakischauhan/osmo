import type { StreamItem } from "@osmo/composer";
import { describe, expect, it } from "vitest";
import { type Following, follow, following } from "../src/stream/follow";
import { type EventConnection, REOPEN_MS, StreamSource, parseItem } from "../src/stream/source";
import { item } from "./support/stream";

const said = (text: string, seq?: number): StreamItem => item({ type: "transcript.delta", role: "user", text }, seq === undefined ? {} : { seq });
const words = (state: readonly string[], next: StreamItem): string[] => [...state, next.event.type === "transcript.delta" ? next.event.text : next.event.type];
const step = follow<readonly string[]>(words);
const none: readonly string[] = [];

describe("a view that follows the stream", () => {
  const play = (actions: Parameters<typeof step>[1][], from: Following<readonly string[]> = following(none)) => actions.reduce(step, from);

  it("adds what comes after its snapshot, once, however the two race", () => {
    const view = play([
      { kind: "loading", state: none },
      { kind: "item", item: said("two", 2) },
      { kind: "item", item: said("three", 3) },
      { kind: "loaded", state: ["one", "two"], cursor: 2 },
      { kind: "item", item: said("three", 3) },
      { kind: "item", item: said("four", 4) },
    ]);
    expect(view.state).toEqual(["one", "two", "three", "four"]);
    expect(view.cursor).toBe(4);
  });

  it("applies events that are not saved as they come, without moving its place", () => {
    const view = play([{ kind: "loaded", state: ["one"], cursor: 1 }, { kind: "item", item: said("tw") }]);
    expect(view).toMatchObject({ state: ["one", "tw"], cursor: 1 });
  });

  it("keeps what it shows while it reads again after a lost connection, then takes the new snapshot whole", () => {
    const before = play([{ kind: "loaded", state: ["one"], cursor: 9 }]);
    const reading = step(before, { kind: "loading" });
    expect(reading.state).toEqual(["one"]);
    expect(play([{ kind: "loaded", state: ["fresh"], cursor: 1 }, { kind: "item", item: said("two", 2) }], reading).state).toEqual(["fresh", "two"]);
  });

  it("shows what arrived when the snapshot cannot be read", () => {
    expect(play([{ kind: "loading", state: none }, { kind: "item", item: said("one", 1) }, { kind: "failed" }]).state).toEqual(["one"]);
  });
});

class FakeConnection implements EventConnection {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(readonly url: string) {}
  open() {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }
  send(next: StreamItem) {
    this.onmessage?.({ data: JSON.stringify(next) } as MessageEvent<string>);
  }
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.({} as Event);
  }
  close() {
    this.readyState = 2;
  }
}

describe("the app's connection to the stream", () => {
  function source() {
    const made: FakeConnection[] = [];
    const due: { run: () => void; ms: number }[] = [];
    const stream = new StreamSource(
      (url) => {
        const connection = new FakeConnection(url);
        made.push(connection);
        return connection;
      },
      { after: (run, ms) => due.push({ run, ms }), cancel: () => undefined },
    );
    return { stream, made, due };
  }

  it("is one for every screen, and tells a screen that joins late that it is open", () => {
    const { stream, made } = source();
    const opened: string[] = [];
    const heard: string[] = [];
    stream.listen({ onItem: (next) => heard.push(`a${next.seq}`), onOpen: () => opened.push("a") });
    made[0]?.open();
    const leave = stream.listen({ onItem: (next) => heard.push(`b${next.seq}`), onOpen: () => opened.push("b") });
    made[0]?.send(said("one", 1));
    leave();
    made[0]?.send(said("two", 2));
    expect(made.map((connection) => connection.url)).toEqual(["/api/events"]);
    expect(opened).toEqual(["a", "b"]);
    expect(heard).toEqual(["a1", "b1", "a2"]);
  });

  it("lets the browser reconnect by itself, and opens a new one from the last saved event once it gives up", () => {
    const { stream, made, due } = source();
    const opened: number[] = [];
    let lost = 0;
    stream.listen({ onItem: () => undefined, onOpen: () => opened.push(made.length), onLost: () => lost++ });
    made[0]?.open();
    made[0]?.send(said("one", 7));
    made[0]?.send(said("partial"));
    made[0]?.fail(0);
    expect(due).toHaveLength(0);
    made[0]?.open();
    made[0]?.fail(2);
    expect(due.map((timer) => timer.ms)).toEqual([REOPEN_MS]);
    due[0]?.run();
    expect(made[1]?.url).toBe("/api/events?after=7");
    made[1]?.open();
    expect(opened).toEqual([1, 1, 2]);
    expect(lost).toBe(2);
  });

  it("skips what it cannot read", () => {
    for (const data of ["{", "null", '{"threadId":"t","at":1,"event":{"type":"from.the.future"}}']) expect(parseItem(data)).toBeUndefined();
    expect(parseItem(JSON.stringify(said("one", 1)))?.seq).toBe(1);
  });
});
