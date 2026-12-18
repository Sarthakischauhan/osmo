import { toWidgetPart } from "@osmo/osmo-widgets";
import { MessageContent } from "@sarchauhan/chat";
import { AgentNote, AgentPlan, AgentQuestion } from "@/components/AgentPrompts";
import { ApprovalPrompt } from "@/components/ApprovalPrompt";
import type { DecideApproval } from "./compact";
import type { Turn } from "./feed";

export interface FeedTurnProps {
  turn: Turn;
  /** The step count of the run an approval belongs to. */
  step: number | undefined;
  onDecide: DecideApproval;
  /** The orb's preview: the spoken line only; widgets belong to the workspace. */
  compact?: boolean;
}

/** One turn of the conversation as chat SDK messages: the single place a feed is rendered, for the workspace and the orb's preview. */
export function FeedTurn({ turn, step, onDecide, compact = false }: FeedTurnProps) {
  switch (turn.role) {
    case "user":
      return (
        <div className="turn user">
          <div className="bubble" data-pending={turn.pending || undefined}>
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
    case "approval":
      return <ApprovalPrompt turn={turn} step={step} onDecide={(approved) => void onDecide(turn.approvalId, turn.runId, approved)} />;
    case "question":
      if (compact) return null;
      return <AgentQuestion runId={turn.runId} question={turn.question} choices={turn.choices} kind={turn.kind} {...(turn.answer !== undefined ? { answer: turn.answer } : {})} />;
    case "plan":
      if (compact) return null;
      return (
        <div className="osmo-agent-plan-card" aria-label={turn.task ? `Plan for ${turn.task}` : "Plan"}>
          {turn.task && <p className="osmo-agent-plan-task">{turn.task}</p>}
          <AgentPlan steps={turn.steps} />
          {turn.live && <AgentNote runId={turn.runId} />}
        </div>
      );
    case "assistant":
      // One bubble: what the assistant says. Its reasoning, tool rows and the agent's run transcript are not shown.
      if (!turn.text && (compact || turn.widgets.length === 0)) return null;
      return (
        <div className="turn assistant">
          <span className="avatar" aria-hidden />
          <div className="assistant-body">
            {turn.text && <MessageContent parts={[{ type: "text", text: turn.text }]} />}
            {/* One element per widget keyed by its server id, so React state follows the widget itself. */}
            {!compact &&
              turn.widgets.map((widget) => {
                const part = toWidgetPart(widget.id, widget.type, widget.props);
                return part ? <div className="osmo-widget-container" key={widget.id}><MessageContent parts={[part]} /></div> : <p className="osmo-widget-error" role="status" key={widget.id}>This {widget.type} widget could not be displayed.</p>;
              })}
          </div>
        </div>
      );
  }
}

