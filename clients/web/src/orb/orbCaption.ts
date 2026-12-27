import { type AgentRunStatus, type CaptionStep, type CaptionStepStatus, CAPTION_STEPS, type LiveCaption, type OsmoState, answerTail } from "@osmo/composer";
import type { CanvasWidget, InputTurn, Turn, UserTurn } from "../feed/feed";
import type { Scheduler } from "../lib/scheduler";

export const CAPTION_LINGER_MS = 6000;

const RUN_STATUS: Record<AgentRunStatus, CaptionStepStatus> = {
  running: "active",
  waiting: "waiting",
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

function inputStep({ key, ask, resolved }: InputTurn): CaptionStep {
  const kind = ask.kind === "approval" ? { kind: "approval" as const } : {};
  if (resolved === undefined) return { key, label: ask.kind === "question" ? `Asks: ${ask.prompt}` : ask.prompt, status: "waiting", ...kind };
  if (resolved.outcome === "answered") return { key, label: `You said: ${resolved.answer ?? "yes"}`, status: "done" };
  return { key, label: ask.prompt, status: resolved.outcome === "approved" || resolved.outcome === "provided" ? "done" : "failed", ...kind };
}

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
    if (turn.role === "input") {
      steps.push(inputStep(turn));
      continue;
    }
    if (turn.role === "steer") {
      steps.push({ key: turn.key, label: `Passed on: ${turn.steer.text}`, status: turn.steer.state === "queued" ? "waiting" : turn.steer.state === "dropped" ? "failed" : "done" });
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

export function orbStatus(caption: LiveCaption | undefined): string | undefined {
  const step = [...(caption?.steps ?? [])].reverse().find((s) => s.status === "active" && (s.kind === "tool" || s.kind === "run"));
  return step?.label;
}

export function captionLive(caption: LiveCaption | undefined, connection: "disconnected" | "connecting" | "connected", state: OsmoState): boolean {
  if (caption === undefined || connection !== "connected") return false;
  if (caption.pending || state === "thinking" || state === "working" || state === "speaking") return true;
  return caption.steps.some((step) => step.status === "active" || step.status === "waiting");
}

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
