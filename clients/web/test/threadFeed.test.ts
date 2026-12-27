import type { StreamEvent } from "@osmo/composer";
import { describe, expect, it } from "vitest";
import { emptyFeed } from "../src/feed/feed";
import { applyToThread, threadSnapshot } from "../src/feed/threadFeed";
import { threadApi } from "../src/lib/threads";
import { ask, item, turnsOf } from "./support/stream";

const saved: StreamEvent[] = [
  { type: "transcript.delta", role: "user", text: "Book dinner", itemId: "u1", final: true, via: "voice" },
  { type: "agent.update", runId: "r1", task: "book dinner", status: "running" },
  { type: "transcript.delta", role: "assistant", text: "Let me look for a ta", itemId: "a1", final: true },
  { type: "barge_in", by: "voice", itemId: "a1" },
  { type: "agent.steer", steerId: "s1", runId: "r1", text: "near the river", via: "typed", delivery: "steer", state: "queued" },
  { type: "agent.steer", steerId: "s1", runId: "r1", text: "near the river", via: "typed", delivery: "steer", state: "delivered" },
  ask("question", { requestId: "q1", prompt: "Which night?", choices: ["Friday", "Saturday"] }),
  { type: "input.resolved", requestId: "q1", runId: "r1", kind: "question", outcome: "answered", answer: "Friday" },
  { type: "agent.update", runId: "r1", task: "book dinner", status: "completed", result: "Booked Friday at 7." },
];

const respond = (events: unknown[], live: unknown[] = []) => async () =>
  Response.json({
    thread: { id: "t1", title: "Dinner", createdAt: 1, updatedAt: 2 },
    cursor: events.length,
    events,
    live,
    messages: [{ id: 1, threadId: "t1", role: "user", text: "Book dinner", createdAt: 1 }],
    runs: [],
  });

describe("a conversation read back from its log", () => {
  it("is the feed that watching it live would have made", async () => {
    const events = saved.map((event, i) => item(event, { seq: i + 1 }));
    const { state, cursor } = threadSnapshot(await threadApi(respond(events)).get("t1"));
    expect(cursor).toBe(saved.length);
    expect(state.feed.turns).toEqual(turnsOf(saved));
    expect(state.feed.turns.map((turn) => turn.role)).toEqual(["user", "assistant", "steer", "input", "assistant"]);
    expect(state.feed.turns[1]).toMatchObject({ text: "Let me look for a ta", cutOff: true, runs: [] });
    expect(state.feed.turns[2]).toMatchObject({ steer: { state: "delivered" } });
    expect(state.feed.turns[3]).toMatchObject({ resolved: { outcome: "answered", answer: "Friday" } });
    expect(state.feed.turns[4]).toMatchObject({ runs: [{ status: "completed", result: "Booked Friday at 7." }] });
  });

  it("puts an open browser back, and skips events this version does not know", async () => {
    const browser = { type: "widget.render", widget: { id: "w1", type: "browser", props: { status: "live" } } };
    const { state } = threadSnapshot(await threadApi(respond([{ seq: 1, threadId: "t1", at: 1, event: { type: "from.the.future" } }], [browser])).get("t1"));
    expect(state.feed.turns).toMatchObject([{ role: "assistant", widgets: [{ id: "w1", type: "browser" }] }]);
  });

  it("takes only its own conversation's events", () => {
    const view = { threadId: "t1", feed: emptyFeed };
    const hello: StreamEvent = { type: "transcript.delta", role: "user", text: "hi" };
    expect(applyToThread(view, item(hello, { threadId: "t2" }))).toBe(view);
    expect(applyToThread(view, item(hello)).feed.turns).toHaveLength(1);
    expect(applyToThread(view, item({ type: "thread", thread: { id: "t1", title: "x", createdAt: 1, updatedAt: 1 } }))).toBe(view);
  });
});
