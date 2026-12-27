import type { InputRequested } from "@osmo/composer";
import { useAnswer } from "./useAnswer";

export interface ApprovalPromptProps {
  ask: InputRequested;
  step: number | undefined;
}

export const ARGUMENTS_INLINE_MAX = 240;
const DIGEST_SHOWN = 12;

export function ApprovalPrompt({ ask, step }: ApprovalPromptProps) {
  const { busy, error, send } = useAnswer(ask.requestId);
  const shown = ask.arguments ?? "";
  return (
    <div id={`input-${ask.requestId}`} className="osmo-approval" role="group" aria-live="polite" aria-label="Approval needed">
      <p className="osmo-approval-title">{step === undefined || step === 0 ? `Approve ${ask.prompt.toLowerCase()}?` : `Approve step ${step}?`}</p>
      {shown.length <= ARGUMENTS_INLINE_MAX ? (
        <p className="osmo-approval-call">
          {ask.tool} {shown}
        </p>
      ) : (
        <details className="osmo-approval-call">
          <summary>
            {ask.tool} · {shown.length} characters{ask.digest ? ` · sha256 ${ask.digest.slice(0, DIGEST_SHOWN)}` : ""} · show all
          </summary>
          <pre className="osmo-approval-arguments">{shown}</pre>
        </details>
      )}
      <div className="osmo-approval-actions">
        <button type="button" className="osmo-btn osmo-btn-primary" disabled={busy} onClick={() => void send({ approved: true })}>
          Approve
        </button>
        <button type="button" className="osmo-btn osmo-btn-ghost" disabled={busy} onClick={() => void send({ approved: false })}>
          Deny
        </button>
        <span className="osmo-approval-hint">Tap Approve or Deny</span>
      </div>
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
    </div>
  );
}
