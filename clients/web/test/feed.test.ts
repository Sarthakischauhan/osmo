import { BARGE_IN } from "@osmo/composer";
import { describe, expect, it } from "vitest";
import { conversationTitle, emptyFeed, pendingChoice, reduceFeed } from "../src/feed/feed";
import { ask, feedOf, turnsOf } from "./support/stream";

describe("conversationTitle", () => {
  it("uses the first thing said, and nothing while the conversation is empty", () => {
    expect(conversationTitle(emptyFeed.turns)).toBeUndefined();
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "", itemId: "u1" });
    expect(conversationTitle(feed.turns)).toBeUndefined();
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "Weather this weekend in Palo Alto?", itemId: "u1", final: true });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Sunny." });
    expect(conversationTitle(feed.turns)).toBe("Weather this weekend in Palo Alto");
  });

  it("stops on a word before the length cap", () => {
    const line = "Please look at the screen and tell me where the browser settings live exactly";
    const feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: line });
    const title = conversationTitle(feed.turns);
    expect(title).toBe("Please look at the screen and tell me where the browser");
    expect((title ?? "").length).toBeLessThanOrEqual(60);
  });
});

describe("reduceFeed", () => {
  it("ignores the barge-in audio flush signal, even while working", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "Plan Lisbon" });
    feed = reduceFeed(feed, { type: "state", state: "working", detail: "Planning" });
    const before = feed;
    feed = reduceFeed(feed, { type: "state", state: "working", detail: BARGE_IN });
    expect(feed).toBe(before);
  });

  it("keeps an utterance above its answer when the transcript lands mid-answer", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "", itemId: "u1" });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "I just want to know, " });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "What do you mean?", itemId: "u1", final: true });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "or just a chat." });
    expect(feed.turns.map((turn) => (turn.role === "user" || turn.role === "assistant" ? `${turn.role}:${turn.text}` : ""))).toEqual([
      "user:What do you mean?",
      "assistant:I just want to know, or just a chat.",
    ]);
    expect(feed.turns[0]).toMatchObject({ pending: false });
  });

  it("drops an utterance whose transcript comes back empty", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "", itemId: "u1" });
    expect(feed.turns[0]).toMatchObject({ role: "user", pending: true });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "", itemId: "u1", final: true });
    expect(feed.turns).toEqual([]);
  });

  it("groups assistant text, activity and widgets into one turn after the user turn", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "Weather in Palo Alto?" });
    feed = reduceFeed(feed, { type: "state", state: "working", detail: "Checking weather · Palo Alto" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w1", type: "card", props: { title: "PA", body: "72°" } } });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Sunny " });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Saturday." });
    expect(feed.turns).toHaveLength(2);
    const turn = feed.turns[1];
    expect(turn?.role).toBe("assistant");
    if (turn?.role !== "assistant") return;
    expect(turn.text).toBe("Sunny Saturday.");
    expect(turn.activities).toEqual([{ label: "Checking weather · Palo Alto", done: true }]);
    expect(turn.widgets.map((w) => w.id)).toEqual(["w1"]);
  });

  it("two widgets rendered in a row: an update for the second leaves the first untouched", () => {
    const weather = { id: "w-1111", type: "card", props: { title: "Palo Alto weather", body: "72°" } };
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "Weather and TSLA?" });
    feed = reduceFeed(feed, { type: "widget.render", widget: weather });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w-2222", type: "card", props: { title: "TSLA", body: "Loading" } } });
    const before = feed.turns[1];
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Pulling the price." });
    feed = reduceFeed(feed, { type: "widget.update", id: "w-2222", patch: { title: "TSLA $251" } });
    const turn = feed.turns[1];
    if (turn?.role !== "assistant" || before?.role !== "assistant") throw new Error("expected an assistant turn");
    expect(turn.widgets).toEqual([weather, { id: "w-2222", type: "card", props: { title: "TSLA $251", body: "Loading" } }]);
    expect(turn.widgets[0]).toBe(before.widgets[0]);
  });

  it("applies widget.update patches in place", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w1", type: "card", props: { title: "a", body: "b" } } });
    feed = reduceFeed(feed, { type: "widget.update", id: "w1", patch: { title: "z" } });
    const turn = feed.turns[0];
    expect(turn?.role === "assistant" && turn.widgets[0]?.props).toEqual({ title: "z", body: "b" });
  });

  it("streams browser frames into the widget wherever the conversation has moved, then freezes it", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w-br", type: "browser", props: { status: "live" } } });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "How is it going?" });
    feed = reduceFeed(feed, { type: "widget.update", id: "w-br", patch: { frame: "data:image/jpeg;base64,AAAA" } });
    feed = reduceFeed(feed, { type: "widget.update", id: "w-br", patch: { frame: "data:image/jpeg;base64,BBBB" } });
    feed = reduceFeed(feed, { type: "widget.update", id: "w-br", patch: { status: "ended" } });
    const turn = feed.turns[0];
    expect(turn?.role === "assistant" && turn.widgets[0]?.props).toEqual({ status: "ended", frame: "data:image/jpeg;base64,BBBB" });
  });

  it("puts a browser widget back where it is when the server renders it again, and keeps other renders separate", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w-br", type: "browser", props: { status: "live", frame: "data:image/jpeg;base64,AAAA" } } });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "How is it going?" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w-br", type: "browser", props: { status: "live", url: "http://a.test/", frame: "data:image/jpeg;base64,BBBB" } } });
    expect(feed.turns).toHaveLength(2);
    const turn = feed.turns[0];
    expect(turn?.role === "assistant" && turn.widgets).toEqual([
      { id: "w-br", type: "browser", props: { status: "live", url: "http://a.test/", frame: "data:image/jpeg;base64,BBBB" } },
    ]);
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w-br2", type: "browser", props: { status: "live" } } });
    expect(feed.turns.flatMap((t) => (t.role === "assistant" ? t.widgets.map((w) => w.id) : []))).toEqual(["w-br", "w-br2"]);
  });

  it("an update with a reused id touches only the newest widget, never older ones above", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "first" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w1", type: "card", props: { title: "old", body: "b" } } });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "second" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w1", type: "card", props: { title: "new", body: "b" } } });
    const before = feed.turns[1];
    feed = reduceFeed(feed, { type: "widget.update", id: "w1", patch: { title: "patched" } });
    expect(feed.turns[1]).toBe(before);
    const titles = feed.turns.flatMap((t) => (t.role === "assistant" ? t.widgets.map((w) => w.props.title) : []));
    expect(titles).toEqual(["old", "patched"]);
  });

  it("an update targets the exact id among several widgets in the same turn", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w1-a", type: "card", props: { title: "a" } } });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w2-b", type: "card", props: { title: "b" } } });
    feed = reduceFeed(feed, { type: "widget.update", id: "w1-a", patch: { title: "a2" } });
    const turn = feed.turns[0];
    expect(turn?.role === "assistant" && turn.widgets.map((w) => w.props.title)).toEqual(["a2", "b"]);
  });

  it("a new render never mutates an older widget, and unknown ids are ignored", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w1-a", type: "card", props: { title: "a" } } });
    const first = feed.turns[0];
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "more" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w2-b", type: "card", props: { title: "b" } } });
    expect(feed.turns[0]).toBe(first);
    const same = reduceFeed(feed, { type: "widget.update", id: "missing", patch: { title: "x" } });
    expect(same).toBe(feed);
  });
});

describe("pendingChoice", () => {
  const options = { prompt: "Pick", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };

  it("is the newest untapped options widget with no user turn after it", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "dinner?" });
    feed = reduceFeed(feed, { type: "widget.render", widget: { id: "w1-x", type: "options", props: options } });
    expect(pendingChoice(feed, new Set())).toBe("w1-x");
    expect(pendingChoice(feed, new Set(["w1-x"]))).toBeUndefined();
  });

  it("clears when the user answers by voice", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "w1-x", type: "options", props: options } });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "user", text: "the second one" });
    expect(pendingChoice(feed, new Set())).toBeUndefined();
  });

  it("counts cards only when they have buttons, and ignores plain widgets", () => {
    let feed = reduceFeed(emptyFeed, { type: "widget.render", widget: { id: "c1", type: "card", props: { title: "t", body: "b" } } });
    expect(pendingChoice(feed, new Set())).toBeUndefined();
    feed = reduceFeed(feed, {
      type: "widget.render",
      widget: { id: "c2", type: "card", props: { title: "t", body: "b", actions: [{ id: "ok", label: "OK" }] } },
    });
    expect(pendingChoice(feed, new Set())).toBe("c2");
  });
});

describe("waits, notes and cuts", () => {
  it("shows a wait once and closes it with how it ended", () => {
    const asked = feedOf([ask("approval"), ask("approval")]);
    expect(asked.turns).toMatchObject([{ role: "input", ask: { requestId: "in-1", tool: "browser_click" } }]);
    const denied = reduceFeed(asked, { type: "input.resolved", requestId: "in-1", runId: "r1", kind: "approval", outcome: "denied" }, 42);
    expect(denied.turns[0]).toMatchObject({ resolved: { outcome: "denied", at: 42 } });
    const again = reduceFeed(denied, { type: "input.resolved", requestId: "in-1", runId: "r1", kind: "approval", outcome: "cancelled" }, 50);
    expect(again.turns[0]).toMatchObject({ resolved: { outcome: "denied", at: 42 } });
  });

  it("keeps a note where it was sent while its state changes", () => {
    const steer = { type: "agent.steer" as const, steerId: "s1", runId: "r1", text: "cheaper", via: "typed" as const, delivery: "steer" as const };
    const feed = feedOf([{ ...steer, state: "queued" }, { type: "transcript.delta", role: "user", text: "hi" }, { ...steer, state: "delivered" }]);
    expect(feed.turns).toMatchObject([{ role: "steer", steer: { state: "delivered" } }, { role: "user" }]);
  });

  it("marks the answer the user talked over, and ignores what was still on its way", () => {
    const feed = feedOf([
      { type: "transcript.delta", role: "assistant", text: "Once upon", itemId: "a1" },
      { type: "transcript.delta", role: "assistant", text: "Once upon a time", itemId: "a1", final: true },
      { type: "barge_in", by: "voice", itemId: "a1" },
      { type: "transcript.delta", role: "assistant", text: " there was", itemId: "a1" },
    ]);
    expect(feed.turns).toMatchObject([{ text: "Once upon a time", cutOff: true }]);
  });

  it("shows a tap as the choice that was made", () => {
    const [turn] = turnsOf([{ type: "transcript.delta", role: "user", text: "[Tapped on screen] Pick -> Ramen", itemId: "u9", final: true, via: "tap", display: "Ramen" }]);
    expect(turn).toMatchObject({ role: "user", text: "Ramen", tapped: true });
  });

  it("puts a task's result after what was asked on the way to it, and keeps what was said when it started", () => {
    const run = { type: "agent.update", runId: "r1", task: "Book dinner" } as const;
    const asked = ask("question", { prompt: "Which night?" });
    const answered = { type: "input.resolved", requestId: asked.requestId, runId: "r1", kind: "question", outcome: "answered", answer: "Friday" } as const;
    const typed = turnsOf([{ ...run, status: "running" }, asked, answered, { ...run, status: "completed", result: "Booked" }]);
    expect(typed).toMatchObject([{ role: "input", resolved: { answer: "Friday" } }, { role: "assistant", runs: [{ result: "Booked" }] }]);
    const spoken = turnsOf([{ type: "transcript.delta", role: "assistant", itemId: "a1", text: "On it.", final: true }, { ...run, status: "running" }, asked, answered, { ...run, status: "completed", result: "Booked" }]);
    expect(spoken).toMatchObject([{ text: "On it.", runs: [] }, { role: "input" }, { role: "assistant", text: "", runs: [{ result: "Booked" }] }]);
  });

  it("keeps a task with nothing said around it, with its result", () => {
    const turns = turnsOf([{ type: "agent.update", runId: "r1", task: "Research a topic", status: "running" }, { type: "agent.update", runId: "r1", task: "Research a topic", status: "completed", result: "Done" }]);
    expect(turns).toMatchObject([{ role: "assistant", runs: [{ runId: "r1", task: "Research a topic", result: "Done" }] }]);
  });

  it("tracks thinking state, reasoning tokens, and preserves code snippets on final transcript", () => {
    let feed = reduceFeed(emptyFeed, { type: "transcript.delta", role: "user", text: "Show go code", itemId: "u1", final: true });
    feed = reduceFeed(feed, { type: "state", state: "thinking" });
    expect(feed.turns[1]).toMatchObject({ role: "assistant", thinking: true });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "", reasoning: "Planning minimal HTTP server...", itemId: "a1" });
    expect(feed.turns[1]).toMatchObject({ role: "assistant", reasoning: "Planning minimal HTTP server...", thinking: true });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Here is a minimal server.", itemId: "a1" });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "\n\n```go\npackage main\n```\n" });
    feed = reduceFeed(feed, { type: "transcript.delta", role: "assistant", text: "Here is a minimal server.", itemId: "a1", final: true });
    const turn = feed.turns[1];
    expect(turn?.role === "assistant" && turn.text).toContain("```go\npackage main\n```");
    expect(turn?.role === "assistant" && turn.reasoning).toBe("Planning minimal HTTP server...");
    expect(turn?.role === "assistant" && turn.thinking).toBe(false);
  });
});
