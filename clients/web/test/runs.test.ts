import type { AgentRunStatus, StreamEvent } from "@osmo/composer";
import { describe, expect, it, vi } from "vitest";
import { COMPLETED_LINGER_MS, elapsed, fetchRuns, reduceRuns, runsFrom, sendNote, startTask, stopTask, visibleRuns } from "../src/lib/runs";
import { ask, item, runsOf } from "./support/stream";

const update = (status: AgentRunStatus, phase?: string): StreamEvent => ({ type: "agent.update", runId: "r1", task: "draw a cat", status, phase });

describe("agent runs", () => {
  it("counts each tool the agent starts as a step and keeps what it waits for until that ends", () => {
    const runs = runsOf([
      update("running", "Searching the web"),
      update("running", "Searching the web"),
      update("running", "Drawing a picture"),
      update("waiting", "Drawing a picture"),
      ask("approval"),
      ask("question", { requestId: "in-2" }),
    ]);
    expect(runs.r1).toMatchObject({ steps: 3, status: "waiting", threadId: "t1", startedAt: 0, waits: [{ requestId: "in-1" }, { requestId: "in-2" }] });
    const resolved = reduceRuns(runs, item({ type: "input.resolved", requestId: "in-1", runId: "r1", kind: "approval", outcome: "approved" }));
    expect(resolved.r1?.waits.map((wait) => wait.requestId)).toEqual(["in-2"]);
  });

  it("takes the times from the events, not from when they are read", () => {
    const runs = runsOf([update("running"), update("running", "Reading"), update("completed")]);
    expect(runs.r1).toMatchObject({ startedAt: 0, endedAt: 2000, waits: [] });
  });

  it("keeps a completed run in Running for two minutes", () => {
    const runs = runsOf([update("running", "Thinking"), update("completed")]);
    expect(visibleRuns(runs, 1000 + COMPLETED_LINGER_MS - 1)).toHaveLength(1);
    expect(visibleRuns(runs, 1000 + COMPLETED_LINGER_MS)).toHaveLength(0);
  });

  it("keeps failed runs and drops cancelled ones", () => {
    expect(visibleRuns(runsOf([update("failed")]), 10 ** 9)).toHaveLength(1);
    expect(visibleRuns(runsOf([update("cancelled")]), 0)).toHaveLength(0);
  });

  it("formats elapsed time as mm:ss", () => {
    expect(elapsed(0, 724_000)).toBe("12:04");
  });
});

describe("task requests", () => {
  it("submits and validates a task", async () => {
    const result = await startTask("t1", "Research", async (url, init) => {
      expect(url).toBe("/api/runs/start/task");
      expect(JSON.parse(String(init?.body))).toEqual({ threadId: "t1", task: "Research" });
      return Response.json({ runId: "r1", threadId: "t1", task: "Research", status: "running", createdAt: 1, updatedAt: 1 });
    });
    expect(result.runId).toBe("r1");
  });

  it("surfaces server errors and encodes run IDs when stopping", async () => {
    await expect(startTask("t1", "Research", async () => Response.json({ detail: "No model" }, { status: 400 }))).rejects.toThrow("No model");
    await stopTask("run/1", async (url, init) => {
      expect(url).toBe("/api/runs/run%2F1/stop");
      expect(init?.method).toBe("POST");
      return new Response(null, { status: 204 });
    });
  });
});

describe("notes to a run", () => {
  it("say whether to join the work now or wait until it is done, and when it is too late", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 201 }));
    await sendNote("r 1", "under $100", "queue", fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith("/api/runs/r%201/message", expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "under $100", delivery: "queue" }) }));
    const gone = async () => new Response(null, { status: 409 });
    await expect(sendNote("r1", "x", "steer", gone as unknown as typeof fetch)).rejects.toThrow("That task is not running any more.");
  });
});

describe("the server's run list", () => {
  it("is where the view starts, with each run's phase, plan and waits", async () => {
    const listed = await fetchRuns(120_000, async (url) => {
      expect(url).toBe("/api/runs?since=120");
      return Response.json({
        cursor: 12,
        runs: [
          { runId: "r1", threadId: "t1", task: "draw a cat", status: "waiting", createdAt: 10, updatedAt: 12 },
          { runId: "r2", threadId: "t2", task: "plan", status: "completed", result: "ok", createdAt: 20, updatedAt: 30 },
        ],
        phases: { r1: "Drawing" },
        inputs: [ask("approval")],
        plans: { r1: [{ text: "Draw it", status: "active" }] },
      });
    });
    expect(listed.cursor).toBe(12);
    const runs = runsFrom(listed);
    expect(runs.r1).toMatchObject({ threadId: "t1", status: "waiting", phase: "Drawing", waits: [{ requestId: "in-1" }], plan: [{ text: "Draw it" }], endedAt: undefined });
    expect(runs.r2).toMatchObject({ threadId: "t2", endedAt: 30_000, result: "ok", waits: [] });
  });
});
