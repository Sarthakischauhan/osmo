import { ArrowUp, CalendarClock, Check, ChevronDown, CircleAlert, LoaderCircle, Square } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRuns } from "@/app/useRuns";
import { threadApi } from "@/lib/threads";
import { NEEDS } from "@/lib/inputs";
import { type RunView, isLive, startTask, stopTask } from "@/lib/runs";
import { AgentNote, AgentPlan } from "@/components/AgentPrompts";
import { InputPrompt } from "@/components/InputPrompt";
import { agentModelApi, type AgentModelState } from "@/providers/agentModel";
import { calendarApi, taskOrigin, taskPrompt, type TaskLink } from "@/lib/calendar";

const LABEL: Record<RunView["status"], string> = { running: "Working", waiting: "Needs you", completed: "Completed", failed: "Failed", cancelled: "Stopped" };
const MODEL_REFRESH_MS = 3000;

export function AgentWorkbench({ onOpenThread, onOpenSettings, onOpenAutomation }: { onOpenThread: (id: string) => void; onOpenSettings: () => void; onOpenAutomation?: (id: string) => void }) {
  const [model, setModel] = useState<AgentModelState>();
  const [task, setTask] = useState("");
  const [offline, setOffline] = useState(false);
  const all = useRuns(undefined, () => setOffline(true));
  const runs = useMemo(() => Object.values(all).sort((a, b) => b.startedAt - a.startedAt), [all]);
  const [origins, setOrigins] = useState<Record<string, TaskLink>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (runs.length > 0) setOffline(false);
    void calendarApi().tasks().then((links) => setOrigins(Object.fromEntries(links.map((link) => [link.runId, link]))), () => undefined);
  }, [runs.length]);
  useEffect(() => {
    const refreshModel = () => void agentModelApi().get().then(setModel).catch(() => setModel(undefined));
    refreshModel();
    window.addEventListener("focus", refreshModel);
    const timer = window.setInterval(refreshModel, MODEL_REFRESH_MS);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refreshModel); };
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = task.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    try {
      const thread = await threadApi().create();
      await startTask(thread.id, text);
      setTask("");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not start task."); }
    finally { setBusy(false); }
  };
  const stop = async (id: string) => {
    try {
      await stopTask(id);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not stop task."); }
  };
  const running = runs.filter(isLive);
  const recent = runs.filter((run) => !isLive(run));
  const renderRun = (run: RunView) => <TaskRow key={run.runId} run={run} origin={origins[run.runId]} onOpenThread={onOpenThread} onOpenAutomation={onOpenAutomation} onStop={stop} />;
  return <main className="agent-workbench osmo-scroll">
    <div className="agent-workbench-inner">
      <header className="agent-workbench-header"><div><h1>Tasks</h1><p>Give Osmo something to work on in the background.</p></div></header>
      <form className="agent-workbench-form" onSubmit={(event) => void submit(event)}>
        <label className="sr-only" htmlFor="agent-task">Describe a task for Osmo</label>
        <textarea id="agent-task" value={task} onChange={(event) => setTask(event.target.value)} maxLength={4000} placeholder="What can Osmo work on?" rows={3} />
        <div className="agent-workbench-form-footer"><button type="button" onClick={onOpenSettings} title="Background agent settings">{model ? `${model.effective} · Settings` : "Agent settings · unavailable"}</button><button type="submit" disabled={busy || !task.trim()} aria-label={busy ? "Starting task" : "Start task"} title="Start task">{busy ? <LoaderCircle size={16} /> : <ArrowUp size={16} />}</button></div>
      </form>
      {error && <p className="agent-workbench-error" role="alert">{error}</p>}
      {offline && <p className="agent-workbench-error" role="status">Can’t refresh tasks. Check your connection to Osmo.</p>}
      {runs.length === 0 ? <div className="agent-workbench-empty"><strong>Your tasks will appear here</strong><p>Start one above, or ask Osmo to work on something while you talk.</p></div> : <>
        {running.length > 0 && <section aria-label="In progress"><div className="agent-workbench-list-title"><h2>In progress</h2><span>{running.length}</span></div><div className="agent-workbench-list">{running.map(renderRun)}</div></section>}
        {recent.length > 0 && <section aria-label="Recent tasks"><div className="agent-workbench-list-title"><h2>Recent</h2><span>{recent.length}</span></div><div className="agent-workbench-list">{recent.map(renderRun)}</div></section>}
      </>}
    </div>
  </main>;
}

interface TaskRowProps {
  run: RunView;
  origin: TaskLink | undefined;
  onOpenThread: (id: string) => void;
  onOpenAutomation: ((id: string) => void) | undefined;
  onStop: (id: string) => Promise<void>;
}

function TaskRow({ run, origin, onOpenThread, onOpenAutomation, onStop }: TaskRowProps) {
  const ask = run.waits[0];
  const started = new Date(run.startedAt);
  return <article className="agent-workbench-run">
      <div className="agent-run-icon" data-status={run.status} aria-hidden="true">{run.status === "running" ? <LoaderCircle size={15} /> : run.status === "completed" ? <Check size={15} /> : <CircleAlert size={15} />}</div>
      <div className="agent-run-content">
        <div className="agent-workbench-run-top"><span className="agent-workbench-status" data-status={run.status}>{ask ? NEEDS[ask.kind] : LABEL[run.status]}</span><time dateTime={started.toISOString()}>{started.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></div>
        <h3>{origin ? taskPrompt(run.task) : run.task}</h3>
        {origin && onOpenAutomation && <button type="button" className="agent-workbench-origin" onClick={() => onOpenAutomation(origin.automationId)} title="Open the automation in Calendar"><CalendarClock size={12} aria-hidden /><span>{taskOrigin(origin)}</span></button>}
        {isLive(run) && run.phase && <p role="status">{run.phase}</p>}
        {run.plan && run.plan.length > 0 && <AgentPlan steps={run.plan} />}
        {ask && <InputPrompt key={ask.requestId} ask={ask} />}
        {run.result && <details className="agent-run-result"><summary>View result <ChevronDown size={14} /></summary><p>{run.result}</p></details>}
        {isLive(run) && !ask && <AgentNote runId={run.runId} />}
        <div className="agent-workbench-actions"><button type="button" onClick={() => onOpenThread(run.threadId)}>Open conversation</button>{isLive(run) && <button type="button" onClick={() => void onStop(run.runId)}><Square size={11} /> Stop</button>}</div>
      </div>
    </article>;
}
