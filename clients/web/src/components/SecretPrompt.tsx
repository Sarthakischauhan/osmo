/**
 * Asks for a token, a code or a password. The value goes straight to the server's secret desk and is cleared from this box;
 * it is never put in the chat, in local storage or on the event stream.
 */
import type { InputRequested } from "@osmo/composer";
import { KeyRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { secretName } from "@/lib/inputs";
import { useAnswer } from "./useAnswer";

export function SecretPrompt({ ask }: { ask: InputRequested }) {
  const { busy, error, send } = useAnswer(ask.requestId);
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(false);
  const github = ask.destination === "GitHub";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || busy) return;
    if (await send({ secret: value, remember: github && remember })) setValue("");
  };
  return (
    <form id={`input-${ask.requestId}`} className="osmo-approval osmo-secret" aria-label="A secret is needed" onSubmit={(event) => void submit(event)}>
      <span className="osmo-agent-question-label">Private</span>
      <p className="osmo-approval-title">Osmo needs {secretName(ask)}</p>
      {ask.reason && <p className="osmo-secret-reason">{ask.reason}</p>}
      <div className="osmo-secret-row">
        <KeyRound size={14} aria-hidden />
        <input
          type="password"
          aria-label={secretName(ask)}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          maxLength={4096}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          data-1p-ignore
        />
      </div>
      {github && (
        <label className="osmo-secret-remember">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} disabled={busy} />
          Remember it in this computer's keychain
        </label>
      )}
      <div className="osmo-approval-actions">
        <button type="submit" className="osmo-btn osmo-btn-primary" disabled={busy || !value.trim()}>
          Give it to Osmo
        </button>
        <button type="button" className="osmo-btn osmo-btn-ghost" disabled={busy} onClick={() => void send({ declined: true })}>
          Not now
        </button>
      </div>
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
      <span className="osmo-approval-hint">
        Used only for {ask.destination ?? "this"}. It is not shown to the AI model or saved in this chat, so type it here and don't say it out loud.
      </span>
    </form>
  );
}
