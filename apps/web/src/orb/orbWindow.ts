import { PICK_STORAGE_KEY, readSavedPick, type ServerEvent, voiceSelectionSchema } from "@osmo/composer";
import { useMemo, useSyncExternalStore } from "react";
import type { StartOptions } from "../desktop/desktopBridge";
import { type Feed, reduceFeed } from "../feed/feed";
import type { ApprovalRequest } from "../lib/runs";

/**
 * The orb window's feed: the spoken lines and approvals the session's events carry, and the approvals the server lists
 * as waiting (authoritative, as of its last poll). A poll replaces the approvals and leaves the spoken lines alone;
 * `restart` is a different thread opening, whose lines are not the last thread's.
 */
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

/**
 * The voice, model and effort the workspace's picker last saved (`osmo.voice-pick.v2`), for a session the orb starts.
 * Not checked against the registry, which the orb does not have until a session is up; the server answers a bad pick.
 */
export function savedStart(saved: string | null): StartOptions {
  if (saved === null) return {};
  try {
    const parsed = voiceSelectionSchema.safeParse(JSON.parse(saved));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** What a window needs to hear about the saved pick changing: `storage` (another window wrote it) and coming back into
 * view (a hidden window may have missed one). */
export interface PickSource {
  addEventListener(type: "storage" | "focus", listener: (event: Event) => void): void;
  removeEventListener(type: "storage" | "focus", listener: (event: Event) => void): void;
}

/**
 * Calls `onChange` when the workspace may have saved a new pick: a `storage` event for the pick's key (or a cleared
 * storage), or the window gaining focus. The orb window stays loaded, only hidden, while the workspace is open, so a
 * pick read once when it loaded goes stale the first time the user picks another model there.
 */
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

/** The pick the workspace last saved, kept current while this window lives, for the sessions it starts. */
export function useSavedStart(): StartOptions {
  const saved = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => savedStart(saved), [saved]);
}
