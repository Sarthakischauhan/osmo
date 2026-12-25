import type { OrbMode } from "./orbVisual";

/**
 * The live caption beside the floating orb: what the user just asked, word by word, then each thing Osmo does about it
 * as it happens, then the line it is saying. It knows nothing of a feed or a server; the app maps its own events into
 * this shape, so the caption can sit beside any orb.
 */

export type CaptionStepStatus = "active" | "done" | "failed" | "waiting";

export interface CaptionStep {
  /** Stable across updates, so a step that changes status is the same row and only new rows animate in. */
  key: string;
  label: string;
  status: CaptionStepStatus;
  /** What the step is: a tool call, a background run, a widget, an approval, or the model thinking. */
  kind?: "tool" | "run" | "widget" | "approval" | "thinking";
}

export interface LiveCaption {
  /** Which utterance this caption is about; a new key is a new question. */
  key: string;
  /** What the user said; empty while its transcript is still on the way. */
  question: string;
  /** The transcript has not arrived (or is not final) yet. */
  pending: boolean;
  /** The newest steps, oldest first. */
  steps: CaptionStep[];
  /** The end of what Osmo is saying back, or empty. */
  answer: string;
}

export type CaptionPhase = "transcribing" | "thinking" | "working" | "waiting" | "answering" | "done";

/** The most steps the caption lists; older ones scroll off the top. */
export const CAPTION_STEPS = 4;
/** About two lines of the caption's answer at its width. */
export const CAPTION_ANSWER_CHARS = 120;

/** The caption's one-word headline: where the turn is, from the orb's mode and what the caption holds. */
export function captionPhase(caption: LiveCaption, mode: OrbMode): CaptionPhase {
  if (caption.pending && caption.question === "") return "transcribing";
  if (caption.steps.some((step) => step.status === "waiting")) return "waiting";
  if (mode === "speaking") return "answering";
  if (mode === "thinking") return caption.steps.some((step) => step.status === "active") ? "working" : "thinking";
  if (caption.pending) return "transcribing";
  return "done";
}

export const PHASE_LABEL: Record<CaptionPhase, string> = {
  transcribing: "Listening",
  thinking: "Thinking",
  working: "Working",
  waiting: "Needs you",
  answering: "Answering",
  done: "Done",
};

/** The question as words for the reveal, each keeping the space after it so the line wraps as plain text would. */
export function captionWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/** The newest part of a long answer, cut at a word, so the caption follows the voice instead of showing its start. */
export function answerTail(text: string, max: number = CAPTION_ANSWER_CHARS): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(line.length - max);
  const space = cut.indexOf(" ");
  return `…${space === -1 || space > 24 ? cut : cut.slice(space + 1)}`;
}
