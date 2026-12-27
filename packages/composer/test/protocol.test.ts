import { describe, expect, it } from "vitest";
import { clientEventSchema, sessionEventSchema, streamEventSchema, streamItemSchema } from "../src/protocol";

describe("wire protocol", () => {
  it("parses every client event", () => {
    for (const ev of [
      { type: "session.start", voice: "eve" },
      { type: "session.end" },
      { type: "interrupt" },
      { type: "interrupt", by: "voice" },
      { type: "widget.action", id: "w1", action: "select", value: "b" },
      { type: "browser.click", id: "w1", x: 0.5, y: 0.25 },
      { type: "browser.scroll", id: "w1", x: 0, y: 1, deltaX: 0, deltaY: -120 },
      { type: "browser.key", id: "w1", key: "Enter", code: "Enter", keyCode: 13 },
      { type: "browser.close", id: "w1" },
      { type: "browser.takeover", id: "w1", user: true },
      { type: "desktop.frame", image: "abc", width: 1280, height: 800, motion: 0.25, keyframe: false },
      { type: "desktop.user", kind: "pointer" },
    ]) {
      expect(clientEventSchema.parse(ev)).toEqual(ev);
    }
  });

  it("rejects malformed events", () => {
    expect(clientEventSchema.safeParse({ type: "widget.action", id: "" }).success).toBe(false);
    expect(sessionEventSchema.safeParse({ type: "state", state: "dancing" }).success).toBe(false);
    expect(clientEventSchema.safeParse({ type: "browser.click", id: "w1", x: 1.5, y: 0.5 }).success).toBe(false);
    expect(clientEventSchema.safeParse({ type: "browser.click", id: "", x: 0.5, y: 0.5 }).success).toBe(false);
    expect(clientEventSchema.safeParse({ type: "browser.key", id: "w1", key: "", code: "", keyCode: 0 }).success).toBe(false);
    expect(clientEventSchema.safeParse({ type: "browser.key", id: "w1", key: "a", code: "KeyA", keyCode: -1 }).success).toBe(false);
  });

  it("keeps what happens in a conversation off the session's socket, and the session's own business off the stream", () => {
    const said = { type: "transcript.delta", role: "user", text: "hi", itemId: "u1", final: true, via: "voice" };
    expect(streamItemSchema.parse({ seq: 3, threadId: "t1", at: 1.5, event: said }).event).toEqual(said);
    expect(sessionEventSchema.safeParse(said).success).toBe(false);
    expect(streamEventSchema.safeParse({ type: "desktop.request", requestId: "d1", action: {} }).success).toBe(false);
    for (const schema of [sessionEventSchema, streamEventSchema]) expect(schema.safeParse({ type: "state", state: "thinking" }).success).toBe(true);
  });

  it("has one kind of wait for the user, whatever it is for", () => {
    const asked = { type: "input.requested", requestId: "in-1", runId: "r1", prompt: "a token." };
    for (const kind of ["approval", "question", "handoff", "secret"]) expect(streamEventSchema.parse({ ...asked, kind })).toMatchObject({ kind, choices: [] });
    expect(streamEventSchema.safeParse({ ...asked, kind: "password" }).success).toBe(false);
  });
});
