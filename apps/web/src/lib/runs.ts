import { type AgentPlanStep, type AgentRunStatus, type ServerEvent, agentPlanStepSchema } from "@osmo/osmo-composer";
import { z } from "zod";
import { type AgentRun, agentRunSchema } from "./threads";

/** Background agent runs (Symphony, via `run_agent`) as the home screen's Running list shows them. */
export interface RunView {
  runId: string;
  /** The thread that started it; known once `GET /api/runs` lists it. */
  threadId: string | undefined;
  task: string;
  status: AgentRunStatus;
  /** The latest step the agent started (its tool activity), if any. */
  phase: string | undefined;
  /** Streamed reasoning tokens from the agent model, if any. */
  reasoning?: string;
  /** How many steps it has started so far. */
  steps: number;
  result: string | undefined;
  startedAt: number;
  /** When it finished (completed, failed or cancelled), ms. */
  endedAt: number | undefined;
  approvalId: string | undefined;
  /** The steps the agent showed with `update_plan`, if any. */
  plan?: AgentPlanStep[];
  /** The question it waits on the user for (`ask_user`), if any. */
  question?: RunQuestion;
}

export interface RunQuestion {
  requestId: string;
  question: string;
  choices: string[];
  /** "handoff" when the task waits for the user to do a step in the browser (a site's bot check, a sign-in). */
  kind?: "question" | "handoff";
}

export type Runs = Record<string, RunView>;

/** Completed runs stay in Running this long before they move to Recent. */
export const COMPLETED_LINGER_MS = 120_000;

const FINISHED: ReadonlySet<AgentRunStatus> = new Set(["completed", "failed", "cancelled"]);

export type ApprovalRequest = Extract<ServerEvent, { type: "approval.request" }>;

const approvalRequestSchema = z.object({
  type: z.literal("approval.request"),
  approvalId: z.string(),
  runId: z.string(),
  tool: z.string(),
  summary: z.string(),
  arguments: z.string(),
  digest: z.string().optional(),
});
const runQuestionSchema = z.object({
  runId: z.string(),
  requestId: z.string(),
  question: z.string(),
  choices: z.array(z.string()).default([]),
  kind: z.enum(["question", "handoff"]).default("question"),
});
export const runListSchema = z.object({
  runs: z.array(agentRunSchema),
  approvals: z.array(approvalRequestSchema),
  phases: z.record(z.string()).default({}),
  // Older servers send neither.
  questions: z.array(runQuestionSchema).default([]),
  plans: z.record(z.array(agentPlanStepSchema)).default({}),
});
export type RunList = z.infer<typeof runListSchema>;

/** Every thread's live runs, and those finished since `since` (ms), from `GET /api/runs`. */
export async function fetchRuns(since: number, fetcher: typeof fetch = fetch): Promise<RunList> {
  const response = await fetcher(`/api/runs?since=${since / 1000}`);
  if (!response.ok) throw new Error(`GET /api/runs answered ${response.status}`);
  return runListSchema.parse(await response.json());
}

/** Start a background task on an existing thread. */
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

/** Stop a background task. */
export async function stopTask(runId: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  if (!response.ok) throw new Error("Could not stop task.");
}

/** Send a running task a note: it reads it at its next step (a correction, a detail, a new constraint). */
export async function sendNote(runId: string, text: string, fetcher: typeof fetch = fetch): Promise<void> {
  await postText(`/api/runs/${encodeURIComponent(runId)}/message`, text, "That task is not running any more.", fetcher);
}

/** Answer the question a task asked. */
export async function replyToRun(runId: string, text: string, fetcher: typeof fetch = fetch): Promise<void> {
  await postText(`/api/runs/${encodeURIComponent(runId)}/reply`, text, "That question was already answered.", fetcher);
}

async function postText(url: string, text: string, gone: string, fetcher: typeof fetch): Promise<void> {
  const response = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  if (response.status === 409) throw new Error(gone);
  if (!response.ok) throw new Error(`Could not send it (${response.status}).`);
}

/** The server's list folded into what the socket's events built (which know the step count). */
export function mergeListed(runs: Runs, listed: Pick<RunList, "runs" | "approvals"> & Partial<Pick<RunList, "questions" | "plans">>): Runs {
  const asking = new Map(listed.approvals.map((approval) => [approval.runId, approval.approvalId]));
  const questions = new Map((listed.questions ?? []).map((question) => [question.runId, question]));
  const next: Runs = { ...runs };
  for (const run of listed.runs) {
    const view = listedView(runs[run.runId], run, asking.get(run.runId));
    const plan = listed.plans?.[run.runId] ?? view.plan;
    const question = questions.get(run.runId);
    next[run.runId] = {
      ...view,
      ...(plan ? { plan } : {}),
      ...(question ? { question: { requestId: question.requestId, question: question.question, choices: question.choices, kind: question.kind } } : {}),
    };
  }
  return next;
}

function listedView(previous: RunView | undefined, run: AgentRun, approvalId: string | undefined): RunView {
  return {
    runId: run.runId,
    threadId: run.threadId,
    task: run.task,
    status: run.status,
    phase: previous?.phase,
    reasoning: previous?.reasoning,
    steps: previous?.steps ?? 0,
    result: run.result ?? previous?.result,
    startedAt: run.createdAt * 1000,
    endedAt: FINISHED.has(run.status) ? run.updatedAt * 1000 : undefined,
    approvalId,
    ...(previous?.plan ? { plan: previous.plan } : {}),
  };
}

export function reduceRuns(runs: Runs, event: ServerEvent, now: number): Runs {
  switch (event.type) {
    case "agent.update": {
      const previous = runs[event.runId];
      const phase = event.phase ?? undefined;
      const reasoning = event.reasoning ? (previous?.reasoning ?? "") + event.reasoning : previous?.reasoning;
      // The server reports each tool the agent starts as a running update with its phase.
      const newStep = phase !== undefined && event.status === "running";
      const next: RunView = {
        runId: event.runId,
        threadId: previous?.threadId,
        task: event.task,
        status: event.status,
        phase: phase ?? previous?.phase,
        ...(reasoning ? { reasoning } : {}),
        steps: (previous?.steps ?? 0) + (newStep ? 1 : 0),
        result: event.result ?? previous?.result,
        startedAt: previous?.startedAt ?? now,
        endedAt: FINISHED.has(event.status) ? (previous?.endedAt ?? now) : undefined,
        approvalId: event.status === "waiting_approval" ? previous?.approvalId : undefined,
        ...(previous?.plan ? { plan: previous.plan } : {}),
        // A finished run asks nothing any more.
        ...(previous?.question && !FINISHED.has(event.status) ? { question: previous.question } : {}),
      };
      return { ...runs, [event.runId]: next };
    }
    case "approval.request": {
      const run = runs[event.runId];
      return run ? { ...runs, [event.runId]: { ...run, status: "waiting_approval", approvalId: event.approvalId } } : runs;
    }
    case "approval.resolved": {
      const run = runs[event.runId];
      return run?.approvalId === event.approvalId ? { ...runs, [event.runId]: { ...run, approvalId: undefined } } : runs;
    }
    case "agent.plan": {
      const run = runs[event.runId];
      return run ? { ...runs, [event.runId]: { ...run, plan: event.steps } } : runs;
    }
    case "agent.question": {
      const run = runs[event.runId];
      const question = { requestId: event.requestId, question: event.question, choices: event.choices, kind: event.kind };
      return run ? { ...runs, [event.runId]: { ...run, question } } : runs;
    }
    case "agent.answered": {
      const run = runs[event.runId];
      if (run?.question?.requestId !== event.requestId) return runs;
      const { question: _answered, ...rest } = run;
      return { ...runs, [event.runId]: rest };
    }
    default:
      return runs;
  }
}

/** The Running list: live runs, failures, and completed runs for two minutes after they finish. */
export function visibleRuns(runs: Runs, now: number): RunView[] {
  return Object.values(runs)
    .filter((run) => {
      if (run.status === "cancelled") return false;
      if (run.status === "completed") return run.endedAt !== undefined && now - run.endedAt < COMPLETED_LINGER_MS;
      return true;
    })
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** mm:ss since `from` (to `to`). */
export function elapsed(from: number, to: number): string {
  const seconds = Math.max(0, Math.floor((to - from) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export async function decideApproval(approvalId: string, approved: boolean, fetcher: typeof fetch = fetch): Promise<boolean> {
  const response = await fetcher(`/api/approvals/${encodeURIComponent(approvalId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved }),
  });
  return response.ok;
}
