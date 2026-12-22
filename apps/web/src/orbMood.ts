import type { OrbMode, OrbMood } from "@osmo/osmo-composer";
import type { Runs } from "./lib/runs";

/** How long the orb stays happy after a task finishes, and upset after one fails or the call errors. */
export const HAPPY_MS = 2600;
export const UPSET_MS = 3500;
/** After this long with no call and no task, the orb dozes. */
export const SLEEP_AFTER_MS = 10 * 60_000;

export interface MoodInputs {
  /** The session's state, as the orb has always shown it. */
  mode: OrbMode;
  /** Every thread's background runs, as the orb window polls them. */
  runs: Runs;
  /** A run waits for the user's Approve / Deny. */
  waiting: boolean;
  /** When the session last reported an error, ms. */
  errorAt: number | undefined;
  /** When there was last a call or a running task, ms. */
  lastActive: number;
  now: number;
}

/**
 * The floating orb's mood. A live turn shows as it always has (connecting, thinking, speaking, a pending choice); then a
 * waiting approval; then how the background work just went (a failure, a finish); then work still running; then
 * listening; and after a long quiet, sleep.
 */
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

/** The orb's tooltip: what it is doing, in a few words, and what a click does. */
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
