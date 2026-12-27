/**
 * Background runs as the screens list them: the server's list, kept current by the event stream.
 *
 * What a run is waiting for (`waits`) comes from the same events for every kind of wait: an approval, a question, a step
 * in the browser or a secret.
 */
import { type AgentPlanStep, type AgentRunStatus, type InputRequested, type StreamItem, agentPlanStepSchema, inputRequestedSchema } from "@osmo/composer";
import { z } from "zod";
import { type AgentRun, agentRunSchema } from "./threads";

export interface RunView {
  runId: string;
  threadId: string;
  task: string;
  status: AgentRunStatus;
  phase: string | undefined;
  reasoning?: string;
  steps: number;
  result: string | undefined;
  startedAt: number;
  endedAt: number | undefined;
  waits: readonly InputRequested[];
  plan?: AgentPlanStep[];
}

export type Runs = Record<string, RunView>;

export const COMPLETED_LINGER_MS = 120_000;

const FINISHED: ReadonlySet<AgentRunStatus> = new Set(["completed", "failed", "cancelled"]);

export const isLive = (run: { status: AgentRunStatus }): boolean => !FINISHED.has(run.status);

export const runListSchema = z.object({
  cursor: z.number().int(),
  runs: z.array(agentRunSchema),
  phases: z.record(z.string()).default({}),
  inputs: z.array(inputRequestedSchema).default([]),
  plans: z.record(z.array(agentPlanStepSchema)).default({}),
});
export type RunList = z.infer<typeof runListSchema>;

export async function fetchRuns(since: number, fetcher: typeof fetch = fetch): Promise<RunList> {
  const response = await fetcher(`/api/runs?since=${since / 1000}`);
  if (!response.ok) throw new Error(`GET /api/runs answered ${response.status}`);
  return runListSchema.parse(await response.json());
}

export function runsFrom(listed: RunList): Runs {
  return Object.fromEntries(
    listed.runs.map((run): [string, RunView] => {
      const plan = listed.plans[run.runId];
      const view: RunView = {
        runId: run.runId,
        threadId: run.threadId,
        task: run.task,
        status: run.status,
        phase: listed.phases[run.runId],
        steps: 0,
        result: run.result ?? undefined,
        startedAt: run.createdAt * 1000,
        endedAt: FINISHED.has(run.status) ? run.updatedAt * 1000 : undefined,
        waits: listed.inputs.filter((ask) => ask.runId === run.runId),
        ...(plan ? { plan } : {}),
      };
      return [run.runId, view];
    }),
  );
}

export async function startTask(threadId: string, task: string, fetcher: typeof fetch = fetch): Promise<AgentRun> {
  const response = await fetcher("/api/runs/start/task", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threadId, task }),
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const detail = z.object({ detail: z.string() }).safeParse(body);
    throw new Error(detail.success ? detail.data.detail : `Could not start task (${response.status}).`);
  }
  return agentRunSchema.parse(await response.json());
}

export async function stopTask(runId: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  if (!response.ok) throw new Error("Could not stop task.");
}

export async function sendNote(runId: string, text: string, delivery: "steer" | "queue" = "steer", fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/runs/${encodeURIComponent(runId)}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, delivery }),
  });
  if (response.status === 409) throw new Error("That task is not running any more.");
  if (!response.ok) throw new Error(`Could not send it (${response.status}).`);
}

export function reduceRuns(runs: Runs, { event, threadId, at }: StreamItem): Runs {
  const change = (runId: string, patch: (run: RunView) => Partial<RunView>): Runs => {
    const run = runs[runId];
    return run ? { ...runs, [runId]: { ...run, ...patch(run) } } : runs;
  };
  switch (event.type) {
    case "agent.update": {
      const previous = runs[event.runId];
      const phase = event.phase ?? undefined;
      const reasoning = event.reasoning ? (previous?.reasoning ?? "") + event.reasoning : previous?.reasoning;
      const ended = FINISHED.has(event.status);
      const next: RunView = {
        runId: event.runId,
        threadId,
        task: event.task,
        status: event.status,
        phase: phase ?? previous?.phase,
        ...(reasoning ? { reasoning } : {}),
        steps: (previous?.steps ?? 0) + (phase !== undefined && event.status === "running" ? 1 : 0),
        result: event.result ?? previous?.result,
        startedAt: previous?.startedAt ?? at * 1000,
        endedAt: ended ? (previous?.endedAt ?? at * 1000) : undefined,
        waits: ended ? [] : (previous?.waits ?? []),
        ...(previous?.plan ? { plan: previous.plan } : {}),
      };
      return { ...runs, [event.runId]: next };
    }
    case "input.requested":
      return change(event.runId, (run) => ({ waits: [...run.waits.filter((ask) => ask.requestId !== event.requestId), event] }));
    case "input.resolved":
      return change(event.runId, (run) => ({ waits: run.waits.filter((ask) => ask.requestId !== event.requestId) }));
    case "agent.plan":
      return change(event.runId, () => ({ plan: event.steps }));
    default:
      return runs;
  }
}

export function visibleRuns(runs: Runs, now: number): RunView[] {
  return Object.values(runs)
    .filter((run) => {
      if (run.status === "cancelled") return false;
      if (run.status === "completed") return run.endedAt !== undefined && now - run.endedAt < COMPLETED_LINGER_MS;
      return true;
    })
    .sort((a, b) => a.startedAt - b.startedAt);
}

export function elapsed(from: number, to: number): string {
  const seconds = Math.max(0, Math.floor((to - from) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
