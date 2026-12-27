import { toWidgetPart } from "@osmo/widgets";
import type { AgentSteer } from "@osmo/composer";
import { MessageContent } from "@sarchauhan/chat";
import { AgentPlan } from "@/components/AgentPrompts";
import { InputPrompt } from "@/components/InputPrompt";
import { outcomeLine } from "@/lib/inputs";
import type { InputTurn, RunCard, Turn, UserTurn } from "./feed";

export interface FeedTurnProps {
  turn: Turn;
  step: number | undefined;
}

export function FeedTurn({ turn, step }: FeedTurnProps) {
  switch (turn.role) {
    case "user":
      return <UserBubble turn={turn} />;
    case "input":
      return turn.resolved === undefined ? <InputPrompt ask={turn.ask} step={step} /> : <Answered turn={turn} />;
    case "steer":
      return <Steer steer={turn.steer} />;
    case "plan":
      return (
        <div className="osmo-agent-plan-card" aria-label={turn.task ? `Plan for ${turn.task}` : "Plan"}>
          {turn.task && <p className="osmo-agent-plan-task">{turn.task}</p>}
          <AgentPlan steps={turn.steps} />
        </div>
      );
    case "assistant": {
      const ended = turn.runs.filter((run) => run.status !== "running" && run.status !== "waiting");
      if (!turn.text && turn.widgets.length === 0 && ended.length === 0) return null;
      return (
        <div className="turn assistant">
          <span className="avatar" aria-hidden />
          <div className="assistant-body">
            {turn.text && <MessageContent parts={[{ type: "text", text: turn.text }]} />}
            {turn.cutOff && <p className="osmo-cut-off">You cut in here</p>}
            {turn.widgets.map((widget) => {
              const part = toWidgetPart(widget.id, widget.type, widget.props);
              return part ? <div className="osmo-widget-container" key={widget.id}><MessageContent parts={[part]} /></div> : <p className="osmo-widget-error" role="status" key={widget.id}>This {widget.type} widget could not be displayed.</p>;
            })}
            {ended.map((run) => <RunResult key={run.runId} run={run} open={!turn.text} />)}
          </div>
        </div>
      );
    }
  }
}

function UserBubble({ turn }: { turn: UserTurn }) {
  return (
    <div className="turn user">
      <div className="bubble" data-pending={turn.pending || undefined} data-tapped={turn.tapped || undefined}>
        {turn.text ? (
          <MessageContent parts={[{ type: "text", text: turn.text }]} isUser />
        ) : (
          <span className="heard-dots" aria-label="Transcribing">
            <i />
            <i />
            <i />
          </span>
        )}
      </div>
    </div>
  );
}

const TIME = { hour: "numeric", minute: "2-digit" } as const;

function Answered({ turn }: { turn: InputTurn }) {
  if (turn.resolved === undefined) return null;
  return (
    <p className="osmo-approval-resolved" role="status">
      {outcomeLine(turn.ask, turn.resolved.outcome, turn.resolved.answer)} · {new Date(turn.resolved.at).toLocaleTimeString("en-US", TIME)}
    </p>
  );
}

export function steerState(steer: AgentSteer): string {
  switch (steer.state) {
    case "queued":
      return steer.delivery === "queue" ? "Up next, after the current task" : "Sending to the task…";
    case "delivered":
      return "The task has it";
    case "carried":
      return steer.delivery === "queue" ? "Started" : "The task had finished, so this started as a new one";
    case "dropped":
      return "Not done: the task ended first";
  }
}

function Steer({ steer }: { steer: AgentSteer }) {
  if (steer.via === "voice") {
    return (
      <p className="osmo-steered" role="status">
        ↳ Passed on: {steer.text} · {steerState(steer)}
      </p>
    );
  }
  return (
    <div className="turn user">
      <div className="osmo-steer-turn">
        <div className="bubble" data-pending={steer.state === "queued" || undefined}>
          <MessageContent parts={[{ type: "text", text: steer.text }]} isUser />
        </div>
        <span className="osmo-steer-state" role="status">{steerState(steer)}</span>
      </div>
    </div>
  );
}

const ENDED = { completed: "Done", failed: "Failed", cancelled: "Stopped" } as const;

function RunResult({ run, open }: { run: RunCard; open: boolean }) {
  const label = run.status === "completed" || run.status === "failed" || run.status === "cancelled" ? ENDED[run.status] : "";
  if (!run.result) return <p className="osmo-run-result" data-status={run.status}>{label}: {run.task}</p>;
  return (
    <details className="osmo-run-result" data-status={run.status} open={open}>
      <summary>{label}: {run.task}</summary>
      <p>{run.result}</p>
    </details>
  );
}
