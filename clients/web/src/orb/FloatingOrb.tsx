/** The orb window: the orb, its bar, and what needs the user. What a tap can settle is settled here; a secret or a typed answer opens Osmo, where there is room to do it in private. */
import { GlassOrb, type InputRequested, type OrbMode, type OrbMood } from "@osmo/composer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type AnswerInput, type InputReply, NEEDS } from "@/lib/inputs";
import type { BoxPlacement } from "../desktop/desktopBridge";
import type { AgentActivity } from "../feed/compact";
import type { Scheduler } from "../lib/scheduler";
import { OrbDrag } from "./orbDrag";
import { moodLine } from "./orbMood";
import { SingleClick } from "../lib/singleClick";

const windowTimers: Scheduler<number> = { after: (callback, ms) => window.setTimeout(callback, ms), cancel: (handle) => window.clearTimeout(handle) };

export interface FloatingOrbProps {
  mode: OrbMode;
  mood?: OrbMood;
  outputLevel: () => number;
  inputLevel?: () => number;
  activity: AgentActivity;
  answer?: string;
  status?: string;
  theme: "light" | "dark";
  onAnswer: AnswerInput;
  onTalk: () => void;
  onExpand: () => void;
  placement: BoxPlacement & { placed: number };
  onBoxHeight: (height: number) => void;
  onMove?: (dx: number, dy: number) => void;
}

export const ONE_LINE_MAX = 48;

export function FloatingOrb({ mode, mood = mode, outputLevel, inputLevel, activity, answer, status, theme, onAnswer, onTalk, onExpand, placement, onBoxHeight, onMove }: FloatingOrbProps) {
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
  const asking = activity.waiting;
  const said = answer?.trim() ?? "";
  const doing = status?.trim() ?? "";
  const variant = asking !== undefined ? "approval" : doing !== "" ? "status" : said !== "" ? "answer" : undefined;
  const hasBox = variant !== undefined;
  const [oneLine, setOneLine] = useState(true);
  const line = moodLine(mood, activity.running + activity.elsewhere);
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
  }, [hasBox, onBoxHeight, said, doing, variant, asking?.requestId]);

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
        <GlassOrb mode={mood} outputLevel={outputLevel} inputLevel={inputLevel} simulateVoice />
      </button>
      {hasBox && (
        <div ref={box} className="osmo-floating-box osmo-scroll" data-variant={variant} data-shape={oneLine && variant !== "approval" ? "pill" : "block"} data-placed={placement.placed > 0 || undefined}>
          {variant === "approval" && asking !== undefined ? (
            <NeedsYou key={asking.requestId} ask={asking} onAnswer={onAnswer} onExpand={onExpand} />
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

const QUICK_CHOICES = 3;

function NeedsYou({ ask, onAnswer, onExpand }: { ask: InputRequested; onAnswer: AnswerInput; onExpand: () => void }) {
  const [failed, setFailed] = useState(false);
  const answer = (reply: InputReply) => void onAnswer(ask.requestId, reply).catch(() => setFailed(true));
  const quick = ask.kind !== "secret" && ask.choices.length > 0 && ask.choices.length <= QUICK_CHOICES;
  return (
    <div className="osmo-needs-you" role="group" aria-label="Needs you">
      <span className="osmo-needs-you-label">
        <span className="osmo-needs-you-dot" aria-hidden />
        {ask.kind === "approval" ? "Needs you" : NEEDS[ask.kind]}
      </span>
      <span className="osmo-needs-you-text">{failed ? "That did not go through. Open Osmo to answer." : ask.prompt}</span>
      <span className="osmo-needs-you-actions">
        {ask.kind === "approval" ? (
          <>
            <Button size="sm" onClick={() => answer({ approved: true })}>
              Approve
            </Button>
            <Button size="sm" variant="outline" onClick={() => answer({ approved: false })}>
              Deny
            </Button>
          </>
        ) : quick ? (
          ask.choices.map((choice) => (
            <Button key={choice} size="sm" variant="outline" onClick={() => answer({ answer: choice })}>
              {choice}
            </Button>
          ))
        ) : (
          <Button size="sm" onClick={onExpand}>
            Open Osmo
          </Button>
        )}
      </span>
    </div>
  );
}
