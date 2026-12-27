/**
 * Background work in brief, for the orb: this conversation's runs, what is waiting for the user, and how much goes on elsewhere.
 * The oldest wait asked in this conversation comes first, then one asked by a run in another.
 */
import type { AgentRunStatus, InputRequested } from "@osmo/composer";
import type { Turn } from "./feed";
import { COMPLETED_LINGER_MS, type RunView, type Runs, isLive } from "../lib/runs";

export interface AgentSummary {
  runId: string;
  task: string;
  status: AgentRunStatus;
  detail: string | undefined;
  reasoning?: string | undefined;
}

export interface AgentActivity {
  cards: AgentSummary[];
  waiting: InputRequested | undefined;
  running: number;
  elsewhere: number;
}

const PRIORITY: Record<AgentRunStatus, number> = { waiting: 0, running: 1, failed: 2, completed: 3, cancelled: 4 };

function shown(run: RunView, now: number): boolean {
  if (run.status === "completed" || run.status === "cancelled") return run.endedAt !== undefined && now - run.endedAt < COMPLETED_LINGER_MS;
  return true;
}

function detail(run: RunView): string | undefined {
  if (run.status === "completed" || run.status === "failed") return run.result ?? run.phase;
  if (run.status === "cancelled") return "Cancelled";
  return run.phase;
}

export function waitingFor(runs: Runs, turns: readonly Turn[]): InputRequested | undefined {
  for (const turn of turns) if (turn.role === "input" && turn.resolved === undefined) return turn.ask;
  return Object.values(runs).sort((a, b) => a.startedAt - b.startedAt).flatMap((run) => run.waits)[0];
}

export function agentActivity(runs: Runs, turns: readonly Turn[], threadId: string | undefined, now: number): AgentActivity {
  const all = Object.values(runs);
  const own = threadId === undefined ? all : all.filter((run) => run.threadId === threadId);
  const cards = own
    .filter((run) => shown(run, now))
    .sort((a, b) => PRIORITY[a.status] - PRIORITY[b.status] || a.startedAt - b.startedAt)
    .map((run) => ({ runId: run.runId, task: run.task, status: run.status, detail: detail(run), reasoning: run.reasoning }));
  return {
    cards,
    waiting: waitingFor(runs, turns),
    running: own.filter(isLive).length,
    elsewhere: all.filter((run) => !own.includes(run) && isLive(run)).length,
  };
}
