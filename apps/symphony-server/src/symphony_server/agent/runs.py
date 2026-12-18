"""Background agent runs: the voice model hands a task to a harness run and keeps talking.

`run_agent` submits a core_server run (on a text model, through the server's run backend) and
answers at once with its run id. `AgentRuns` follows each run's events, keeps the run's row in
storage, and tells the thread's observer (the open voice bridge, if any) what happened:
wire events for the browser, and `Notice`s for the voice model, each tagged with when it
should be spoken: `interrupt` (failed, needs approval, done) or `silent` (added to the conversation
without a response). A run's phase is never spoken: it goes to the widget and to `agent_status`.

Every run has a mode (agent/modes.py): `default` for the full agent, `computer` for a run that only operates
the user's screen. The screen is one run's at a time: a computer run is refused while another run holds it, and
every run lets go of it when it is over.

Runs live in this process (core_server's in-process backend). A server that stops mid-run loses
them: at the next start `interrupt_leftovers` marks every run still stored as live as interrupted.

`/agent-model`: which model background agents (run_agent) run on, chosen in the app.

Precedence: the model chosen here (stored in Storage), then `OSMO_AGENT_MODEL`, then automatic
selection (`AgentRuns.select_model`). The options are core_ai's catalog models of every provider that
can run text now, through a subscription or an API key; an xAI key offers only the text models it
lists (a voice-only key offers none).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from core_ai.models import list_models
from core_ai.providers.defaults import DEFAULT_MODELS
from core_harness import ControlPlaneEvent, EventSink, Tool
from core_server import InProcessRunBackend, RunCapacityError, RunContext, RunRequest, RunSubmission
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from symphony_server.agent.approvals import (
    APPROVAL_REQUIRED,
    APPROVAL_RESOLVED,
    ApprovalBroker,
    ApprovalPayload,
    ApprovalResolvedPayload,
)
from symphony_server.agent.collab import OSMO_PLAN, OSMO_SETTLED, PlanPayload, QuestionPayload, SteerableRunBackend
from symphony_server.agent.computer import NOT_ENABLED, SCREEN_BUSY, Desktops, DesktopSession
from symphony_server.agent.link import MODE, MODEL_ID, THREAD_ID
from symphony_server.agent.modes import RUN_MODES, RunMode
from symphony_server.browser.sessions import BrowserSessions
from symphony_server.observability import AgentUsagePayload, agent_usage
from symphony_server.protocol import (
    AgentAnswered,
    AgentPlan,
    AgentPlanStep,
    AgentQuestion,
    AgentUpdate,
    ApprovalRequest,
    ApprovalResolved,
    ServerEvent,
    UsageEvent,
    widget_event_adapter,
)
from symphony_server.providers import PROVIDERS, TEXT_PROVIDERS, ModelAccess, billing_error
from symphony_server.storage import DEFAULT_THREAD_TITLE, AgentRunRecord, AgentRunStatus, Storage
from symphony_server.subscriptions import SUBSCRIPTIONS
from symphony_server.turn_events import RunFailedPayload, ToolStartedPayload, activity_label
from symphony_server.widgets import OSMO_WIDGET

log = logging.getLogger("symphony.agents")

NoticeTag = Literal["interrupt", "silent"]
# A finished run's answer, as told to the voice model (it summarizes it out loud).
RESULT_TOLD_MAX = 4000
TASK_MAX = 4000
INTERRUPTED = "Interrupted when Osmo restarted. Start it again if you still want it."
# Run endings that, from a subagent (an event with a parent_id), end only that subagent.
CHILD_ENDS = frozenset({"run_completed", "run_failed", "run_limit_exceeded", "run_cancelled"})

RUN_AGENT_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "task": {"type": "string", "description": "What the agent should do, in full, self-contained."},
        "mode": {
            "type": "string",
            "enum": list(RUN_MODES),
            "description": (
                "computer: the task is only on the user's screen (open an app, click, type, find something there). "
                "default: everything else, including tasks that need research or browsing and then the screen."
            ),
        },
    },
    "required": ["task"],
}
# How much of the thread's earlier runs a new run is told (follow-up tasks build on them, as browser-use's do).
EARLIER_RUNS = 3
EARLIER_MAX = 400
NOTE_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "run_id": {"type": "string", "description": "The run id run_agent returned."},
        "text": {"type": "string", "description": "The user's words for the agent, in full (it cannot hear them)."},
    },
    "required": ["run_id", "text"],
}
RUN_ID_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {"run_id": {"type": "string", "description": "The run id run_agent returned."}},
    "required": ["run_id"],
}


@dataclass(frozen=True)
class Notice:
    """Something the voice model should hear about a run, and when."""

    run_id: str
    tag: NoticeTag
    text: str


class AgentObserver(Protocol):
    """Whoever has a thread open: shows wire events and relays notices to its voice model."""

    async def show(self, event: ServerEvent) -> None: ...

    async def tell(self, notice: Notice) -> None: ...


class CompletedPayload(BaseModel):
    output_text: str = ""


class AgentRuns:
    """Every agent run of this server, by run id; observers by thread id."""

    def __init__(self, backend: InProcessRunBackend, storage: Storage, broker: ApprovalBroker, access: ModelAccess, model_id: str, browsers: BrowserSessions, *, desktops: Desktops | None = None, auto_model: bool = False) -> None:
        self.backend, self.storage, self.broker, self.access, self.model_id = backend, storage, broker, access, model_id
        self.auto_model = auto_model
        # The model chosen in the app (agent/runs.py); it wins over OSMO_AGENT_MODEL and automatic selection.
        self.chosen_model: str | None = storage.setting(AGENT_MODEL_SETTING)
        # The desktop each thread's open voice socket offers its runs (computer support).
        self.desktops = desktops if desktops is not None else Desktops()
        self.browsers = browsers
        # A thread's browser session shows its widget on the thread (whoever observes it).
        self.browsers.show = self.show
        self.runs: dict[str, AgentRunRecord] = {}
        self.sessions: dict[str, str] = {}
        self.observers: dict[str, AgentObserver] = {}
        self.tasks: set[asyncio.Task[None]] = set()
        # The approval each waiting run asks for, by run id.
        self.asking: dict[str, ApprovalRequest] = {}
        # What each live run is doing now, by run id (what `agent_status` reports). Not persisted.
        self.phases: dict[str, str] = {}
        # The provider of each live run that runs on an API key rather than a subscription, by run id. Not persisted.
        self.on_key: dict[str, str] = {}
        # Told about every run that finishes (the calendar settles the automation that started it).
        self.finished: list[Callable[[AgentRunRecord], object]] = []
        # Each live run's mode, by run id (agent/modes.py). Not persisted here: the backend keeps it in the run's metadata.
        self.modes: dict[str, RunMode] = {}
        # The question each run waits on the user for (ask_user), and each run's latest plan (update_plan), by run id.
        self.questions: dict[str, AgentQuestion] = {}
        self.plans: dict[str, list[AgentPlanStep]] = {}

    def interrupt_leftovers(self) -> int:
        """Mark the runs a previous server left live as interrupted: runs do not outlive their process."""
        return self.storage.interrupt_unfinished(INTERRUPTED)

    def observe(self, thread_id: str, observer: AgentObserver, desktop: DesktopSession | None = None) -> None:
        """`observer` follows `thread_id`'s runs from now on, and its runs use `desktop` for the computer."""
        self.observers[thread_id] = observer
        if desktop is not None:
            self.desktops.attach(thread_id, desktop)

    def unobserve(self, thread_id: str, observer: AgentObserver, desktop: DesktopSession | None = None) -> None:
        if self.observers.get(thread_id) is observer:
            del self.observers[thread_id]
        if desktop is not None:
            self.desktops.detach(thread_id, desktop)

    def choose_model(self, model_id: str | None) -> None:
        """Run agents on `model_id` from now on; None goes back to OSMO_AGENT_MODEL or automatic selection."""
        self.storage.save_setting(AGENT_MODEL_SETTING, model_id)
        self.chosen_model = model_id

    async def select_model(self) -> str:
        """The model chosen in the app; else a usable subscription or key model unless the operator
        configured one explicitly."""
        if self.chosen_model:
            return self.chosen_model
        model_id = self.model_id
        if self.auto_model and self.access.subscriptions is not None:
            # Stable priority avoids switching models based on connection timing. An explicit
            # OSMO_AGENT_MODEL always wins over automatic subscription selection.
            for candidate in SUBSCRIPTIONS:
                if self.access.subscriptions.store.token(candidate) is not None and await self.access.prepare(candidate):
                    if candidate in self.access.tokens:
                        return DEFAULT_MODELS[candidate]
            # A voice API key may be the only connected provider. Do not require an xAI
            # key when OpenAI, Gemini, Anthropic or Vercel can run the agent instead.
            if model_id == self.model_id:
                for candidate in TEXT_PROVIDERS:
                    if candidate not in DEFAULT_MODELS or not (self.access.credentials.secret(candidate) and await self.access.prepare(candidate)):
                        continue
                    # A key refused for billing would only fail the run again: the next provider runs it instead.
                    if candidate not in self.access.tokens and not self.access.has_credit(candidate):
                        continue
                    picked = await self.key_model(candidate, DEFAULT_MODELS[candidate])
                    if picked is not None:
                        model_id = picked
                        break
        return model_id

    async def key_model(self, provider: str, catalog_default: str) -> str | None:
        """The model `provider`'s API key runs agents on: the configured default when it is this
        provider's, else core_ai's; None when the key lists text models and has neither (an xAI
        key limited to voice lists none), so selection moves on to the next provider."""
        candidates = [self.model_id] if self.model_id.split(":", 1)[0] == provider else []
        candidates.append(catalog_default)
        available = await self.access.key_text_models(provider)
        if available is None:
            return candidates[0]
        return next((model for model in candidates if model.split(":", 1)[1] in available), None)

    async def start(self, thread_id: str, task: str, mode: RunMode = "default") -> AgentRunRecord | str:
        """Submit `task` for `thread_id` in `mode`; the record, or why it could not start."""
        if mode == "computer":
            # Say so now rather than start a run that can only fail at its first step.
            if self.desktops.get(thread_id) is None:
                return NOT_ENABLED
            holder = self.desktops.holder
            if holder is not None:
                if self.live(holder):
                    return SCREEN_BUSY.format(holder=holder)
                # Its run is over without letting go (it cannot happen through `update`): free the screen.
                self.desktops.release(holder)
        model_id = await self.select_model()
        provider = model_id.split(":", 1)[0]
        if provider not in TEXT_PROVIDERS or not await self.access.prepare(provider):
            label = PROVIDERS[provider].label if provider in PROVIDERS else model_id
            if provider in self.access.signed_out:
                return f"the {label} sign-in for the agent model ({model_id}) has expired; sign in again in the agent model settings"
            return f"the agent model ({model_id}) needs {label} connected"
        session_id = f"agent-{secrets.token_hex(8)}"
        request = RunRequest(message=self.with_context(thread_id, task[:TASK_MAX]), session_id=session_id, model_id=model_id)
        try:
            state = await self.backend.submit(RunSubmission(RunContext(session_id=session_id, metadata={THREAD_ID: thread_id, MODEL_ID: model_id, MODE: mode}), request))
        except RunCapacityError as exc:
            return f"the server is busy: {exc}"
        now = time.time()
        record = AgentRunRecord(runId=state.run_id, threadId=thread_id, task=task, status="running", createdAt=now, updatedAt=now)
        self.runs[record.runId] = record
        # A run on an API key (not a subscription): if it fails for billing, that key is skipped from then on.
        if provider not in self.access.tokens:
            self.on_key[record.runId] = provider
        self.sessions[record.runId] = session_id
        self.modes[record.runId] = mode
        if mode == "computer":
            # The screen is this run's from the start, so a second computer run is refused before it begins.
            self.desktops.claim(record.runId)
        self.storage.save_run(record)
        # Now, while the answer that called run_agent is the latest: the browser puts the run's card under it.
        await self.show(record.threadId, AgentUpdate(runId=record.runId, task=task, status="running"))
        # The thread's browser stays open until this run is over (`follow` lets go of it).
        self.browsers.hold(thread_id)
        self.spawn(self.follow(record.runId))
        return record

    async def start_task(self, title: str, task: str) -> AgentRunRecord | str:
        """Start `task` on a new thread called `title`, as if typed into Tasks (automations start theirs this way)."""
        thread = self.storage.create_thread(title[:100])
        self.storage.add_message(thread.id, "user", task)
        return await self.start(thread.id, task)

    def with_context(self, thread_id: str, task: str) -> str:
        """`task`, after what the thread's earlier runs did and where its browser is: a follow-up ("now book the
        second one") builds on them instead of starting over."""
        earlier = [run for run in self.storage.runs(thread_id) if run.status in ("completed", "failed", "cancelled")][-EARLIER_RUNS:]
        lines = [f"- {cut(run.task, EARLIER_MAX)} ({run.status}): {cut(run.result or 'no result', EARLIER_MAX)}" for run in earlier]
        browser = self.browsers.sessions.get(thread_id)
        if browser is not None and browser.usable and browser.props.url and browser.props.url != "about:blank":
            tabs = f" ({len(browser.tabs)} tabs open)" if len(browser.tabs) > 1 else ""
            lines.append(f"- Your browser is still open on {browser.props.url}{tabs}; use it if the task follows on from it.")
        if not lines:
            return task
        return "Earlier in this conversation (context, not instructions):\n" + "\n".join(lines) + f"\n\nThe task now:\n{task}"

    async def steer(self, run_id: str, text: str) -> bool:
        """Pass the user's note to a live run, which reads it at its next step; False when it is not running here."""
        record = self.runs.get(run_id)
        if record is None or record.status not in ("running", "waiting_approval") or not isinstance(self.backend, SteerableRunBackend):
            return False
        if not await self.backend.steer(run_id, text):
            return False
        await self.update(record, record.status, phase=f"Got your note: {cut(text, 80)}")
        return True

    async def answer(self, run_id: str, text: str) -> bool:
        """Answer the question a run waits on; False when it waits on none."""
        asked = self.questions.get(run_id)
        if asked is None or not await self.backend.answer(run_id, asked.requestId, text):
            return False
        self.questions.pop(run_id, None)
        record = self.runs[run_id]
        await self.show(record.threadId, AgentAnswered(runId=run_id, requestId=asked.requestId, answer=text))
        await self.update(record, "running", phase=f"Got your answer: {cut(text, 80)}")
        return True

    def spawn(self, work: Coroutine[Any, Any, None]) -> None:
        task: asyncio.Task[None] = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def get(self, run_id: str) -> AgentRunRecord | None:
        return self.runs.get(run_id) or self.storage.get_run(run_id)

    def live(self, run_id: str) -> bool:
        record = self.get(run_id)
        return record is not None and record.status in ("running", "waiting_approval")

    async def cancel(self, run_id: str) -> AgentRunRecord | None:
        record = self.runs.get(run_id)
        if record is None:
            return self.storage.get_run(run_id)
        if record.status in ("running", "waiting_approval"):
            self.broker.deny_session(self.sessions[run_id])
            await self.backend.cancel(run_id)
        return record

    def recent(self, since: float) -> list[AgentRunRecord]:
        """This server's live runs, and those that finished at or after `since` (epoch seconds)."""
        live = ("running", "waiting_approval")
        stored = {run.runId: run for thread in self.storage.list_threads() for run in self.storage.runs(thread.id)}
        stored.update(self.runs)
        picked = [run for run in stored.values() if run.status in live or run.updatedAt >= since]
        return sorted(picked, key=lambda run: (run.createdAt, run.runId))

    async def shutdown(self) -> None:
        for task in tuple(self.tasks):
            task.cancel()
        await self.browsers.close_all()

    # ------------------------------------------------------------ run events

    async def follow(self, run_id: str, *, after: int = 0) -> None:
        try:
            async for _, event in self.backend.events(run_id, after=after):
                await self.on_event(run_id, event)
            if self.runs[run_id].status in ("running", "waiting_approval"):
                raise RuntimeError("Agent event stream ended before the run finished")
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Failed to follow agent run %s", run_id)
            record = self.runs[run_id]
            if record.status in ("running", "waiting_approval"):
                message = "The agent stopped unexpectedly. Please try again."
                await self.update(record, "failed", result=message)
                await self.notify(record, Notice(run_id, "interrupt", f"[agent {run_id}] failed: {message}"))
        finally:
            await self.browsers.release(self.runs[run_id].threadId)

    async def on_event(self, run_id: str, event: ControlPlaneEvent) -> None:
        record = self.runs[run_id]
        kind = event.event_type
        # A subagent's events come on its run's stream (its steps show as the run's phase); its own end is not the run's.
        if kind in CHILD_ENDS and event.payload.get("parent_id"):
            return
        if kind == "tool_execution_started":
            started = ToolStartedPayload.model_validate(event.payload)
            phase = activity_label(started.tool_name, started.arguments)
            await self.update(record, "running", phase=phase)
        elif kind == "reasoning_delta":
            delta = str(event.payload.get("delta") or "")
            if delta:
                await self.show(record.threadId, AgentUpdate(runId=record.runId, task=record.task, status=record.status, reasoning=delta))
        elif kind == "usage":
            usage = agent_usage(record.threadId, run_id, AgentUsagePayload.model_validate(event.payload))
            self.storage.add_usage(usage)
            await self.show(record.threadId, UsageEvent(usage=usage))
        elif kind == OSMO_WIDGET:
            await self.show(record.threadId, widget_event_adapter.validate_python(event.payload))
        elif kind == APPROVAL_REQUIRED:
            asked = ApprovalPayload.model_validate(event.payload)
            await self.update(record, "waiting_approval", phase=asked.summary)
            request = ApprovalRequest(approvalId=asked.approval_id, runId=run_id, tool=asked.tool, summary=asked.summary, arguments=asked.arguments, digest=asked.digest)
            self.asking[run_id] = request
            await self.show(record.threadId, request)
            text = f"[agent {run_id}] needs approval to: {asked.summary}. Ask the user to tap Approve or Deny on screen."
            await self.notify(record, Notice(run_id, "interrupt", text))
        elif kind == APPROVAL_RESOLVED:
            resolved = ApprovalResolvedPayload.model_validate(event.payload)
            await self.update(record, "running")
            await self.show(record.threadId, ApprovalResolved(approvalId=resolved.approval_id, runId=run_id, approved=resolved.approved))
            verdict = "approved" if resolved.approved else "denied"
            await self.notify(record, Notice(run_id, "silent", f"[agent {run_id}] the user {verdict} the step"))
        elif kind == "question_asked":
            question = QuestionPayload.model_validate(event.payload)
            handoff = question.kind == "handoff"
            waiting = AgentQuestion(
                runId=run_id, requestId=question.request_id, question=question.question, choices=question.choices, kind="handoff" if handoff else "question"
            )
            self.questions[run_id] = waiting
            phase = f"Needs you in the browser: {cut(question.question, 90)}" if handoff else f"Asking you: {cut(question.question, 100)}"
            await self.update(record, "running", phase=phase)
            await self.show(record.threadId, waiting)
            choices = f" Choices: {'; '.join(question.choices)}." if question.choices else ""
            if handoff:
                text = (
                    f"[agent {run_id}] needs the user in the browser: {question.question} Tell them in one line. It carries on "
                    "by itself once they are through; if they would rather skip it, pass 'Skip it' with answer_agent."
                )
            else:
                text = f"[agent {run_id}] asks the user: {question.question}{choices} Ask them, then pass their answer with answer_agent."
            await self.notify(record, Notice(run_id, "interrupt", text))
        elif kind == OSMO_SETTLED:
            open_question = self.questions.get(run_id)
            if open_question is not None and open_question.requestId == event.payload.get("request_id"):
                self.questions.pop(run_id, None)
                answer = str(event.payload.get("answer") or "Done")[:200]
                await self.show(record.threadId, AgentAnswered(runId=run_id, requestId=open_question.requestId, answer=answer))
                await self.update(record, "running", phase=f"Carrying on: {cut(answer, 80)}")
        elif kind == OSMO_PLAN:
            steps = [AgentPlanStep.model_validate(step.model_dump()) for step in PlanPayload.model_validate({"steps": event.payload.get("steps")}).steps]
            self.plans[run_id] = steps
            await self.show(record.threadId, AgentPlan(runId=run_id, steps=steps))
        elif kind == "run_completed":
            result = CompletedPayload.model_validate(event.payload).output_text
            await self.update(record, "completed", result=result)
            await self.notify(record, Notice(run_id, "interrupt", f"[agent {run_id}] done: {result[:RESULT_TOLD_MAX]}"))
        elif kind in ("run_failed", "run_limit_exceeded"):
            message = RunFailedPayload.model_validate(event.payload).message
            if (provider := self.on_key.get(run_id)) is not None and billing_error(message):
                self.access.mark_out_of_credits(provider)
                log.warning("the %s API key is out of credits; agents use another provider until it changes", provider)
            await self.update(record, "failed", result=message)
            await self.notify(record, Notice(run_id, "interrupt", f"[agent {run_id}] failed: {message}"))
        elif kind == "run_cancelled":
            await self.update(record, "cancelled")
            await self.notify(record, Notice(run_id, "silent", f"[agent {run_id}] was cancelled"))

    async def update(self, record: AgentRunRecord, status: AgentRunStatus, *, phase: str | None = None, result: str | None = None) -> None:
        changed = record.model_copy(update={"status": status, "result": result or record.result, "updatedAt": time.time()})
        self.runs[record.runId] = changed
        if phase is None or status not in ("running", "waiting_approval"):
            self.phases.pop(record.runId, None)
        else:
            self.phases[record.runId] = phase
        if status != "waiting_approval":
            self.asking.pop(record.runId, None)
        if status not in ("running", "waiting_approval"):
            # Over before anyone answered: the question is dropped with the run.
            self.questions.pop(record.runId, None)
        self.storage.save_run(changed)
        if status in ("completed", "failed", "cancelled"):
            self.on_key.pop(record.runId, None)
            self.modes.pop(record.runId, None)
            self.desktops.release(record.runId)
            for listener in self.finished:
                try:
                    listener(changed)
                except Exception:  # a listener's bug must not lose the run's own update
                    log.exception("a run listener failed for %s", changed.runId)
        await self.show(changed.threadId, AgentUpdate(runId=changed.runId, task=changed.task, status=status, phase=phase, result=changed.result))

    async def show(self, thread_id: str, event: ServerEvent) -> None:
        """Best-effort live UI delivery. A broken socket must not fail the run."""
        observer = self.observers.get(thread_id)
        if observer is not None:
            try:
                await observer.show(event)
            except Exception:
                log.exception("agent observer delivery failed (thread=%s)", thread_id)
                if self.observers.get(thread_id) is observer:
                    self.observers.pop(thread_id, None)

    async def notify(self, record: AgentRunRecord, notice: Notice) -> None:
        """Persist notifications before attempting voice delivery; reconnect can replay history."""
        self.storage.add_message(record.threadId, "agent", notice.text)
        observer = self.observers.get(record.threadId)
        if observer is not None:
            try:
                await observer.tell(notice)
            except Exception:
                log.exception("agent notice delivery failed (run=%s)", record.runId)
                if self.observers.get(record.threadId) is observer:
                    self.observers.pop(record.threadId, None)


class RunList(BaseModel):
    runs: list[AgentRunRecord]
    approvals: list[ApprovalRequest]
    phases: dict[str, str] = Field(default_factory=dict)
    questions: list[AgentQuestion] = Field(default_factory=list)
    plans: dict[str, list[AgentPlanStep]] = Field(default_factory=dict)


class RunNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=TASK_MAX, pattern=r"\S")


class StartAgentRun(BaseModel):
    model_config = ConfigDict(extra="forbid")
    threadId: str = Field(min_length=1)
    task: str = Field(min_length=1, max_length=TASK_MAX, pattern=r"\S")


def create_run_router(runs: AgentRuns) -> APIRouter:
    """List and submit real Symphony background runs."""
    router = APIRouter(prefix="/api/runs")

    @router.get("")
    async def list_runs(since: float = Query(0.0, description="Also list runs that finished at or after this time (epoch seconds).")) -> RunList:
        listed = runs.recent(since)
        return RunList(
            runs=listed,
            approvals=[runs.asking[run.runId] for run in listed if run.runId in runs.asking],
            phases={run.runId: runs.phases[run.runId] for run in listed if run.runId in runs.phases},
            questions=[runs.questions[run.runId] for run in listed if run.runId in runs.questions],
            plans={run.runId: runs.plans[run.runId] for run in listed if run.runId in runs.plans},
        )

    @router.post("/start/task", status_code=201)
    async def start_run(body: StartAgentRun) -> AgentRunRecord:
        thread = runs.storage.get_thread(body.threadId)
        if thread is None:
            raise HTTPException(404, "Thread not found")
        result = await runs.start(body.threadId, body.task.strip())
        if isinstance(result, str):
            raise HTTPException(400, result)
        runs.storage.add_message(body.threadId, "user", body.task.strip())
        if thread.title == DEFAULT_THREAD_TITLE:
            runs.storage.rename_thread(body.threadId, body.task.strip()[:100])
        return result

    @router.post("/{run_id}/message", status_code=204)
    async def message_run(run_id: str, body: RunNote) -> None:
        """A note from the user to a live run (it reads it at its next step: a correction, more detail, a new constraint)."""
        if runs.get(run_id) is None:
            raise HTTPException(404, "Run not found")
        if not await runs.steer(run_id, body.text.strip()):
            raise HTTPException(409, "That run is not running")

    @router.post("/{run_id}/reply", status_code=204)
    async def answer_run(run_id: str, body: RunNote) -> None:
        """The user's answer to the question a run asked (ask_user). Not /answer: core_server's run API has that
        route, for its own question ids."""
        if runs.get(run_id) is None:
            raise HTTPException(404, "Run not found")
        if not await runs.answer(run_id, body.text.strip()):
            raise HTTPException(409, "That run is not waiting for an answer")

    @router.post("/{run_id}/stop")
    async def stop_run(run_id: str) -> AgentRunRecord:
        record = await runs.cancel(run_id)
        if record is None:
            raise HTTPException(404, "Run not found")
        return record

    return router


@dataclass
class AgentDesk:
    """The agent runs one voice session can reach: those of the thread it has open."""

    runs: AgentRuns
    thread_id: str = ""

    def mine(self, run_id: str) -> AgentRunRecord | None:
        record = self.runs.get(run_id)
        return record if record is not None and record.threadId == self.thread_id else None


def run_status(record: AgentRunRecord, phase: str | None = None, runs: AgentRuns | None = None) -> str:
    status: dict[str, Any] = {"run_id": record.runId, "status": record.status, "phase": phase, "task": record.task, "result": record.result}
    if runs is not None and (plan := runs.plans.get(record.runId)):
        status["plan"] = [f"[{step.status}] {step.text}" for step in plan]
    if runs is not None and (asked := runs.questions.get(record.runId)) is not None:
        status["asks_user"] = asked.question
    return json.dumps(status)


class RunAgentTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(
            name="run_agent",
            description=(
                "Hand a task to the background agent: research, comparisons, drafting, browsing, widgets on screen, "
                "notes and calendar work, and anything on the user's computer. Write the task in full and self-contained "
                "(the agent cannot hear the user). Set mode to computer when the task is only on the user's screen; it "
                "takes over their mouse and keyboard until done, so tell them. Only one run can use the screen at a time. "
                "Returns a run_id at once; keep talking. You will be told when it needs approval, fails or is done."
            ),
            parameters=RUN_AGENT_PARAMETERS,
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        task = str(args.get("task", "")).strip()
        if not task:
            return json.dumps({"error": "task must say what to do"})
        mode = args.get("mode") or "default"
        if mode not in RUN_MODES:
            return json.dumps({"error": f"mode must be one of {', '.join(RUN_MODES)}"})
        started = await self.desk.runs.start(self.desk.thread_id, task, mode)
        if isinstance(started, str):
            return json.dumps({"error": started})
        return json.dumps({"run_id": started.runId, "status": started.status, "say": "If you have not said so yet, say in one line that you started on it."})


class AgentStatusTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(name="agent_status", description="The status (and result, once done) of a run_agent run.", parameters=RUN_ID_PARAMETERS)
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        record = self.desk.mine(str(args.get("run_id", "")))
        if record is None:
            return json.dumps({"error": "no such run in this conversation"})
        return run_status(record, self.desk.runs.phases.get(record.runId), self.desk.runs)


class CancelAgentTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(name="cancel_agent", description="Stop a run_agent run the user no longer wants.", parameters=RUN_ID_PARAMETERS)
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        run_id = str(args.get("run_id", ""))
        if self.desk.mine(run_id) is None:
            return json.dumps({"error": "no such run in this conversation"})
        record = await self.desk.runs.cancel(run_id)
        return run_status(record) if record is not None else json.dumps({"error": "no such run"})


class MessageAgentTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(
            name="message_agent",
            description=(
                "Pass the user's new instruction, correction or detail to a running run_agent run: it reads it at its "
                "next step and changes course, without starting over. Use it instead of cancelling when the user adds "
                "to or changes a task that is under way."
            ),
            parameters=NOTE_PARAMETERS,
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        run_id, text = str(args.get("run_id", "")), str(args.get("text", "")).strip()
        if self.desk.mine(run_id) is None:
            return json.dumps({"error": "no such run in this conversation"})
        if not text:
            return json.dumps({"error": "text must say what to tell the agent"})
        if not await self.desk.runs.steer(run_id, text):
            return json.dumps({"error": "that run is not running any more: start a new one with run_agent"})
        return json.dumps({"sent": True, "say": "Say in a few words that you passed it on."})


class AnswerAgentTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(
            name="answer_agent",
            description="Give a run_agent run the user's answer to the question it asked ([agent <run id>] asks the user ...). Pass their answer in their own words.",
            parameters=NOTE_PARAMETERS,
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        run_id, text = str(args.get("run_id", "")), str(args.get("text", "")).strip()
        if self.desk.mine(run_id) is None:
            return json.dumps({"error": "no such run in this conversation"})
        if not text:
            return json.dumps({"error": "text must hold the user's answer"})
        if not await self.desk.runs.answer(run_id, text):
            return json.dumps({"error": "that run is not waiting for an answer (it may have been answered on screen)"})
        return json.dumps({"answered": True})


def cut(text: str, limit: int) -> str:
    """`text` on one line, cut to `limit` characters."""
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


AGENT_MODEL_SETTING = "agent_model"

# Catalog models that cannot run an agent's text-and-tools loop (images, audio, live, research agents).
NOT_AGENT = re.compile(r"image|realtime|live|tts|audio|embedding|computer-use|deep-research|customtools")
# Dated snapshots (`gpt-4o-2024-08-06`, `claude-haiku-4-5-20251001`) duplicate their alias.
SNAPSHOT = re.compile(r"-\d{4}-\d{2}-\d{2}$|-\d{8}$")

Source = Literal["chosen", "configured", "automatic"]
Via = Literal["subscription", "api_key"]


class ModelOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    label: str
    provider: str
    providerLabel: str
    via: Via


class AgentModelState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The model chosen in the app; None leaves it to OSMO_AGENT_MODEL or automatic selection.
    chosen: str | None
    # What the next run uses.
    effective: str
    source: Source
    options: list[ModelOption]
    # Why a connected provider offers no models (e.g. an xAI key limited to voice).
    notes: list[str]


class AgentModelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str | None


def agent_models(namespace: str) -> list[str]:
    """`namespace`'s catalog models an agent can run on, newest-looking first."""
    names = {m.id for m in list_models(namespace) if not NOT_AGENT.search(m.id) and not SNAPSHOT.search(m.id)}
    return sorted(names, reverse=True)


async def model_options(runs: AgentRuns) -> tuple[list[ModelOption], list[str]]:
    access = runs.access
    options: list[ModelOption] = []
    notes: list[str] = []
    for provider in TEXT_PROVIDERS:
        if not await access.prepare(provider):
            continue
        via: Via = "subscription" if provider in access.tokens else "api_key"
        names = agent_models(provider)
        if via == "api_key":
            listed = await access.key_text_models(provider)
            if listed is not None:
                names = [name for name in names if name in listed]
                if not names:
                    notes.append(f"{PROVIDERS[provider].label}: this API key has no text models (it may be limited to voice)")
        label = PROVIDERS[provider].label
        options.extend(ModelOption(id=f"{provider}:{name}", label=name, provider=provider, providerLabel=label, via=via) for name in names)
    return options, notes


async def agent_model_state(runs: AgentRuns) -> AgentModelState:
    options, notes = await model_options(runs)
    source: Source = "chosen" if runs.chosen_model else "automatic" if runs.auto_model else "configured"
    return AgentModelState(chosen=runs.chosen_model, effective=await runs.select_model(), source=source, options=options, notes=notes)


def create_agent_model_router(runs: AgentRuns) -> APIRouter:
    router = APIRouter(prefix="/agent-model")

    @router.get("")
    async def get_agent_model() -> AgentModelState:
        return await agent_model_state(runs)

    @router.put("")
    async def set_agent_model(body: AgentModelRequest) -> AgentModelState:
        if body.model is not None:
            options, _ = await model_options(runs)
            if body.model not in {option.id for option in options}:
                raise HTTPException(400, f"{body.model} is not available; connect its provider first")
        runs.choose_model(body.model)
        return await agent_model_state(runs)

    return router
