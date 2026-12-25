import { orbMode, type ServerEvent } from "@osmo/composer";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useAppearance } from "../lib/appearance";
import { CaptionLinger, captionFor, captionLive, orbStatus } from "./orbCaption";
import { agentActivity } from "../feed/compact";
import type { BoxPlacement, DesktopBridge } from "../desktop/desktopBridge";
import { emptyFeed } from "../feed/feed";
import { FloatingOrb } from "./FloatingOrb";
import { orbMood } from "./orbMood";
import { COMPLETED_LINGER_MS, type Runs, decideApproval, fetchRuns, mergeListed, reduceRuns } from "@/lib/runs";
import { reduceOrbFeed, useSavedStart } from "./orbWindow";
import { useSession } from "../session";

const CLOSED: BoxPlacement & { placed: number } = { side: "below", orbLeft: 0, placed: 0 };
const windowTimers = { after: (callback: () => void, ms: number) => window.setTimeout(callback, ms), cancel: (handle: number) => window.clearTimeout(handle) };

/**
 * The always-on-top orb window: the orb, its live caption while a turn is under way (the question as it was heard, then
 * each step Osmo takes), and on hover the latest spoken lines and the agent log. It shares the voice
 * session main owns with the full window and keeps no connection or microphone of its own; the lines are the transcript
 * events it receives, for this thread.
 */
export function OrbApp({ bridge }: { bridge: DesktopBridge }) {
  const [theme] = useAppearance();
  const [feed, dispatchFeed] = useReducer(reduceOrbFeed, emptyFeed);
  const [runs, setRuns] = useState<Runs>({});
  const [threadId, setThreadId] = useState<string>();
  const openThread = useRef<string>();
  const [placement, setPlacement] = useState(CLOSED);
  const [now, setNow] = useState(Date.now());
  const onEvent = useCallback((event: ServerEvent) => {
    dispatchFeed({ kind: "event", event });
    setRuns((previous) => reduceRuns(previous, event, Date.now()));
    if (event.type === "thread") {
      // Another thread's lines are not this one's.
      if (openThread.current !== event.thread.id) dispatchFeed({ kind: "restart" });
      openThread.current = event.thread.id;
      setThreadId(event.thread.id);
    }
  }, []);
  // Read again whenever the workspace saves a pick: a tap must start the model, voice and effort chosen there last.
  const picked = useSavedStart();
  const session = useSession({ url: "", ...picked, onEvent });
  const { start, interrupt, state, connection } = session;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // Every thread's runs and waiting approvals, as the workspace polls them: the socket only reports the open thread's.
  useEffect(() => {
    const poll = () =>
      fetchRuns(Date.now() - COMPLETED_LINGER_MS).then(
        (listed) => {
          dispatchFeed({ kind: "listed", approvals: listed.approvals });
          setRuns((previous) => mergeListed(previous, listed));
        },
        () => undefined,
      );
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => window.clearInterval(timer);
  }, []);

  const activity = useMemo(() => agentActivity(runs, feed.turns, threadId, now), [runs, feed.turns, threadId, now]);
  // The live caption: up while a turn is under way, and for a moment after it, so the answer can be read.
  const caption = useMemo(() => captionFor(feed.turns), [feed.turns]);
  const live = captionLive(caption, connection, state);
  const [captionShown, setCaptionShown] = useState(false);
  const linger = useRef<CaptionLinger<number>>();
  linger.current ??= new CaptionLinger<number>(windowTimers, setCaptionShown);
  const hasCaption = caption !== undefined;
  useEffect(() => {
    if (!hasCaption) linger.current?.clear();
    else linger.current?.update(live);
  }, [hasCaption, live]);
  useEffect(() => () => linger.current?.dispose(), []);
  // The mood: what the session is doing, and around it how the background work is going.
  const mode = orbMode(connection, state, false);
  const [errorAt, setErrorAt] = useState<number>();
  useEffect(() => {
    if (session.error !== undefined) setErrorAt(Date.now());
  }, [session.error]);
  const lastActive = useRef(Date.now());
  const running = Object.values(runs).some((run) => run.status === "running" || run.status === "waiting_approval");
  if (mode !== "idle" || running) lastActive.current = now;
  const waiting = activity.cards.some((card) => card.approval !== undefined);
  const mood = orbMood({ mode, runs, waiting, errorAt, lastActive: lastActive.current, now });
  const decide = useCallback(async (approvalId: string, runId: string, approved: boolean) => {
    if (await decideApproval(approvalId, approved)) dispatchFeed({ kind: "event", event: { type: "approval.resolved", approvalId, runId, approved } });
  }, []);
  const onTalk = useCallback(() => {
    if (connection === "disconnected") void start();
    else if (state === "speaking") interrupt();
  }, [connection, state, start, interrupt]);
  const onExpand = useCallback(() => void bridge.orb.showFull(), [bridge]);
  // Only the newest answer places the box: a slower, older one must not undo it.
  const request = useRef(0);
  const onBoxHeight = useCallback(
    (height: number) => {
      const id = ++request.current;
      bridge.orb.setBox(height).then(
        (layout) => {
          if (id === request.current) setPlacement({ ...layout, placed: height });
        },
        () => undefined,
      );
    },
    [bridge],
  );
  // A drag step re-places the open box too (it may flip sides); it answers for the box height already placed.
  const onMove = useCallback(
    (dx: number, dy: number) => {
      const id = ++request.current;
      bridge.orb.move(dx, dy).then(
        (layout) => {
          if (id === request.current) setPlacement((previous) => ({ ...previous, ...layout }));
        },
        () => undefined,
      );
    },
    [bridge],
  );

  return (
    <FloatingOrb
      mode={mode}
      mood={mood}
      outputLevel={session.outputLevel}
      inputLevel={session.inputLevel}
      runs={runs}
      activity={activity}
      answer={captionShown ? caption?.answer : undefined}
      status={captionShown ? orbStatus(caption) : undefined}
      theme={theme}
      onDecide={decide}
      onTalk={onTalk}
      onExpand={onExpand}
      placement={placement}
      onBoxHeight={onBoxHeight}
      onMove={onMove}
    />
  );
}
