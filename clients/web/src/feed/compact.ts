import type { AgentRunStatus } from "@osmo/composer";
import { type ApprovalTurn, type Turn } from "./feed";
import { COMPLETED_LINGER_MS, type RunView, type Runs } from "../lib/runs";

export type DecideApproval = (approvalId: string, runId: string, approved: boolean) => Promise<void>;

export interface AgentSummary {
  runId: string;
  task: string;
  status: AgentRunStatus;
  detail: string | undefined;
  approval: ApprovalTurn | undefined;
  reasoning?: string;
}

export interface AgentActivity {
  cards: AgentSummary[];
  running: number;
  needingApproval: number;
  elsewhere: number;
}

const PRIORITY: Record<AgentRunStatus, number> = { waiting_approval: 0, running: 1, failed: 2, completed: 3, cancelled: 4 };
const LIVE: ReadonlySet<AgentRunStatus> = new Set(["running", "waiting_approval"]);

function shown(run: RunView, now: number): boolean {
  if (run.status === "completed" || run.status === "cancelled") return run.endedAt !== undefined && now - run.endedAt < COMPLETED_LINGER_MS;
  return true;
}

function detail(run: RunView): string | undefined {
  if (run.status === "completed" || run.status === "failed") return run.result ?? run.phase;
  if (run.status === "cancelled") return "Cancelled";
  return run.phase;
}

export function agentActivity(runs: Runs, turns: readonly Turn[], threadId: string | undefined, now: number): AgentActivity {
  const asking = new Map<string, ApprovalTurn>();
  for (const turn of turns) if (turn.role === "approval" && turn.resolved === undefined) asking.set(turn.runId, turn);
  const all = Object.values(runs);
  const own = threadId === undefined ? all : all.filter((run) => run.threadId === undefined || run.threadId === threadId);
  const cards = own
    .filter((run) => shown(run, now))
    .sort((a, b) => PRIORITY[a.status] - PRIORITY[b.status] || a.startedAt - b.startedAt)
    .map((run) => ({ runId: run.runId, task: run.task, status: run.status, detail: detail(run), reasoning: run.reasoning, approval: run.status === "waiting_approval" ? asking.get(run.runId) : undefined }));
  return {
    cards,
    running: own.filter((run) => LIVE.has(run.status)).length,
    needingApproval: own.filter((run) => run.status === "waiting_approval").length,
    elsewhere: all.filter((run) => !own.includes(run) && LIVE.has(run.status)).length,
  };
}
