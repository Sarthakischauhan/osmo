import type { OrbMode } from "./orbVisual";

export type CaptionStepStatus = "active" | "done" | "failed" | "waiting";

export interface CaptionStep {
  key: string;
  label: string;
  status: CaptionStepStatus;
  kind?: "tool" | "run" | "widget" | "approval" | "thinking";
}

export interface LiveCaption {
  key: string;
  question: string;
  pending: boolean;
  steps: CaptionStep[];
  answer: string;
}

export type CaptionPhase = "transcribing" | "thinking" | "working" | "waiting" | "answering" | "done";

export const CAPTION_STEPS = 4;
export const CAPTION_ANSWER_CHARS = 120;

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

export function captionWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

export function answerTail(text: string, max: number = CAPTION_ANSWER_CHARS): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(line.length - max);
  const space = cut.indexOf(" ");
  return `…${space === -1 || space > 24 ? cut : cut.slice(space + 1)}`;
}
