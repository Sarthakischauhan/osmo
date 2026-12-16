import type { CSSProperties } from "react";
import { type CaptionStepStatus, type LiveCaption, PHASE_LABEL, captionPhase, captionWords } from "./captionModel";
import type { OrbMode } from "./orbVisual";

/** Words after this many appear together, so a long question never takes seconds to read in. */
const STAGGERED_WORDS = 28;

function StepMark({ status }: { status: CaptionStepStatus }) {
  if (status === "active") {
    return (
      <svg className="orb-live-mark" data-status={status} viewBox="0 0 12 12" aria-hidden>
        <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" opacity=".25" />
        <path d="M6 1.5a4.5 4.5 0 0 1 4.5 4.5" fill="none" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (status === "done") {
    return (
      <svg className="orb-live-mark" data-status={status} viewBox="0 0 12 12" aria-hidden>
        <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === "failed") {
    return (
      <svg className="orb-live-mark" data-status={status} viewBox="0 0 12 12" aria-hidden>
        <path d="m3 3 6 6M9 3 3 9" fill="none" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="orb-live-mark" data-status={status} viewBox="0 0 12 12" aria-hidden>
      <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />
      <circle cx="6" cy="6" r="1.5" stroke="none" />
    </svg>
  );
}

const STATUS_TEXT: Record<CaptionStepStatus, string> = { active: "in progress", done: "done", failed: "did not finish", waiting: "waiting for you" };

export interface LiveCaptionProps {
  caption: LiveCaption;
  /** The orb's mode, for the headline. */
  mode: OrbMode;
}

/**
 * The caption beside the floating orb: a headline for where the turn is, the user's question read in word by word as
 * its transcript lands, the steps Osmo takes as they start and finish, and the tail of what it is saying. It draws
 * only what it is given.
 */
export function LiveCaptionView({ caption, mode }: LiveCaptionProps) {
  const phase = captionPhase(caption, mode);
  const words = captionWords(caption.question);
  return (
    <section className="orb-live" data-phase={phase} aria-label="What Osmo heard and is doing">
      <p className="orb-live-phase">
        <span className="orb-live-pulse" aria-hidden />
        <span aria-live="polite">{PHASE_LABEL[phase]}</span>
      </p>
      {words.length === 0 ? (
        <p className="orb-live-question" data-pending>
          <span className="orb-live-dots" role="status" aria-label="Transcribing what you said">
            <i />
            <i />
            <i />
          </span>
        </p>
      ) : (
        // Keyed by the utterance and its text: the final transcript replaces any partial one and reads in afresh.
        <p key={`${caption.key}:${caption.question}`} className="orb-live-question" data-pending={caption.pending || undefined}>
          {words.map((word, i) => (
            <span key={i} className="orb-live-word" style={{ "--i": Math.min(i, STAGGERED_WORDS) } as CSSProperties}>
              {word}{" "}
            </span>
          ))}
        </p>
      )}
      {caption.steps.length > 0 && (
        <ol className="orb-live-steps" aria-label="Steps">
          {caption.steps.map((step) => (
            <li key={step.key} className="orb-live-step" data-status={step.status}>
              <StepMark status={step.status} />
              <span className="orb-live-step-label">{step.label}</span>
              <span className="orb-live-sr">, {STATUS_TEXT[step.status]}</span>
            </li>
          ))}
        </ol>
      )}
      {caption.answer !== "" && (
        <p key={caption.key} className="orb-live-answer">
          {caption.answer}
        </p>
      )}
    </section>
  );
}
