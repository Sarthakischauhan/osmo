/** The open conversation: its saved events read back, then kept current by the event stream. */
import type { StreamItem } from "@osmo/composer";
import { useCallback, useMemo } from "react";
import { type ThreadDetail, threadApi } from "@/lib/threads";
import type { Snapshot } from "@/stream/useFollow";
import { useFollow } from "@/stream/useFollow";
import { type Feed, emptyFeed, reduceFeed } from "./feed";

export interface ThreadFeed {
  threadId: string | undefined;
  feed: Feed;
}

export function applyToThread(view: ThreadFeed, item: StreamItem): ThreadFeed {
  if (item.threadId !== view.threadId) return view;
  const feed = reduceFeed(view.feed, item.event, item.at * 1000);
  return feed === view.feed ? view : { ...view, feed };
}

export function threadSnapshot(detail: ThreadDetail, now: number = Date.now()): Snapshot<ThreadFeed> {
  const saved = detail.events.reduce((feed, item) => reduceFeed(feed, item.event, item.at * 1000), emptyFeed);
  const feed = detail.live.reduce((shown, event) => reduceFeed(shown, event, now), saved);
  return { state: { threadId: detail.thread.id, feed }, cursor: detail.cursor };
}

const api = threadApi();

export function useThreadFeed(threadId: string | undefined, onError?: () => void): Feed {
  const empty = useMemo<ThreadFeed>(() => ({ threadId, feed: emptyFeed }), [threadId]);
  const load = useCallback(
    async (): Promise<Snapshot<ThreadFeed>> => (threadId === undefined ? { state: { threadId, feed: emptyFeed }, cursor: 0 } : threadSnapshot(await api.get(threadId))),
    [threadId],
  );
  const view = useFollow(empty, applyToThread, load, onError);
  return view.threadId === threadId ? view.feed : emptyFeed;
}
