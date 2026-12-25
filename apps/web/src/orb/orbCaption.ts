import { type AgentRunStatus, type CaptionStep, type CaptionStepStatus, CAPTION_STEPS, type LiveCaption, type OsmoState, answerTail } from "@osmo/composer";
import type { CanvasWidget, Turn, UserTurn } from "../feed/feed";
import type { Scheduler } from "../lib/scheduler";

/**
 * The floating orb's live caption, cut from the same feed the preview box shows: the latest thing the user said and
 * everything that answered it (tool steps, widgets, agent runs, approvals, the spoken line). It holds no state of its
 * own beyond how long it stays up after the turn ends.
 */

/** How long the caption stays after its turn is over, so the result can be read before it goes. */
export const CAPTION_LINGER_MS = 6000;

const RUN_STATUS: Record<AgentRunStatus, CaptionStepStatus> = {
  running: "active",
  waiting_approval: "waiting",
  completed: "done",
  failed: "failed",
  cancelled: "failed",
};

const WIDGET_STEP: Record<string, string> = {
  browser: "Opened the browser",
  chart: "Drew a chart",
  agenda: "Showed your agenda",
  options: "Offered some options",
  html: "Built a view",
};

function widgetStep(widget: CanvasWidget): string {
  const title = typeof widget.props.title === "string" ? widget.props.title.trim() : "";
  if (widget.type === "card" && title !== "") return `Showed ${title}`;
  return WIDGET_STEP[widget.type] ?? (title !== "" ? `Showed ${title}` : "Showed a card");
}

/** The caption for the newest utterance, or undefined before anything was said. */
export function captionFor(turns: readonly Turn[]): LiveCaption | undefined {
  let at = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === "user") {
      at = i;
      break;
    }
  }
  const asked = turns[at] as UserTurn | undefined;
  if (asked === undefined) return undefined;
  const steps: CaptionStep[] = [];
  let answer = "";
  for (const turn of turns.slice(at + 1)) {
    if (turn.role === "user") continue;
    if (turn.role === "approval") {
      const status: CaptionStepStatus = turn.resolved === undefined ? "waiting" : turn.resolved.approved ? "done" : "failed";
      steps.push({ key: turn.key, label: turn.summary, status, kind: "approval" });
      continue;
    }
    if (turn.role === "question") {
      steps.push({ key: turn.key, label: turn.answer === undefined ? `Asks: ${turn.question}` : `You said: ${turn.answer}`, status: turn.answer === undefined ? "waiting" : "done" });
      continue;
    }
    if (turn.role === "plan") continue;
    if (turn.thinking === true) steps.push({ key: `${turn.key}:thinking`, label: "Thinking it through", status: "active", kind: "thinking" });
    turn.activities.forEach((activity, i) => steps.push({ key: `${turn.key}:tool${i}`, label: activity.label, status: activity.done ? "done" : "active", kind: "tool" }));
    for (const widget of turn.widgets) steps.push({ key: `${turn.key}:widget:${widget.id}`, label: widgetStep(widget), status: "done", kind: "widget" });
    for (const run of turn.runs) {
      const phase = run.status === "running" ? run.phases[run.phases.length - 1] : undefined;
      steps.push({ key: `${turn.key}:run:${run.runId}`, label: phase ? `${run.task} · ${phase}` : run.task, status: RUN_STATUS[run.status], kind: "run" });
    }
    if (turn.text.trim() !== "") answer = turn.text;
  }
  return {
    key: asked.key,
    question: asked.text.trim(),
    pending: asked.pending === true,
    steps: steps.slice(-CAPTION_STEPS),
    answer: answer === "" ? "" : answerTail(answer),
  };
}

/**
 * The orb bar's status line while Osmo calls a tool: the newest tool call or background run still under way, else
 * undefined (the bar then shows the answer). Thinking, widgets and approvals are not tool calls.
 */
export function orbStatus(caption: LiveCaption | undefined): string | undefined {
  const step = [...(caption?.steps ?? [])].reverse().find((s) => s.status === "active" && (s.kind === "tool" || s.kind === "run"));
  return step?.label;
}

/** Whether the caption's turn is still going: its transcript is on the way, Osmo is busy with it, or a step is still open. */
export function captionLive(caption: LiveCaption | undefined, connection: "disconnected" | "connecting" | "connected", state: OsmoState): boolean {
  if (caption === undefined || connection !== "connected") return false;
  if (caption.pending || state === "thinking" || state === "working" || state === "speaking") return true;
  return caption.steps.some((step) => step.status === "active" || step.status === "waiting");
}

/**
 * Whether the caption shows. It comes up while its turn is live, stays while it is, and goes `CAPTION_LINGER_MS`
 * after the turn ends; a caption that was never live (an old turn, when the orb comes back into view) never shows.
 */
export class CaptionLinger<Handle> {
  visible = false;
  private timer: Handle | undefined;

  constructor(
    private readonly scheduler: Scheduler<Handle>,
    private readonly onChange: (visible: boolean) => void,
  ) {}

  update(live: boolean): void {
    if (live) {
      this.cancel();
      this.set(true);
      return;
    }
    if (!this.visible || this.timer !== undefined) return;
    this.timer = this.scheduler.after(() => {
      this.timer = undefined;
      this.set(false);
    }, CAPTION_LINGER_MS);
  }

  /** Nothing to show any more (a new thread, or the session ended): gone at once. */
  clear(): void {
    this.cancel();
    this.set(false);
  }

  dispose(): void {
    this.cancel();
  }

  private set(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.onChange(visible);
  }

  private cancel(): void {
    if (this.timer !== undefined) this.scheduler.cancel(this.timer);
    this.timer = undefined;
  }
}
