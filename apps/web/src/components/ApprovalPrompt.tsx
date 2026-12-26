import type { ApprovalTurn } from "../feed/feed";

export interface ApprovalPromptProps {
  turn: ApprovalTurn;
  step: number | undefined;
  onDecide: (approved: boolean) => void;
}

const TIME = { hour: "numeric", minute: "2-digit" } as const;
export const ARGUMENTS_INLINE_MAX = 240;
const DIGEST_SHOWN = 12;

export function ApprovalPrompt({ turn, step, onDecide }: ApprovalPromptProps) {
  if (turn.resolved) {
    const time = new Date(turn.resolved.at).toLocaleTimeString("en-US", TIME);
    return (
      <p className="osmo-approval-resolved" role="status">
        {turn.resolved.approved ? `✓ Approved · ${time}` : `✕ Denied · ${time}`}
      </p>
    );
  }
  return (
    <div id={`approval-${turn.approvalId}`} className="osmo-approval" role="group" aria-live="polite" aria-label="Approval needed">
      <p className="osmo-approval-title">{step === undefined || step === 0 ? `Approve ${turn.summary.toLowerCase()}?` : `Approve step ${step}?`}</p>
      {turn.arguments.length <= ARGUMENTS_INLINE_MAX ? (
        <p className="osmo-approval-call">
          {turn.tool} {turn.arguments}
        </p>
      ) : (
        <details className="osmo-approval-call">
          <summary>
            {turn.tool} · {turn.arguments.length} characters{turn.digest ? ` · sha256 ${turn.digest.slice(0, DIGEST_SHOWN)}` : ""} · show all
          </summary>
          <pre className="osmo-approval-arguments">{turn.arguments}</pre>
        </details>
      )}
      <div className="osmo-approval-actions">
        <button type="button" className="osmo-btn osmo-btn-primary" onClick={() => onDecide(true)}>
          Approve
        </button>
        <button type="button" className="osmo-btn osmo-btn-ghost" onClick={() => onDecide(false)}>
          Deny
        </button>
        <span className="osmo-approval-hint">Tap Approve or Deny</span>
      </div>
    </div>
  );
}
