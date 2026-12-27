/** Steers the work under way in the open conversation from the keyboard: join it now, or wait until it is done. */
import { ArrowUp, CornerDownRight, LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { type RunView, sendNote } from "@/lib/runs";

export function SteerLine({ run }: { run: RunView }) {
  const [text, setText] = useState("");
  const [after, setAfter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const note = text.trim();
    if (!note || busy) return;
    setBusy(true);
    setError("");
    try {
      await sendNote(run.runId, note, after ? "queue" : "steer");
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send it.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="osmo-steer" aria-label="Steer the task" onSubmit={(event) => void submit(event)}>
      <p className="osmo-steer-now" title={run.task}>
        <span className="osmo-status-dot" aria-hidden />
        {run.phase ?? run.task}
      </p>
      <div className="osmo-steer-row">
        <input
          aria-label={after ? "What to do next" : "Change course"}
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={4000}
          placeholder={after ? "Then do this…" : "Add a detail or change course…"}
          disabled={busy}
        />
        <button type="button" className="osmo-steer-after" aria-pressed={after} onClick={() => setAfter((on) => !on)} title="Wait until this task is done">
          <CornerDownRight size={12} aria-hidden />
          After this
        </button>
        <button type="submit" className="osmo-steer-send" disabled={busy || !text.trim()} aria-label={after ? "Do it after this" : "Send to the task"}>
          {busy ? <LoaderCircle size={14} className="osmo-spin" /> : <ArrowUp size={14} />}
        </button>
      </div>
      {error && <p className="osmo-agent-send-error" role="alert">{error}</p>}
    </form>
  );
}
