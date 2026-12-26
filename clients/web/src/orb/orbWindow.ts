import { PICK_STORAGE_KEY, readSavedPick, type ServerEvent, voiceSelectionSchema } from "@osmo/composer";
import { useMemo, useSyncExternalStore } from "react";
import type { StartOptions } from "../desktop/desktopBridge";
import { type Feed, reduceFeed } from "../feed/feed";
import type { ApprovalRequest } from "../lib/runs";

export type OrbFeedAction = { kind: "event"; event: ServerEvent } | { kind: "listed"; approvals: ApprovalRequest[] } | { kind: "restart" };

const withoutSpoken = (feed: Feed): Feed => ({ ...feed, turns: feed.turns.filter((turn) => turn.role === "approval") });
const withoutApprovals = (feed: Feed): Feed => ({ ...feed, turns: feed.turns.filter((turn) => turn.role !== "approval") });

export function reduceOrbFeed(feed: Feed, action: OrbFeedAction): Feed {
  switch (action.kind) {
    case "event":
      return reduceFeed(feed, action.event);
    case "listed":
      return action.approvals.reduce<Feed>((next, approval) => reduceFeed(next, approval), withoutApprovals(feed));
    case "restart":
      return withoutSpoken(feed);
  }
}

export function savedStart(saved: string | null): StartOptions {
  if (saved === null) return {};
  try {
    const parsed = voiceSelectionSchema.safeParse(JSON.parse(saved));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export interface PickSource {
  addEventListener(type: "storage" | "focus", listener: (event: Event) => void): void;
  removeEventListener(type: "storage" | "focus", listener: (event: Event) => void): void;
}

export function watchSavedPick(source: PickSource, onChange: () => void, key = PICK_STORAGE_KEY): () => void {
  const onStorage = (event: Event) => {
    const changed = (event as StorageEvent).key;
    if (changed === null || changed === undefined || changed === key) onChange();
  };
  const onFocus = () => onChange();
  source.addEventListener("storage", onStorage);
  source.addEventListener("focus", onFocus);
  return () => {
    source.removeEventListener("storage", onStorage);
    source.removeEventListener("focus", onFocus);
  };
}

const subscribe = (onChange: () => void) => watchSavedPick(window, onChange);
const snapshot = () => readSavedPick();

export function useSavedStart(): StartOptions {
  const saved = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => savedStart(saved), [saved]);
}
