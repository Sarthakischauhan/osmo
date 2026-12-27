import { orbMode, type SessionEvent } from "@osmo/composer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../lib/appearance";
import { CaptionLinger, captionFor, captionLive, orbStatus } from "./orbCaption";
import { agentActivity } from "../feed/compact";
import type { BoxPlacement, DesktopBridge } from "../desktop/desktopBridge";
import { useThreadFeed } from "../feed/threadFeed";
import { FloatingOrb } from "./FloatingOrb";
import { orbMood } from "./orbMood";
import { useRuns } from "@/app/useRuns";
import { answerInput } from "@/lib/inputs";
import { COMPLETED_LINGER_MS, isLive } from "@/lib/runs";
import { useSavedStart } from "./orbWindow";
import { useSession } from "../session";

const CLOSED: BoxPlacement & { placed: number } = { side: "below", orbLeft: 0, placed: 0 };
const windowTimers = { after: (callback: () => void, ms: number) => window.setTimeout(callback, ms), cancel: (handle: number) => window.clearTimeout(handle) };

export function OrbApp({ bridge }: { bridge: DesktopBridge }) {
  const [theme] = useAppearance();
  const [threadId, setThreadId] = useState<string>();
  const feed = useThreadFeed(threadId);
  const runs = useRuns(COMPLETED_LINGER_MS);
  const [placement, setPlacement] = useState(CLOSED);
  const [now, setNow] = useState(Date.now());
  const onEvent = useCallback((event: SessionEvent) => {
    if (event.type === "thread") setThreadId(event.thread.id);
  }, []);
  const picked = useSavedStart();
  const session = useSession({ url: "", ...picked, onEvent });
  const { start, interrupt, state, connection } = session;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const activity = useMemo(() => agentActivity(runs, feed.turns, threadId, now), [runs, feed.turns, threadId, now]);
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
  const mode = orbMode(connection, state, false);
  const [errorAt, setErrorAt] = useState<number>();
  useEffect(() => {
    if (session.error !== undefined) setErrorAt(Date.now());
  }, [session.error]);
  const lastActive = useRef(Date.now());
  const running = Object.values(runs).some(isLive);
  if (mode !== "idle" || running) lastActive.current = now;
  const mood = orbMood({ mode, runs, waiting: activity.waiting !== undefined, errorAt, lastActive: lastActive.current, now });
  const onTalk = useCallback(() => {
    if (connection === "disconnected") void start();
    else if (state === "speaking") interrupt();
  }, [connection, state, start, interrupt]);
  const onExpand = useCallback(() => void bridge.orb.showFull(), [bridge]);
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
      activity={activity}
      answer={captionShown ? caption?.answer : undefined}
      status={captionShown ? orbStatus(caption) : undefined}
      theme={theme}
      onAnswer={answerInput}
      onTalk={onTalk}
      onExpand={onExpand}
      placement={placement}
      onBoxHeight={onBoxHeight}
      onMove={onMove}
    />
  );
}
