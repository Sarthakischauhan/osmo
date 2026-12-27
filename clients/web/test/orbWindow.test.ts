import { describe, expect, it } from "vitest";
import { NO_SESSION, parseSessionEvent } from "../src/desktop/desktopSession";
import { type PickSource, savedStart, watchSavedPick } from "../src/orb/orbWindow";

describe("the session the orb starts", () => {
  it("uses the workspace picker's saved pick", () => {
    expect(savedStart(JSON.stringify({ model: "grok-voice", voice: "eve", effort: "low" }))).toEqual({ model: "grok-voice", voice: "eve", effort: "low" });
    expect(savedStart(JSON.stringify({ model: "m", voice: "v" }))).toEqual({ model: "m", voice: "v" });
  });

  it("starts with the server's defaults when nothing usable is saved", () => {
    for (const saved of [null, "", "{", "null", "[]", JSON.stringify({ model: "m" }), JSON.stringify({ model: "m", voice: "v", effort: "max" })]) expect(savedStart(saved)).toEqual({});
  });
});

describe("server events from the main process", () => {
  it("are accepted when they match the protocol", () => {
    expect(parseSessionEvent({ type: "state", state: "listening" })).toEqual({ type: "state", state: "listening" });
  });

  it("are dropped when they do not", () => {
    for (const raw of [null, "x", {}, { type: "state", state: "dancing" }, { type: "unknown" }, { type: "transcript.delta", role: "user", text: "only on the stream" }]) expect(parseSessionEvent(raw)).toBeUndefined();
  });

  it("start from a window with no session", () => {
    expect(NO_SESSION).toMatchObject({ connection: "disconnected", state: "idle", models: [] });
  });
});

describe("the orb window's saved pick", () => {
  class Source implements PickSource {
    readonly listeners = new Map<string, Set<(event: Event) => void>>();
    addEventListener(type: string, listener: (event: Event) => void) {
      this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
    }
    removeEventListener(type: string, listener: (event: Event) => void) {
      this.listeners.get(type)?.delete(listener);
    }
    fire(type: string, event: Partial<StorageEvent> = {}) {
      for (const listener of this.listeners.get(type) ?? []) listener(event as Event);
    }
  }

  it("is read again when the workspace saves a pick, the storage is cleared, or the orb gains focus", () => {
    const source = new Source();
    let reads = 0;
    const stop = watchSavedPick(source, () => reads++, "osmo.voice-pick.v2");
    source.fire("storage", { key: "osmo.voice-pick.v2" });
    source.fire("storage", { key: "osmo.voice-memory.v1" });
    source.fire("storage", { key: null });
    source.fire("focus");
    expect(reads).toBe(3);
    stop();
    source.fire("storage", { key: "osmo.voice-pick.v2" });
    expect(reads).toBe(3);
  });
});
