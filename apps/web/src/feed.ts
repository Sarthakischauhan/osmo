import { type AgentPlanStep, type AgentRunStatus, BARGE_IN, type ServerEvent } from "@osmo/osmo-composer";
import { isActionableWidget } from "@osmo/osmo-widgets";

/** The canvas feed: what the user said, and each assistant turn's line, tool activity and widgets. */
export interface Activity {
  label: string;
  done: boolean;
}

export interface CanvasWidget {
  id: string;
  type: string;
  props: Record<string, unknown>;
}

/** A background agent run (`run_agent`), shown as a subagent card under the answer that started it. */
export interface RunCard {
  runId: string;
  task: string;
  status: AgentRunStatus;
  /** Each step it started, in order. */
  phases: string[];
  /** Streamed reasoning/thinking tokens from the agent model. */
  reasoning?: string;
  result?: string;
}

/** A background agent's risky step waiting in the feed for Approve / Deny; `resolved` once answered. */
export interface ApprovalTurn {
  role: "approval";
  key: string;
  approvalId: string;
  runId: string;
  tool: string;
  summary: string;
  arguments: string;
  digest?: string;
  resolved?: { approved: boolean; at: number };
}

/** A background agent's question to the user (`ask_user`), answered here, by voice or on Tasks; `answer` once it is. */
export interface QuestionTurn {
  role: "question";
  key: string;
  runId: string;
  requestId: string;
  question: string;
  choices: string[];
  /** "handoff" when the task waits for the user to do a step in the browser. */
  kind?: "question" | "handoff";
  answer?: string;
}

/** A background agent's plan (`update_plan`), kept up to date in place; `live` while its run can still take a note. */
export interface PlanTurn {
  role: "plan";
  key: string;
  runId: string;
  task: string;
  steps: AgentPlanStep[];
  live: boolean;
}

export type Turn =
  | UserTurn
  | {
      role: "assistant";
      key: string;
      text: string;
      itemId?: string;
      reasoning?: string;
      thinking?: boolean;
      thought?: boolean;
      activities: Activity[];
      widgets: CanvasWidget[];
      runs: RunCard[];
    }
  | ApprovalTurn
  | QuestionTurn
  | PlanTurn;

/** `pending` while the utterance's transcript is still on its way. */
export interface UserTurn {
  role: "user";
  key: string;
  text: string;
  itemId?: string;
  pending?: boolean;
}

type AssistantTurn = Extract<Turn, { role: "assistant" }>;

export interface Feed {
  turns: Turn[];
  seq: number;
}

export const emptyFeed: Feed = { turns: [], seq: 0 };

/** The chat shell's title: the first thing said in this conversation, or undefined while it is still empty. */
export function conversationTitle(turns: readonly Turn[]): string | undefined {
  const said = turns.find((turn): turn is UserTurn => turn.role === "user" && turn.text.trim().length > 0);
  if (said === undefined) return undefined;
  const line = said.text.trim().replace(/\s+/g, " ");
  const max = 60;
  const cut = line.length > max && line.slice(0, max).includes(" ") ? line.slice(0, max).replace(/\s+\S*$/, "") : line.slice(0, max);
  return cut.replace(/^[\s.,;:!?-]+|[\s.,;:!?-]+$/g, "") || undefined;
}

function withAssistant(feed: Feed, change: (turn: AssistantTurn) => AssistantTurn): Feed {
  const last = feed.turns[feed.turns.length - 1];
  if (last?.role === "assistant") {
    return { ...feed, turns: [...feed.turns.slice(0, -1), change(last)] };
  }
  const fresh: AssistantTurn = { role: "assistant", key: `a${feed.seq}`, text: "", activities: [], widgets: [], runs: [] };
  return { seq: feed.seq + 1, turns: [...feed.turns, change(fresh)] };
}

function lastAssistantIndex(turns: readonly Turn[]): number {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i]?.role === "assistant") return i;
  return -1;
}

function withRun(feed: Feed, at: number, run: RunCard): Feed {
  const turn = feed.turns[at];
  if (turn?.role !== "assistant") return feed;
  const runs = turn.runs.some((r) => r.runId === run.runId) ? turn.runs.map((r) => (r.runId === run.runId ? run : r)) : [...turn.runs, run];
  return { ...feed, turns: feed.turns.map((existing, i) => (i === at ? { ...turn, runs } : existing)) };
}

/**
 * A run's card stays under the answer that started it: the server reports a run as soon as
 * run_agent starts it, while that answer is still the latest; later updates find the card.
 */
function trackRun(feed: Feed, event: Extract<ServerEvent, { type: "agent.update" }>): Feed {
  const at = feed.turns.findIndex((turn) => turn.role === "assistant" && turn.runs.some((run) => run.runId === event.runId));
  const turn = feed.turns[at];
  const previous = turn?.role === "assistant" ? turn.runs.find((run) => run.runId === event.runId) : undefined;
  const phases = previous?.phases ?? [];
  const reasoning = event.reasoning ? (previous?.reasoning ?? "") + event.reasoning : previous?.reasoning;
  const run: RunCard = {
    runId: event.runId,
    task: event.task,
    status: event.status,
    phases: event.status === "running" && event.phase ? [...phases, event.phase] : phases,
    ...(reasoning ? { reasoning } : {}),
    result: event.result ?? previous?.result,
  };
  if (at !== -1) return withRun(feed, at, run);
  const last = lastAssistantIndex(feed.turns);
  return last === -1 ? withAssistant(feed, (open) => ({ ...open, runs: [run] })) : withRun(feed, last, run);
}

/** The task of a run the feed shows a card for ("" when it has none). */
function runTask(feed: Feed, runId: string): string {
  for (const turn of feed.turns) {
    if (turn.role !== "assistant") continue;
    const run = turn.runs.find((card) => card.runId === runId);
    if (run) return run.task;
  }
  return "";
}

function finishActivities(turn: AssistantTurn): AssistantTurn {
  const next = turn.activities.some((a) => !a.done)
    ? { ...turn, activities: turn.activities.map((a) => ({ ...a, done: true })) }
    : turn;
  return next.thinking ? { ...next, thinking: false, thought: true } : next;
}

interface StoredRun {
  runId: string;
  task: string;
  status: AgentRunStatus;
  result?: string | null;
  createdAt: number;
}

/**
 * A stored thread's conversation as feed turns (agent notices are the voice model's, not shown),
 * each run's card under the first answer to what the user said before it started.
 */
export function feedFromMessages(
  messages: readonly { role: "user" | "assistant" | "agent"; text: string; createdAt?: number }[],
  runs: readonly StoredRun[] = [],
): Feed {
  let feed = emptyFeed;
  const said: number[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      feed = { seq: feed.seq + 1, turns: [...feed.turns, { role: "user", key: `u${feed.seq}`, text: message.text }] };
    } else if (message.role === "assistant") {
      const fresh: AssistantTurn = { role: "assistant", key: `a${feed.seq}`, text: message.text, activities: [], widgets: [], runs: [] };
      feed = { seq: feed.seq + 1, turns: [...feed.turns, fresh] };
    } else {
      continue;
    }
    said.push(message.createdAt ?? 0);
  }
  for (const run of runs) {
    let asked = -1;
    feed.turns.forEach((turn, i) => {
      if (turn.role === "user" && (said[i] ?? 0) <= run.createdAt) asked = i;
    });
    let at = feed.turns.findIndex((turn, i) => i > asked && turn.role === "assistant");
    if (at === -1) at = lastAssistantIndex(feed.turns);
    const card: RunCard = { runId: run.runId, task: run.task, status: run.status, phases: [], result: run.result ?? undefined };
    if (at !== -1) feed = withRun(feed, at, card);
    else {
      // Tasks started from the workbench may not have voice messages to attach to.
      const assistant: AssistantTurn = { role: "assistant", key: `a${feed.seq}`, text: "", activities: [], widgets: [], runs: [card] };
      feed = { seq: feed.seq + 1, turns: [...feed.turns, assistant] };
    }
  }
  return feed;
}

export function reduceFeed(feed: Feed, event: ServerEvent, now: number = Date.now()): Feed {
  switch (event.type) {
    case "approval.request": {
      const turn: ApprovalTurn = {
        role: "approval",
        key: `p${feed.seq}`,
        approvalId: event.approvalId,
        runId: event.runId,
        tool: event.tool,
        summary: event.summary,
        arguments: event.arguments,
        digest: event.digest,
      };
      return { seq: feed.seq + 1, turns: [...feed.turns, turn] };
    }
    case "approval.resolved":
      return {
        ...feed,
        turns: feed.turns.map((turn) =>
          turn.role === "approval" && turn.approvalId === event.approvalId && turn.resolved === undefined
            ? { ...turn, resolved: { approved: event.approved, at: now } }
            : turn,
        ),
      };
    case "agent.update": {
      const tracked = trackRun(feed, event);
      if (event.status === "running" || event.status === "waiting_approval") return tracked;
      // A finished run takes no more notes and asks nothing more.
      return {
        ...tracked,
        turns: tracked.turns.map((turn) =>
          turn.role === "plan" && turn.runId === event.runId && turn.live ? { ...turn, live: false } : turn,
        ),
      };
    }
    case "agent.plan": {
      const at = feed.turns.findIndex((turn) => turn.role === "plan" && turn.runId === event.runId);
      if (at !== -1) {
        return { ...feed, turns: feed.turns.map((turn, i) => (i === at && turn.role === "plan" ? { ...turn, steps: event.steps } : turn)) };
      }
      const task = runTask(feed, event.runId);
      const turn: PlanTurn = { role: "plan", key: `l${feed.seq}`, runId: event.runId, task, steps: event.steps, live: true };
      return { seq: feed.seq + 1, turns: [...feed.turns, turn] };
    }
    case "agent.question": {
      if (feed.turns.some((turn) => turn.role === "question" && turn.requestId === event.requestId)) return feed;
      const turn: QuestionTurn = {
        role: "question",
        key: `q${feed.seq}`,
        runId: event.runId,
        requestId: event.requestId,
        question: event.question,
        choices: event.choices,
        kind: event.kind,
      };
      return { seq: feed.seq + 1, turns: [...feed.turns, turn] };
    }
    case "agent.answered":
      return {
        ...feed,
        turns: feed.turns.map((turn) =>
          turn.role === "question" && turn.requestId === event.requestId ? { ...turn, answer: event.answer } : turn,
        ),
      };
    case "thread":
      // The sidebar shows these.
      return feed;
    case "transcript.delta":
      if (event.role === "user") {
        if (event.itemId !== undefined) return heard(feed, event.itemId, event.text, event.final === true);
        return { seq: feed.seq + 1, turns: [...feed.turns, { role: "user", key: `u${feed.seq}`, text: event.text }] };
      }
      if (event.itemId !== undefined) return answered(feed, event.itemId, event.text, event.final === true, event.reasoning);
      return withAssistant(feed, (turn) => ({
        ...turn,
        text: turn.text + event.text,
        ...(event.reasoning ? { reasoning: (turn.reasoning ?? "") + event.reasoning } : {}),
        ...(turn.thinking && event.text ? { thinking: false, thought: true } : {}),
      }));
    case "widget.render":
      // A thread has one browser: a render of a browser the feed already shows is the server putting it back
      // (this client connected again), so it updates that widget where it is instead of adding another.
      if (event.widget.type === "browser" && hasWidget(feed, event.widget.id)) return updateWidget(feed, event.widget.id, asRecord(event.widget.props));
      return withAssistant(feed, (turn) => ({
        ...finishActivities(turn),
        widgets: [...turn.widgets, { id: event.widget.id, type: event.widget.type, props: asRecord(event.widget.props) }],
      }));
    case "widget.update":
      return updateWidget(feed, event.id, event.patch);
    case "state":
      if (event.state === "thinking") {
        return withAssistant(feed, (turn) => ({ ...turn, thinking: true }));
      }
      // Thinking is a live session state, not a property of just the last message. Clear any
      // stale marker across the feed on every transition out (including barge-in), while only
      // finishing tool activity for ordinary turn-ending states.
      if (event.detail === BARGE_IN) {
        if (!feed.turns.some((turn) => turn.role === "assistant" && turn.thinking)) return feed;
        return { ...feed, turns: feed.turns.map((turn) => turn.role === "assistant" && turn.thinking ? { ...turn, thinking: false, thought: true } : turn) };
      }
      if (event.state === "working" && event.detail) {
        const label = event.detail;
        return withAssistant(feed, (turn) => ({
          ...turn,
          ...(turn.thinking ? { thinking: false, thought: true } : {}),
          activities: [...turn.activities, { label, done: false }],
        }));
      }
      {
        const cleared = feed.turns.map((turn) => turn.role === "assistant" && turn.thinking ? { ...turn, thinking: false, thought: true } : turn);
        // Every non-thinking state ends the live assistant thinking indicator, even if the
        // response has not produced text yet (for example, tool failure followed by listening).
        const last = cleared[cleared.length - 1];
        const updated = last?.role === "assistant" && last.activities.some((a) => !a.done) ? finishActivities(last) : last;
        if (cleared.every((turn, index) => turn === feed.turns[index]) && updated === last) return feed;
        return { ...feed, turns: updated && last?.role === "assistant" ? [...cleared.slice(0, -1), updated] : cleared };
      }
    case "desktop.request":
    case "music.command":
    case "models":
    case "voice.configured":
    case "voice.preview":
    case "voice.error":
    case "usage":
      // Voice picker and usage events; the feed has nothing to show for them.
      return feed;
  }
}

/**
 * An utterance's turn opens (empty, pending) as soon as speech stops, so it sits above the answer
 * even though its transcript usually lands after that answer has started. Deltas append; the
 * final one replaces with the whole transcript, and drops the turn if nothing was said.
 */
function heard(feed: Feed, itemId: string, text: string, final: boolean): Feed {
  const at = feed.turns.findIndex((turn) => turn.role === "user" && turn.itemId === itemId);
  const turn = feed.turns[at];
  if (turn?.role !== "user") {
    if (final && !text) return feed;
    const fresh: UserTurn = { role: "user", key: `u${feed.seq}`, text, itemId, pending: !final };
    return { seq: feed.seq + 1, turns: [...feed.turns, fresh] };
  }
  const full = final ? text : turn.text + text;
  if (final && !full) return { ...feed, turns: feed.turns.filter((_, i) => i !== at) };
  return { ...feed, turns: feed.turns.map((existing, i) => (i === at ? { ...turn, text: full, pending: !final } : existing)) };
}

/**
 * Each answer gets its own bubble, so "let me check" and the result it brings back are two
 * messages. A bubble opened by tool activity before any text is the answer's own.
 */
function answered(feed: Feed, itemId: string, text: string, final: boolean, reasoning?: string): Feed {
  const at = feed.turns.findIndex((turn) => turn.role === "assistant" && turn.itemId === itemId);
  const turn = feed.turns[at];
  if (turn?.role === "assistant") {
    const codeSuffix = final && turn.text.includes("```") && !text.includes("```") ? turn.text.slice(turn.text.indexOf("\n\n```")) : "";
    const full = (final ? text : turn.text + text) + codeSuffix;
    const nextReasoning = reasoning !== undefined ? (final ? reasoning : (turn.reasoning ?? "") + reasoning) : turn.reasoning;
    const doneThinking = Boolean(turn.thinking && (full || final));
    return {
      ...feed,
      turns: feed.turns.map((existing, i) =>
        i === at
          ? {
              ...turn,
              text: full,
              ...(nextReasoning !== undefined ? { reasoning: nextReasoning } : {}),
              ...(doneThinking ? { thinking: false, thought: true } : final ? { thinking: false } : {}),
            }
          : existing,
      ),
    };
  }
  const last = feed.turns[feed.turns.length - 1];
  if (last?.role === "assistant" && last.itemId === undefined && (!last.text || last.text.trimStart().startsWith("```"))) {
    return withAssistant(feed, (open) => ({
      ...open,
      itemId,
      text: open.text ? `${open.text.trimEnd()}\n\n${text}` : text,
      ...(reasoning !== undefined ? { reasoning: (open.reasoning ?? "") + reasoning } : {}),
      ...(open.thinking && (text || final) ? { thinking: false, thought: true } : {}),
    }));
  }
  const fresh: AssistantTurn = {
    role: "assistant",
    key: `a${feed.seq}`,
    text,
    itemId,
    ...(reasoning !== undefined ? { reasoning } : {}),
    activities: [],
    widgets: [],
    runs: [],
  };
  return { seq: feed.seq + 1, turns: [...feed.turns, fresh] };
}

function hasWidget(feed: Feed, id: string): boolean {
  return feed.turns.some((turn) => turn.role === "assistant" && turn.widgets.some((widget) => widget.id === id));
}

/**
 * Patch exactly one widget: the newest one carrying this id. Older widgets stay frozen even if an
 * id were ever reused (for example by a server session started after End), so an update can never
 * reach back and rewrite something already above the current message.
 */
function updateWidget(feed: Feed, id: string, patch: Record<string, unknown>): Feed {
  for (let t = feed.turns.length - 1; t >= 0; t--) {
    const turn = feed.turns[t];
    if (turn?.role !== "assistant") continue;
    let w = -1;
    turn.widgets.forEach((widget, i) => {
      if (widget.id === id) w = i;
    });
    if (w === -1) continue;
    const widgets = turn.widgets.map((widget, i) => (i === w ? { ...widget, props: { ...widget.props, ...patch } } : widget));
    const turns = feed.turns.map((existing, i) => (i === t ? { ...turn, widgets } : existing));
    return { ...feed, turns };
  }
  return feed;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
}

/**
 * The id of the widget the user still owes an answer to, if any: the newest actionable widget
 * (options, or a card with buttons) that was not tapped and has no spoken user turn after it.
 * Answering by voice counts, because the next user turn is that answer.
 */
export function pendingChoice(feed: Feed, answered: ReadonlySet<string>): string | undefined {
  for (let t = feed.turns.length - 1; t >= 0; t--) {
    const turn = feed.turns[t];
    if (!turn) continue;
    if (turn.role === "user") return undefined;
    if (turn.role !== "assistant") continue;
    for (let w = turn.widgets.length - 1; w >= 0; w--) {
      const widget = turn.widgets[w];
      if (widget && isActionableWidget(widget.type, widget.props)) {
        return answered.has(widget.id) ? undefined : widget.id;
      }
    }
  }
  return undefined;
}
