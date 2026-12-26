import type { OrbMode, OrbMood } from "@osmo/composer";
import type { Runs } from "../lib/runs";

export const HAPPY_MS = 2600;
export const UPSET_MS = 3500;
export const SLEEP_AFTER_MS = 10 * 60_000;

export interface MoodInputs {
  mode: OrbMode;
  runs: Runs;
  waiting: boolean;
  errorAt: number | undefined;
  lastActive: number;
  now: number;
}

export function orbMood({ mode, runs, waiting, errorAt, lastActive, now }: MoodInputs): OrbMood {
  if (mode === "connecting" || mode === "speaking" || mode === "thinking" || mode === "awaiting") return mode;
  if (waiting) return "attention";
  const all = Object.values(runs);
  const ended = all.reduce<(typeof all)[number] | undefined>((newest, run) => (run.endedAt !== undefined && (newest?.endedAt ?? -Infinity) < run.endedAt ? run : newest), undefined);
  const since = ended?.endedAt === undefined ? Infinity : now - ended.endedAt;
  if ((errorAt !== undefined && now - errorAt < UPSET_MS) || (ended?.status === "failed" && since < UPSET_MS)) return "error";
  if (ended?.status === "completed" && since < HAPPY_MS) return "happy";
  if (all.some((run) => run.status === "running")) return "working";
  if (mode === "listening") return "listening";
  if (now - lastActive > SLEEP_AFTER_MS) return "sleepy";
  return mode;
}

export function moodLine(mood: OrbMood, running: number): string {
  switch (mood) {
    case "connecting":
      return "Connecting…";
    case "listening":
      return "Listening";
    case "thinking":
      return "Thinking";
    case "speaking":
      return "Speaking · click to interrupt";
    case "awaiting":
      return "Waiting for your choice";
    case "attention":
      return "A task needs your OK";
    case "working":
      return running === 1 ? "Working on a task in the background" : `Working on ${running} tasks in the background`;
    case "happy":
      return "A task finished";
    case "error":
      return "Something went wrong · open Osmo for details";
    case "sleepy":
      return "Resting · click to talk";
    case "idle":
      return "Click to talk · double-click to open Osmo";
  }
}
