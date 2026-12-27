import { LiveCaptionView } from "@osmo/composer";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyFeed, reduceFeed, type Feed, type Turn } from "../src/feed/feed";
import { CAPTION_LINGER_MS, CaptionLinger, captionFor, captionLive, orbStatus } from "../src/orb/orbCaption";
import type { Scheduler } from "../src/lib/scheduler";
import type { StreamEvent } from "@osmo/composer";
import { ask } from "./support/stream";

class Clock implements Scheduler<number> {
  now = 0;
  private next = 0;
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  after(run: () => void, ms: number): number {
    this.timers.set(++this.next, { at: this.now + ms, run });
    return this.next;
  }
  cancel(handle: number): void {
    this.timers.delete(handle);
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].run();
    }
    this.now = end;
  }
}

const play = (events: StreamEvent[], from: Feed = emptyFeed): Turn[] => events.reduce((feed, event) => reduceFeed(feed, event, 0), from).turns;

const asked = (itemId: string, text: string): StreamEvent[] => [
  { type: "transcript.delta", role: "user", text: "", itemId },
  { type: "state", state: "thinking" },
  { type: "transcript.delta", role: "user", text, itemId, final: true },
];

describe("the orb's live caption", () => {
  it("is nothing before anything was said", () => {
    expect(captionFor([])).toBeUndefined();
    expect(captionLive(undefined, "connected", "thinking")).toBe(false);
  });

  it("opens pending as soon as speech stops, before the transcript lands", () => {
    const caption = captionFor(play([{ type: "transcript.delta", role: "user", text: "", itemId: "u1" }]));
    expect(caption).toMatchObject({ question: "", pending: true, steps: [], answer: "" });
    expect(captionLive(caption, "connected", "listening")).toBe(true);
  });

  it("carries the question, then each step as it starts and finishes, then the spoken line", () => {
    const turns = play([
      ...asked("u1", "What's on my calendar tomorrow?"),
      { type: "state", state: "working", detail: "Searching your notes · calendar" },
      { type: "widget.render", widget: { id: "w1", type: "agenda", props: {} } },
      { type: "transcript.delta", role: "assistant", text: "You have two meetings tomorrow.", itemId: "a1" },
    ]);
    const caption = captionFor(turns);
    expect(caption?.question).toBe("What's on my calendar tomorrow?");
    expect(caption?.pending).toBe(false);
    expect(caption?.steps.map((step) => [step.label, step.status])).toEqual([
      ["Searching your notes · calendar", "done"],
      ["Showed your agenda", "done"],
    ]);
    expect(caption?.answer).toBe("You have two meetings tomorrow.");
  });

  it("shows a tool step as running until the turn moves on", () => {
    const caption = captionFor(play([...asked("u1", "Look it up"), { type: "state", state: "working", detail: "Searching the web · osmo" }]));
    expect(caption?.steps).toEqual([expect.objectContaining({ label: "Searching the web · osmo", status: "active" })]);
  });

  it("shows a background run with its latest phase, and an approval it waits on", () => {
    const turns = play([
      ...asked("u1", "Open a PR for the typo"),
      { type: "transcript.delta", role: "assistant", text: "On it.", itemId: "a1" },
      { type: "agent.update", runId: "r1", task: "Fix the README typo", status: "running", phase: "Cloning the repo" },
      ask("approval", { requestId: "in-1", prompt: "Open a pull request" }),
    ]);
    const steps = captionFor(turns)?.steps ?? [];
    expect(steps.map((step) => [step.label, step.status])).toEqual([
      ["Fix the README typo · Cloning the repo", "active"],
      ["Open a pull request", "waiting"],
    ]);
  });

  it("shows a note on its way to the run, and a question until it is answered", () => {
    const steer = { type: "agent.steer" as const, steerId: "s1", runId: "r1", text: "make it a draft", via: "voice" as const, delivery: "steer" as const };
    const events: StreamEvent[] = [...asked("u1", "Make it a draft"), { ...steer, state: "queued" }, ask("question", { requestId: "q1", prompt: "Which branch?" })];
    expect(captionFor(play(events))?.steps.slice(-2).map((step) => [step.label, step.status])).toEqual([["Passed on: make it a draft", "waiting"], ["Asks: Which branch?", "waiting"]]);
    events.push({ ...steer, state: "delivered" }, { type: "input.resolved", requestId: "q1", runId: "r1", kind: "question", outcome: "answered", answer: "main" });
    expect(captionFor(play(events))?.steps.slice(-2).map((step) => [step.label, step.status])).toEqual([["Passed on: make it a draft", "done"], ["You said: main", "done"]]);
  });

  it("is about the newest question only", () => {
    const turns = play([...asked("u1", "First"), { type: "state", state: "working", detail: "Reading the page" }, { type: "state", state: "listening" }, ...asked("u2", "Second")]);
    const caption = captionFor(turns);
    expect(caption?.question).toBe("Second");
    expect(caption?.steps.some((step) => step.label === "Reading the page")).toBe(false);
  });

  it("keeps the newest few steps and the end of a long answer", () => {
    const events: StreamEvent[] = [...asked("u1", "Do a lot")];
    for (let i = 0; i < 7; i++) events.push({ type: "state", state: "working", detail: `Step ${i}` });
    events.push({ type: "transcript.delta", role: "assistant", text: `${"word ".repeat(60)}and that is the end.`, itemId: "a1" });
    const caption = captionFor(play(events));
    expect(caption?.steps.map((step) => step.label)).toEqual(["Step 3", "Step 4", "Step 5", "Step 6"]);
    expect(caption?.answer.startsWith("…")).toBe(true);
    expect(caption?.answer.endsWith("and that is the end.")).toBe(true);
  });

  it("is live only while connected and the turn is under way", () => {
    const caption = captionFor(play([...asked("u1", "Hi"), { type: "transcript.delta", role: "assistant", text: "Hello", itemId: "a1" }, { type: "state", state: "listening" }]));
    expect(captionLive(caption, "connected", "speaking")).toBe(true);
    expect(captionLive(caption, "connected", "listening")).toBe(false);
    expect(captionLive(caption, "disconnected", "speaking")).toBe(false);
  });
});

describe("how long the caption stays", () => {
  function linger() {
    const clock = new Clock();
    const seen: boolean[] = [];
    const caption = new CaptionLinger(clock, (visible) => seen.push(visible));
    return { clock, seen, caption };
  }

  it("never shows a turn that was over before it was seen", () => {
    const { caption, clock, seen } = linger();
    caption.update(false);
    clock.advance(CAPTION_LINGER_MS * 2);
    expect(seen).toEqual([]);
  });

  it("shows while live and goes a moment after the turn ends", () => {
    const { caption, clock, seen } = linger();
    caption.update(true);
    caption.update(false);
    clock.advance(CAPTION_LINGER_MS - 1);
    expect(caption.visible).toBe(true);
    clock.advance(1);
    expect(seen).toEqual([true, false]);
  });

  it("stays up when the next question starts before it went", () => {
    const { caption, clock } = linger();
    caption.update(true);
    caption.update(false);
    clock.advance(CAPTION_LINGER_MS / 2);
    caption.update(true);
    clock.advance(CAPTION_LINGER_MS * 2);
    expect(caption.visible).toBe(true);
  });

  it("goes at once when there is nothing left to show", () => {
    const { caption, seen } = linger();
    caption.update(true);
    caption.clear();
    expect(seen).toEqual([true, false]);
  });
});

describe("the caption's view", () => {
  it("reads the question in word by word, lists the steps and says where the turn is", () => {
    const caption = captionFor(play([...asked("u1", "Find my launch notes"), { type: "state", state: "working", detail: "Searching your notes · launch" }]));
    if (!caption) throw new Error("no caption");
    const html = renderToStaticMarkup(<LiveCaptionView caption={caption} mode="thinking" />);
    expect(html).toContain('data-phase="working"');
    expect(html.match(/orb-live-word/g)).toHaveLength(4);
    expect(html).toContain("Searching your notes · launch");
    expect(html).toContain(", in progress");
  });

  it("shows the transcribing dots before the transcript lands", () => {
    const caption = captionFor(play([{ type: "transcript.delta", role: "user", text: "", itemId: "u1" }]));
    if (!caption) throw new Error("no caption");
    const html = renderToStaticMarkup(<LiveCaptionView caption={caption} mode="thinking" />);
    expect(html).toContain('data-phase="transcribing"');
    expect(html).toContain("Transcribing what you said");
  });
});

describe("the orb bar's status line", () => {
  const caption = (steps: { label: string; status: "active" | "done" | "waiting"; kind: "tool" | "run" | "thinking" | "approval" }[]) => ({
    key: "u1",
    question: "find flights",
    pending: false,
    steps: steps.map((step, i) => ({ ...step, key: `s${i}` })),
    answer: "",
  });
  it("is the newest tool call or run still under way", () => {
    expect(orbStatus(caption([{ label: "Searched the web", status: "done", kind: "tool" }, { label: "Opening kayak.com", status: "active", kind: "tool" }]))).toBe("Opening kayak.com");
    expect(orbStatus(caption([{ label: "Find flights · comparing fares", status: "active", kind: "run" }]))).toBe("Find flights · comparing fares");
  });
  it("is nothing while Osmo only thinks, waits for an approval or has finished", () => {
    expect(orbStatus(caption([{ label: "Thinking it through", status: "active", kind: "thinking" }]))).toBeUndefined();
    expect(orbStatus(caption([{ label: "Book it", status: "waiting", kind: "approval" }]))).toBeUndefined();
    expect(orbStatus(caption([{ label: "Searched the web", status: "done", kind: "tool" }]))).toBeUndefined();
    expect(orbStatus(undefined)).toBeUndefined();
  });
});
