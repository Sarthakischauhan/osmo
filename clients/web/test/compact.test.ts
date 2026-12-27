import type { AgentRunStatus, StreamEvent } from "@osmo/composer";
import { describe, expect, it } from "vitest";
import { agentActivity } from "../src/feed/compact";
import { COMPLETED_LINGER_MS } from "../src/lib/runs";
import { ask, runsOf, turnsOf } from "./support/stream";

const update = (runId: string, status: AgentRunStatus, phase?: string, result?: string): StreamEvent => ({ type: "agent.update", runId, task: `task ${runId}`, status, phase, result });

describe("compact agent activity", () => {
  it("puts a run waiting for the user first, then working runs, with what to answer", () => {
    const events = [update("r1", "running", "Reading"), update("r2", "running", "Clicking"), update("r2", "waiting", "Clicking"), ask("approval", { runId: "r2" })];
    const activity = agentActivity(runsOf(events), turnsOf(events), "t1", 5000);
    expect(activity.cards.map((card) => [card.runId, card.status])).toEqual([["r2", "waiting"], ["r1", "running"]]);
    expect(activity.waiting?.requestId).toBe("in-1");
    expect(activity.cards[1]?.detail).toBe("Reading");
    expect(activity).toMatchObject({ running: 2, elsewhere: 0 });
  });

  it("shows results, errors and cancellations, and drops finished runs after the usual two minutes", () => {
    const runs = runsOf([update("r1", "completed", undefined, "Found 3 shoes"), update("r2", "failed", undefined, "Site unreachable"), update("r3", "cancelled")]);
    const soon = agentActivity(runs, [], undefined, 2500);
    expect(soon.cards.map((card) => [card.runId, card.detail])).toEqual([["r2", "Site unreachable"], ["r1", "Found 3 shoes"], ["r3", "Cancelled"]]);
    const later = agentActivity(runs, [], undefined, 3000 + COMPLETED_LINGER_MS);
    expect(later.cards.map((card) => card.runId)).toEqual(["r2"]);
  });

  it("keeps this thread's runs as cards and counts the other threads' working runs", () => {
    const events = [update("r1", "running", "Reading"), update("r2", "running", "Reading"), update("r3", "completed", undefined, "done")];
    const runs = runsOf(events, { r1: "t1", r2: "t2", r3: "t2" });
    expect(agentActivity(runs, [], "t1", 5000)).toMatchObject({ cards: [{ runId: "r1" }], running: 1, elsewhere: 1 });
  });

  it("with no thread open, shows every thread's runs as cards", () => {
    const runs = runsOf([update("r1", "running", "Reading"), update("r2", "waiting", "Clicking")], { r1: "t1", r2: "t2" });
    expect(agentActivity(runs, [], undefined, 5000)).toMatchObject({ cards: [{ runId: "r2" }, { runId: "r1" }], running: 2, elsewhere: 0 });
  });

  it("asks for what this conversation waits for first, Osmo's own questions included, then for another's", () => {
    const own = ask("approval", { requestId: "own", runId: "voice", prompt: "Adding to groceries.md" });
    const other = [update("r2", "waiting"), ask("question", { requestId: "other", runId: "r2" })];
    const runs = runsOf(other, { r2: "t2" });
    expect(agentActivity(runs, turnsOf([own]), "t1", 5000).waiting?.requestId).toBe("own");
    const answered: StreamEvent = { type: "input.resolved", requestId: "own", runId: "voice", kind: "approval", outcome: "approved" };
    expect(agentActivity(runs, turnsOf([own, answered]), "t1", 5000).waiting?.requestId).toBe("other");
    expect(agentActivity({}, turnsOf([own, answered]), "t1", 5000).waiting).toBeUndefined();
  });
});
