import { GlassOrb, type OrbMode, type OrbMood } from "@osmo/composer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Runs } from "@/lib/runs";
import type { BoxPlacement } from "../desktop/desktopBridge";
import type { AgentActivity, DecideApproval } from "../feed/compact";
import type { Scheduler } from "../lib/scheduler";
import { OrbDrag } from "./orbDrag";
import { moodLine } from "./orbMood";
import { SingleClick } from "../lib/singleClick";

const windowTimers: Scheduler<number> = { after: (callback, ms) => window.setTimeout(callback, ms), cancel: (handle) => window.clearTimeout(handle) };

export interface FloatingOrbProps {
  mode: OrbMode;
  /** What the orb shows: `mode`, or how the background work is going when nobody is talking (`orbMood`). */
  mood?: OrbMood;
  outputLevel: () => number;
  /** Mic level 0..1, so the floating orb reacts while the user talks. */
  inputLevel?: () => number;
  /** Every run the window knows; kept for callers, the bar reads the waiting one from `activity`. */
  runs: Runs;
  activity: AgentActivity;
  /** What Osmo is saying (the end of its latest answer) while its turn is under way and briefly after; undefined or
   * empty hides the bar. */
  answer?: string;
  /** The tool call or background run under way (`orbStatus`), shown in place of the answer while it runs. */
  status?: string;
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

/** A bar this tall or less holds one line: it is drawn as a pill, and a taller one with the app's 3px corners. */
export const ONE_LINE_MAX = 48;

/**
 * The floating window's whole content: the orb, and beside it (below, or above when the window had no room below) one
 * bar, and nothing else: no transcript, steps, reasoning or agent log. The full window has those. The bar shows one of
 * three things: a run waiting for approval (black with a yellow trim, "Needs you", with the app's Approve / Deny buttons,
 * so it never waits unseen), else the tool call under way, else what Osmo is saying. The answer and the status are a
 * pill while they hold one line and square off to the app's corners when they wrap; "Needs you" keeps one radius for
 * the bar, its label and its buttons. It only shows what the session owner passes in; it never opens a connection or a microphone.
 */
export function FloatingOrb({ mode, mood = mode, outputLevel, inputLevel, activity, answer, status, theme, onDecide, onTalk, onExpand, placement, onBoxHeight, onMove }: FloatingOrbProps) {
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
  const doing = status?.trim() ?? "";
  const variant = asking?.approval !== undefined ? "approval" : doing !== "" ? "status" : said !== "" ? "answer" : undefined;
  const hasBox = variant !== undefined;
  const [oneLine, setOneLine] = useState(true);
  const line = moodLine(mood, activity.running + activity.elsewhere);
  // The bar reports its own height, so the window is exactly as tall as it needs.
  useLayoutEffect(() => {
    const element = box.current;
    if (!hasBox || !element) {
      onBoxHeight(0);
      return;
    }
    const report = () => {
      setOneLine(element.offsetHeight <= ONE_LINE_MAX);
      onBoxHeight(Math.min(400, element.offsetHeight));
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBox, onBoxHeight, said, doing, variant, asking?.runId]);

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
        <div ref={box} className="osmo-floating-box osmo-scroll" data-variant={variant} data-shape={oneLine && variant !== "approval" ? "pill" : "block"} data-placed={placement.placed > 0 || undefined}>
          {variant === "approval" && asking?.approval !== undefined ? (
            <div className="osmo-needs-you" role="group" aria-label="Needs you">
              <span className="osmo-needs-you-label">
                <span className="osmo-needs-you-dot" aria-hidden />
                Needs you
              </span>
              <span className="osmo-needs-you-text">{asking.approval.summary}</span>
              <span className="osmo-needs-you-actions">
                <Button size="sm" onClick={() => void onDecide(asking.approval!.approvalId, asking.runId, true)}>
                  Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => void onDecide(asking.approval!.approvalId, asking.runId, false)}>
                  Deny
                </Button>
              </span>
            </div>
          ) : variant === "status" ? (
            <p className="osmo-status-bar" role="status">
              <span className="osmo-status-dot" aria-hidden />
              {doing}
            </p>
          ) : (
            <p className="osmo-answer-bar" aria-live="polite">{said}</p>
          )}
        </div>
      )}
    </div>
  );
}
