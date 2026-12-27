/**
 * `item` is an event as the stream carries it: `at` in seconds, numbered unless it is one that only happens live.
 * `runsOf` spaces events one second apart from second 0, each on `threads[runId]` (or `t1`).
 */
import type { InputRequested, StreamEvent, StreamItem } from "@osmo/composer";
import { type Feed, type Turn, emptyFeed, reduceFeed } from "../../src/feed/feed";
import { type Runs, reduceRuns } from "../../src/lib/runs";

export const item = (event: StreamEvent, { seq, threadId = "t1", at = 0 }: { seq?: number; threadId?: string; at?: number } = {}): StreamItem => ({ threadId, at, event, ...(seq === undefined ? {} : { seq }) });

export const feedOf = (events: readonly StreamEvent[], from: Feed = emptyFeed): Feed => events.reduce((feed, event) => reduceFeed(feed, event, 0), from);

export const turnsOf = (events: readonly StreamEvent[]): Turn[] => feedOf(events).turns;

export const runsOf = (events: readonly StreamEvent[], threads: Record<string, string> = {}): Runs =>
  events.reduce<Runs>((runs, event, i) => reduceRuns(runs, item(event, { at: i, threadId: ("runId" in event ? threads[event.runId] : undefined) ?? "t1" })), {});

export const ask = (kind: InputRequested["kind"], patch: Partial<InputRequested> = {}): InputRequested => ({
  type: "input.requested",
  requestId: "in-1",
  runId: "r1",
  kind,
  prompt: "Clicking Buy",
  choices: [],
  ...(kind === "approval" ? { tool: "browser_click", arguments: "{}" } : {}),
  ...patch,
});
