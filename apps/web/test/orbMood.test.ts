import { describe, expect, it } from "vitest";
import type { RunView, Runs } from "../src/lib/runs";
import { HAPPY_MS, SLEEP_AFTER_MS, UPSET_MS, moodLine, orbMood } from "../src/orb/orbMood";

const NOW = 1_000_000_000;
const run = (runId: string, status: RunView["status"], endedAt?: number): RunView => ({
  runId,
  threadId: undefined,
  task: "Find flights",
  status,
  phase: undefined,
  steps: 1,
  result: undefined,
  startedAt: NOW - 60_000,
  endedAt,
  approvalId: undefined,
});
const runs = (...list: RunView[]): Runs => Object.fromEntries(list.map((r) => [r.runId, r]));
const base = { mode: "idle" as const, runs: {}, waiting: false, errorAt: undefined, lastActive: NOW, now: NOW };

describe("the floating orb's mood", () => {
  it("shows a live turn as it always has, whatever the background work is doing", () => {
    for (const mode of ["connecting", "speaking", "thinking", "awaiting"] as const) {
      expect(orbMood({ ...base, mode, waiting: true, runs: runs(run("r1", "running")) })).toBe(mode);
    }
  });

  it("asks for attention while an approval waits, even mid-call", () => {
    expect(orbMood({ ...base, mode: "listening", waiting: true })).toBe("attention");
  });

  it("hops when a task finishes, then goes back to what it was doing", () => {
    expect(orbMood({ ...base, runs: runs(run("r1", "completed", NOW - 500)) })).toBe("happy");
    expect(orbMood({ ...base, runs: runs(run("r1", "completed", NOW - HAPPY_MS)) })).toBe("idle");
  });

  it("is upset after a failed task or a call error, for a moment", () => {
    expect(orbMood({ ...base, runs: runs(run("r1", "failed", NOW - 200)) })).toBe("error");
    expect(orbMood({ ...base, errorAt: NOW - 100 })).toBe("error");
    expect(orbMood({ ...base, errorAt: NOW - UPSET_MS })).toBe("idle");
  });

  it("takes the newest finish: a success after a failure is happy", () => {
    expect(orbMood({ ...base, runs: runs(run("r1", "failed", NOW - 900), run("r2", "completed", NOW - 100)) })).toBe("happy");
  });

  it("works while a background task runs, over listening", () => {
    expect(orbMood({ ...base, runs: runs(run("r1", "running")) })).toBe("working");
    expect(orbMood({ ...base, mode: "listening", runs: runs(run("r1", "running")) })).toBe("working");
    expect(orbMood({ ...base, mode: "listening" })).toBe("listening");
  });

  it("dozes after a long quiet with no call", () => {
    expect(orbMood({ ...base, lastActive: NOW - SLEEP_AFTER_MS - 1 })).toBe("sleepy");
    expect(orbMood({ ...base, lastActive: NOW - 60_000 })).toBe("idle");
  });

  it("says what it is doing in its tooltip", () => {
    expect(moodLine("working", 1)).toBe("Working on a task in the background");
    expect(moodLine("working", 3)).toBe("Working on 3 tasks in the background");
    expect(moodLine("attention", 0)).toBe("A task needs your OK");
  });
});
