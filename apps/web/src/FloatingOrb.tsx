import { GlassOrb, type OrbMode, type OrbMood } from "@osmo/osmo-composer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApprovalPrompt } from "@/components/ApprovalPrompt";
import type { Runs } from "@/lib/runs";
import type { BoxPlacement } from "./desktopBridge";
import type { AgentActivity, DecideApproval } from "./compact";
import type { Scheduler } from "./scheduler";
import { OrbDrag } from "./orbDrag";
import { moodLine } from "./orbMood";
import { SingleClick } from "./singleClick";

const windowTimers: Scheduler<number> = { after: (callback, ms) => window.setTimeout(callback, ms), cancel: (handle) => window.clearTimeout(handle) };

export interface FloatingOrbProps {
  mode: OrbMode;
  /** What the orb shows: `mode`, or how the background work is going when nobody is talking (`orbMood`). */
  mood?: OrbMood;
  outputLevel: () => number;
  /** Mic level 0..1, so the floating orb reacts while the user talks. */
  inputLevel?: () => number;
  runs: Runs;
  activity: AgentActivity;
  /** What Osmo is saying (the end of its latest answer) while its turn is under way and briefly after; undefined or
   * empty hides the bar. */
  answer?: string;
  theme: "light" | "dark";
  onDecide: DecideApproval;
  /** Tap on the orb, once it is clear it was not the first half of a double-click: start talking, or interrupt while Osmo speaks. */
  onTalk: () => void;
  /** Double-click on the orb: back to the full window. */
  onExpand: () => void;
  /** The window's room for the bar: `placed` is the bar height it was last given (0 until it has answered). */
  placement: BoxPlacement & { placed: number };
  /** The bar is now `height` tall (0 when there is none); the window is resized to fit and `placement` updated. */
  onBoxHeight: (height: number) => void;
  /** A drag of the orb moved the pointer (`dx`, `dy`) screen px: move the window with it. */
  onMove?: (dx: number, dy: number) => void;
}

/**
 * The floating window's whole content: the orb, and beside it (below, or above when the window had no room below) one
 * bar with what Osmo is saying, and nothing else: no transcript, steps, reasoning or agent log. The full window has
 * those. The one exception is a run waiting for approval: its Approve / Deny takes the bar, so it never waits unseen.
 * It only shows what the session owner passes in; it never opens a connection or a microphone.
 */
export function FloatingOrb({ mode, mood = mode, outputLevel, inputLevel, runs, activity, answer, theme, onDecide, onTalk, onExpand, placement, onBoxHeight, onMove }: FloatingOrbProps) {
  const box = useRef<HTMLDivElement>(null);
  const talk = useRef(onTalk);
  talk.current = onTalk;
  const tap = useRef<SingleClick<number>>();
  tap.current ??= new SingleClick<number>(windowTimers, () => talk.current());
  const move = useRef(onMove);
  move.current = onMove;
  const drag = useRef<OrbDrag>();
  drag.current ??= new OrbDrag((dx, dy) => move.current?.(dx, dy));
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => tap.current?.cancel(), []);
  const asking = activity.cards.find((card) => card.approval !== undefined);
  const said = answer?.trim() ?? "";
  const hasBox = asking !== undefined || said !== "";
  const line = moodLine(mood, activity.running + activity.elsewhere);
  // The bar reports its own height, so the window is exactly as tall as it needs.
  useLayoutEffect(() => {
    const element = box.current;
    if (!hasBox || !element) {
      onBoxHeight(0);
      return;
    }
    const report = () => onBoxHeight(Math.min(400, element.offsetHeight));
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBox, onBoxHeight, said, asking?.runId]);

  return (
    <div className="osmo-floating" data-theme={theme} data-side={placement.side} data-mood={mood} style={{ ["--orb-left" as string]: `${placement.orbLeft}px` }}>
      <button
        type="button"
        className="osmo-floating-orb"
        data-mode={mode}
        data-mood={mood}
        title={line}
        aria-label={`${mode === "speaking" ? "Interrupt" : "Talk to Osmo"}. ${line}`}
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
      >
        {/* No audio reaches this window (it plays in main's audio renderer), so the orb speaks to a made-up voice. */}
        <GlassOrb mode={mood} outputLevel={outputLevel} inputLevel={inputLevel} simulateVoice />
      </button>
      {hasBox && (
        <div ref={box} className="osmo-floating-box osmo-scroll" data-variant="answer" data-placed={placement.placed > 0 || undefined}>
          {asking?.approval !== undefined ? (
            <ApprovalPrompt turn={asking.approval} step={runs[asking.runId]?.steps} onDecide={(approved) => void onDecide(asking.approval!.approvalId, asking.runId, approved)} />
          ) : (
            <p className="osmo-answer-bar" aria-live="polite">{said}</p>
          )}
        </div>
      )}
    </div>
  );
}
