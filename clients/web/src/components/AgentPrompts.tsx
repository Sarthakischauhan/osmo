import type { AgentPlanStep, InputRequested } from "@osmo/composer";
import { ArrowUp, Check, Circle, CircleDot, CircleSlash, LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { NEEDS, answerInput } from "@/lib/inputs";
import { sendNote } from "@/lib/runs";
import { useAnswer } from "./useAnswer";

const STEP_ICON = { done: Check, active: CircleDot, pending: Circle, skipped: CircleSlash } as const;
const STEP_LABEL = { done: "Done", active: "In progress", pending: "To do", skipped: "Skipped" } as const;

export function AgentPlan({ steps }: { steps: readonly AgentPlanStep[] }) {
  return (
    <ol className="osmo-agent-plan" aria-label="Plan">
      {steps.map((step, i) => {
        const Icon = STEP_ICON[step.status];
        return (
          <li key={`${i}:${step.text}`} data-status={step.status}>
            <Icon size={13} aria-label={STEP_LABEL[step.status]} />
            <span>{step.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

function SendLine({ label, placeholder, onSend }: { label: string; placeholder: string; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSend(value);
      setText("");
      setSent(value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send it.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="osmo-agent-send" onSubmit={(event) => void submit(event)}>
      <input aria-label={label} value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} placeholder={placeholder} disabled={busy} />
      <button type="submit" disabled={busy || !text.trim()} aria-label={label} title={label}>
        {busy ? <LoaderCircle size={14} className="osmo-spin" /> : <ArrowUp size={14} />}
      </button>
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
      {sent && !error && <p className="osmo-agent-send-sent" role="status">Sent: {sent}</p>}
    </form>
  );
}

export function AgentNote({ runId }: { runId: string }) {
  return <SendLine label="Send the task a note" placeholder="Add a detail or change course…" onSend={(text) => sendNote(runId, text)} />;
}

export function AgentQuestion({ ask }: { ask: InputRequested }) {
  const { busy, error, send } = useAnswer(ask.requestId);
  const handoff = ask.kind === "handoff";
  return (
    <div id={`input-${ask.requestId}`} className="osmo-approval osmo-agent-question" data-kind={ask.kind} role="group" aria-live="polite" aria-label={handoff ? "The task needs you in the browser" : "The task asks you"}>
      {handoff && <span className="osmo-agent-question-label">{NEEDS.handoff}</span>}
      <p className="osmo-approval-title">{ask.prompt}</p>
      {ask.choices.length > 0 && (
        <div className="osmo-approval-actions">
          {ask.choices.map((choice) => (
            <button key={choice} type="button" className="osmo-btn osmo-btn-ghost" disabled={busy} onClick={() => void send({ answer: choice })}>
              {choice}
            </button>
          ))}
        </div>
      )}
      {!handoff && <SendLine label="Answer the task" placeholder={ask.choices.length > 0 ? "Or type an answer…" : "Type your answer…"} onSend={(text) => answerInput(ask.requestId, { answer: text })} />}
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
      <span className="osmo-approval-hint">{handoff ? "The task carries on by itself once you're through." : "Or answer out loud"}</span>
    </div>
  );
}
