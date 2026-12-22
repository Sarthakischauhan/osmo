import type { AgentPlanStep } from "@osmo/osmo-composer";
import { ArrowUp, Check, Circle, CircleDot, CircleSlash, LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { replyToRun, sendNote } from "@/lib/runs";

const STEP_ICON = { done: Check, active: CircleDot, pending: Circle, skipped: CircleSlash } as const;
const STEP_LABEL = { done: "Done", active: "In progress", pending: "To do", skipped: "Skipped" } as const;

/** The steps an agent showed with `update_plan`, checked off as it goes. */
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

/** One line of text sent to a run: a note while it works, or the answer to its question. */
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

/** A note to a running task: it reads it at its next step and changes course (ChatGPT agent, Claude in Chrome). */
export function AgentNote({ runId }: { runId: string }) {
  return <SendLine label="Send the task a note" placeholder="Add a detail or change course…" onSend={(text) => sendNote(runId, text)} />;
}

export interface AgentQuestionProps {
  runId: string;
  question: string;
  choices: readonly string[];
  /** "handoff": a step the user does in the browser (the task carries on by itself once they are through). */
  kind?: "question" | "handoff" | undefined;
  /** Set once it is answered, here or anywhere else. */
  answer?: string;
}

/** A task's question to the user (`ask_user`): tap a choice or type an answer; one line once answered. */
export function AgentQuestion({ runId, question, choices, kind, answer }: AgentQuestionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (answer !== undefined) {
    return (
      <p className="osmo-approval-resolved" role="status">
        ✓ {question} · {answer}
      </p>
    );
  }
  const pick = async (choice: string) => {
    setBusy(true);
    setError("");
    try {
      await replyToRun(runId, choice);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send it.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="osmo-approval osmo-agent-question" data-kind={kind ?? "question"} role="group" aria-live="polite" aria-label={kind === "handoff" ? "The task needs you in the browser" : "The task asks you"}>
      {kind === "handoff" && <span className="osmo-agent-question-label">Needs you in the browser</span>}
      <p className="osmo-approval-title">{question}</p>
      {choices.length > 0 && (
        <div className="osmo-approval-actions">
          {choices.map((choice) => (
            <button key={choice} type="button" className="osmo-btn osmo-btn-ghost" disabled={busy} onClick={() => void pick(choice)}>
              {choice}
            </button>
          ))}
        </div>
      )}
      {kind !== "handoff" && <SendLine label="Answer the task" placeholder={choices.length > 0 ? "Or type an answer…" : "Type your answer…"} onSend={(text) => replyToRun(runId, text)} />}
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
      <span className="osmo-approval-hint">{kind === "handoff" ? "The task carries on by itself once you're through." : "Or answer out loud"}</span>
    </div>
  );
}
