import { GlassOrb, type LiveCaption, LiveCaptionView, type OrbMode } from "@osmo/osmo-composer";
import "@osmo/osmo-composer/live-caption.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoxPlacement } from "./desktopBridge";
import type { Runs } from "@/lib/runs";
import type { DecideApproval } from "./CompactAgentActivity";
import { type AgentActivity, hasPreview } from "./compact";
import type { Turn } from "./feed";
import { OrbPreview } from "./OrbPreview";
import { HoverPanel, type Scheduler } from "./hoverPanel";
import { OrbDrag } from "./orbDrag";
import { SingleClick } from "./singleClick";

const windowTimers: Scheduler<number> = { after: (callback, ms) => window.setTimeout(callback, ms), cancel: (handle) => window.clearTimeout(handle) };

export interface FloatingOrbProps {
  mode: OrbMode;
  outputLevel: () => number;
  /** Mic level 0..1, so the floating orb reacts while the user talks. */
  inputLevel?: () => number;
  runs: Runs;
  /** The conversation so far; the box shows its latest spoken lines. */
  turns: readonly Turn[];
  activity: AgentActivity;
  /** The live caption while a turn is under way (and briefly after); undefined hides it. The hover box takes its place. */
  caption?: LiveCaption;
  theme: "light" | "dark";
  onDecide: DecideApproval;
  /** Tap on the orb, once it is clear it was not the first half of a double-click: start talking, or interrupt while Osmo speaks. */
  onTalk: () => void;
  /** Double-click on the orb: back to the full window. */
  onExpand: () => void;
  /** The window's room for the box: `placed` is the box height it was last given (0 until it has answered). */
  placement: BoxPlacement & { placed: number };
  /** The box's content is now `height` tall (0 when there is no box); the window is resized to fit and `placement` updated. */
  onBoxHeight: (height: number) => void;
  /** A drag of the orb moved the pointer (`dx`, `dy`) screen px: move the window with it. */
  onMove?: (dx: number, dy: number) => void;
}

/**
 * The floating window's whole content: the orb, and beside it (below, or above when the window had no room below) one
 * box. While a turn is under way it is the live caption: the question as it was heard, read in word by word, then each
 * step Osmo takes as it starts and finishes. While the pointer rests on the orb or an approval waits it is the preview:
 * the latest spoken lines, then the agent log with its approvals. It only shows what the session owner passes in;
 * it never opens a connection or a microphone.
 */
export function FloatingOrb({ mode, outputLevel, inputLevel, runs, turns, activity, caption, theme, onDecide, onTalk, onExpand, placement, onBoxHeight, onMove }: FloatingOrbProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const hover = useRef<HoverPanel<number>>();
  hover.current ??= new HoverPanel<number>(windowTimers, setOpen);
  const talk = useRef(onTalk);
  talk.current = onTalk;
  const tap = useRef<SingleClick<number>>();
  tap.current ??= new SingleClick<number>(windowTimers, () => talk.current());
  const move = useRef(onMove);
  move.current = onMove;
  const drag = useRef<OrbDrag>();
  drag.current ??= new OrbDrag((dx, dy) => move.current?.(dx, dy));
  const [dragging, setDragging] = useState(false);
  const waiting = activity.needingApproval > 0;
  useEffect(() => hover.current?.approvalWaiting(waiting), [waiting]);
  useEffect(() => () => hover.current?.dispose(), []);
  useEffect(() => () => tap.current?.cancel(), []);
  // The window is hidden while the full window shows: forget the pointer, so the box starts closed when it comes back.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hover.current?.reset();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  // The box reports its own height, so the window is exactly as tall as it needs.
  const showCaption = !open && caption !== undefined;
  const hasBox = (open && hasPreview(turns, activity)) || showCaption;
  useLayoutEffect(() => {
    const element = box.current;
    if (!hasBox || !element) {
      onBoxHeight(0);
      return;
    }
    const report = () => {
      onBoxHeight(Math.min(400, element.offsetHeight));
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBox, onBoxHeight, turns, activity, caption]);
  useEffect(() => {
    const element = box.current;
    if (!hasBox || !element) return;
    element.scrollTop = element.scrollHeight;
  }, [hasBox, turns.length]);
  const track = (region: "orb" | "panel") => ({
    onPointerEnter: () => hover.current?.enter(region),
    onPointerLeave: () => hover.current?.leave(region),
  });

  return (
    <div className="osmo-floating" data-theme={theme} data-side={placement.side} style={{ ["--orb-left" as string]: `${placement.orbLeft}px` }}>
      <button
        type="button"
        className="osmo-floating-orb"
        data-mode={mode}
        aria-label={mode === "speaking" ? "Interrupt" : "Talk to Osmo"}
        data-dragging={dragging || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0 || !onMove) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current?.down(event.screenX, event.screenY);
        }}
        onPointerMove={(event) => {
          if (drag.current?.moveTo(event.screenX, event.screenY) && !dragging) setDragging(true);
        }}
        onPointerUp={() => {
          drag.current?.up();
          setDragging(false);
        }}
        onPointerCancel={() => {
          drag.current?.up();
          setDragging(false);
        }}
        onClick={() => {
          if (drag.current?.takeClick() !== false) tap.current?.click();
        }}
        onDoubleClick={() => {
          tap.current?.cancel();
          onExpand();
        }}
        {...track("orb")}
      >
        <GlassOrb mode={mode} outputLevel={outputLevel} inputLevel={inputLevel} />
      </button>
      {(open || showCaption) && (
        <div
          ref={box}
          className="osmo-floating-box osmo-scroll"
          data-variant={open ? "preview" : "caption"}
          data-placed={placement.placed > 0 || undefined}
          {...track("panel")}
          onPointerDown={() => hover.current?.pin()}
        >
          {open || caption === undefined ? (
            <OrbPreview turns={turns} runs={runs} activity={activity} onDecide={onDecide} />
          ) : (
            <LiveCaptionView caption={caption} mode={mode} />
          )}
        </div>
      )}
    </div>
  );
}
