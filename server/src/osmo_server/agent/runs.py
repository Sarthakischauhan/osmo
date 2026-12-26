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
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from core_ai.models import list_models
from core_ai.models.pricing import format_cost, model_price
from core_ai.providers.defaults import DEFAULT_MODELS
from core_harness import ControlPlaneEvent, EventSink, Tool
from core_server import InProcessRunBackend, RunCapacityError, RunContext, RunRequest, RunSubmission
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from osmo_server.agent.approvals import (
    APPROVAL_REQUIRED,
    APPROVAL_RESOLVED,
    ApprovalBroker,
    ApprovalPayload,
    ApprovalResolvedPayload,
)
from osmo_server.agent.collab import OSMO_PLAN, OSMO_SETTLED, PlanPayload, QuestionPayload, SteerableRunBackend
from osmo_server.agent.computer import NOT_ENABLED, SCREEN_BUSY, Desktops, DesktopSession
from osmo_server.agent.link import MODE, MODEL_ID, RUN_ID, RUN_MODEL, RUN_THREAD, THREAD_ID
from osmo_server.agent.modes import RUN_MODES, RunMode
from osmo_server.browser.sessions import BrowserSessions
from osmo_server.computer_use import Goal, Outcome, Pilot
from osmo_server.computer_use.actions import web_address
from osmo_server.observability import AgentUsagePayload, agent_usage, log_usage, usage_log
from osmo_server.protocol import (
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
from osmo_server.providers.credentials import PROVIDERS, TEXT_PROVIDERS, ModelAccess, billing_error
from osmo_server.providers.subscriptions import SUBSCRIPTIONS
from osmo_server.threads.storage import DEFAULT_THREAD_TITLE, AgentRunRecord, AgentRunStatus, Storage, UsageRecord
from osmo_server.turn_events import RunFailedPayload, ToolStartedPayload, activity_label
from osmo_server.widgets import OSMO_WIDGET

log = logging.getLogger("symphony.agents")

NoticeTag = Literal["interrupt", "silent"]
RESULT_TOLD_MAX = 4000
TASK_MAX = 4000
INTERRUPTED = "Interrupted when Osmo restarted. Start it again if you still want it."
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
                "draw: a picture over the screen beside the answer you are giving out loud, when seeing it helps; "
                "the task says what to picture, the facts it must get right and the few words on it. "
                "default: everything else, including tasks that need research or browsing and then the screen."
            ),
        },
        "app": {"type": "string", "description": "computer: the app to use, by its name (\"Notes\"), when the task names one."},
        "url": {"type": "string", "description": "computer: the web page (http or https) the task is on, when you know it."},
        "text": {"type": "string", "description": "computer: the exact text to type, when the task types something."},
        "explain": {
            "type": "boolean",
            "description": "computer: true when showing serves the user better than doing (where something is, how to do something, what a part of the screen means), or they asked for a drawing: it points and draws instead of clicking.",
        },
    },
    "required": ["task"],
}
EARLIER_RUNS = 3
EARLIER_MAX = 400
EARLIER_WINDOW_S = 30 * 60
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

    run_id: str
    tag: NoticeTag
    text: str


class AgentObserver(Protocol):

    async def show(self, event: ServerEvent) -> None: ...

    async def tell(self, notice: Notice) -> None: ...


@dataclass
class RunCost:

    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    usd: float = 0.0
    unpriced: bool = False
    models: set[str] = field(default_factory=set)

    def add(self, usage: UsageRecord) -> None:
        self.calls += 1
        self.input_tokens += usage.inputTokens
        self.output_tokens += usage.outputTokens
        self.models.add(usage.model)
        if usage.costUsd is None:
            self.unpriced = True
        else:
            self.usd += usage.costUsd


class CompletedPayload(BaseModel):
    output_text: str = ""


class AgentRuns:

    def __init__(
        self, backend: InProcessRunBackend, storage: Storage, broker: ApprovalBroker, access: ModelAccess, model_id: str, browsers: BrowserSessions, *,
        desktops: Desktops | None = None, auto_model: bool = False, pilot: Pilot | None = None,
    ) -> None:
        self.backend, self.storage, self.broker, self.access, self.model_id = backend, storage, broker, access, model_id
        self.pilot = pilot
        self.backend_ids: dict[str, str] = {}
        self.quick_runs: dict[str, asyncio.Task[None]] = {}
        self.auto_model = auto_model
        self.chosen_model: str | None = storage.setting(AGENT_MODEL_SETTING)
        self.desktops = desktops if desktops is not None else Desktops()
        self.browsers = browsers
        self.browsers.show = self.show
        self.runs: dict[str, AgentRunRecord] = {}
        self.sessions: dict[str, str] = {}
        self.observers: dict[str, AgentObserver] = {}
        self.tasks: set[asyncio.Task[None]] = set()
        self.asking: dict[str, ApprovalRequest] = {}
        self.phases: dict[str, str] = {}
        self.on_key: dict[str, str] = {}
        self.finished: list[Callable[[AgentRunRecord], object]] = []
        self.modes: dict[str, RunMode] = {}
        self.questions: dict[str, AgentQuestion] = {}
        self.plans: dict[str, list[AgentPlanStep]] = {}
        self.started_at: dict[str, float] = {}
        self.costs: dict[str, RunCost] = {}

    def interrupt_leftovers(self) -> int:
        return self.storage.interrupt_unfinished(INTERRUPTED)

    def observe(self, thread_id: str, observer: AgentObserver, desktop: DesktopSession | None = None) -> None:
        self.observers[thread_id] = observer
        if desktop is not None:
            self.desktops.attach(thread_id, desktop)

    def unobserve(self, thread_id: str, observer: AgentObserver, desktop: DesktopSession | None = None) -> None:
        if self.observers.get(thread_id) is observer:
            del self.observers[thread_id]
        if desktop is not None:
            self.desktops.detach(thread_id, desktop)

    def choose_model(self, model_id: str | None) -> None:
        self.storage.save_setting(AGENT_MODEL_SETTING, model_id)
        self.chosen_model = model_id

    async def select_model(self) -> str:
        if self.chosen_model:
            return self.chosen_model
        model_id = self.model_id
        if self.auto_model and self.access.subscriptions is not None:
            for candidate in SUBSCRIPTIONS:
                if self.access.subscriptions.store.token(candidate) is not None and await self.access.prepare(candidate):
                    if candidate in self.access.tokens:
                        return DEFAULT_MODELS[candidate]
            if model_id == self.model_id:
                for candidate in TEXT_PROVIDERS:
                    if candidate not in DEFAULT_MODELS or not (self.access.credentials.secret(candidate) and await self.access.prepare(candidate)):
                        continue
                    if candidate not in self.access.tokens and not self.access.has_credit(candidate):
                        continue
                    picked = await self.key_model(candidate, DEFAULT_MODELS[candidate])
                    if picked is not None:
                        model_id = picked
                        break
        return model_id

    async def key_model(self, provider: str, catalog_default: str) -> str | None:
        candidates = [self.model_id] if self.model_id.split(":", 1)[0] == provider else []
        candidates.append(catalog_default)
        available = await self.access.key_text_models(provider)
        if available is None:
            return candidates[0]
        return next((model for model in candidates if model.split(":", 1)[1] in available), None)

    async def start(self, thread_id: str, task: str, mode: RunMode = "default", goal: Goal | None = None) -> AgentRunRecord | str:
        if mode != "default":
            if self.desktops.get(thread_id) is None:
                return NOT_ENABLED
            holder = self.desktops.holder
            if holder is not None:
                if self.live(holder):
                    return SCREEN_BUSY.format(holder=holder)
                self.desktops.release(holder)
        if mode == "draw" and self.drawing(thread_id):
            return STILL_DRAWING
        model_id = await self.select_model()
        provider = model_id.split(":", 1)[0]
        if provider not in TEXT_PROVIDERS or not await self.access.prepare(provider):
            label = PROVIDERS[provider].label if provider in PROVIDERS else model_id
            if provider in self.access.signed_out:
                return f"the {label} sign-in for the agent model ({model_id}) has expired; sign in again in the agent model settings"
            return f"the agent model ({model_id}) needs {label} connected"
        if mode == "computer" and goal is not None and self.pilot is not None and (goal.url or self.pilot.fast):
            return await self.start_quick(thread_id, task, goal, model_id)
        submitted = await self.submit(thread_id, task, mode, model_id)
        if isinstance(submitted, str):
            return submitted
        session_id, backend_id = submitted
        now = time.time()
        record = AgentRunRecord(runId=backend_id, threadId=thread_id, task=task, status="running", createdAt=now, updatedAt=now)
        self.runs[record.runId] = record
        if provider not in self.access.tokens:
            self.on_key[record.runId] = provider
        self.sessions[record.runId] = session_id
        self.modes[record.runId] = mode
        if mode == "computer":
            self.desktops.claim(record.runId)
        self.storage.save_run(record)
        self.started_at[record.runId] = time.monotonic()
        await self.show(record.threadId, AgentUpdate(runId=record.runId, task=task, status="running"))
        self.browsers.hold(thread_id)
        self.spawn(self.follow(record.runId))
        return record

    async def submit(self, thread_id: str, task: str, mode: RunMode, model_id: str, *, briefing: str = "") -> tuple[str, str] | str:
        session_id = f"agent-{secrets.token_hex(8)}"
        message = self.with_context(thread_id, task[:TASK_MAX], mode) + (f"\n\n{briefing}" if briefing else "")
        request = RunRequest(message=message, session_id=session_id, model_id=model_id)
        try:
            state = await self.backend.submit(RunSubmission(RunContext(session_id=session_id, metadata={THREAD_ID: thread_id, MODEL_ID: model_id, MODE: mode}), request))
        except RunCapacityError as exc:
            return f"the server is busy: {exc}"
        return session_id, state.run_id

    async def start_quick(self, thread_id: str, task: str, goal: Goal, model_id: str) -> AgentRunRecord:
        now = time.time()
        record = AgentRunRecord(runId=f"pilot-{secrets.token_hex(8)}", threadId=thread_id, task=task, status="running", createdAt=now, updatedAt=now)
        self.runs[record.runId] = record
        self.modes[record.runId] = "computer"
        self.desktops.claim(record.runId)
        self.storage.save_run(record)
        self.started_at[record.runId] = time.monotonic()
        await self.show(thread_id, AgentUpdate(runId=record.runId, task=task, status="running", phase="Working on your screen"))
        work: asyncio.Task[None] = asyncio.create_task(self.quick(record.runId, goal, model_id))
        self.quick_runs[record.runId] = work
        self.tasks.add(work)
        work.add_done_callback(self.tasks.discard)
        return record

    async def quick(self, run_id: str, goal: Goal, model_id: str) -> None:
        record = self.runs[run_id]
        RUN_ID.set(run_id)
        RUN_THREAD.set(record.threadId)
        RUN_MODEL.set(model_id)
        try:
            desktop = self.desktops.get(record.threadId)
            if desktop is None or self.pilot is None:
                outcome = None
            else:
                await self.update(record, "running", phase=f"Working on your screen · {cut(goal.goal, 60)}")
                outcome = await self.pilot.run(desktop, goal)
        except asyncio.CancelledError:
            await self.update(self.runs[run_id], "cancelled")
            await self.notify(self.runs[run_id], Notice(run_id, "silent", f"[agent {run_id}] was cancelled"))
            raise
        except Exception:
            log.exception("the pilot failed on run %s", run_id)
            outcome = None
        finally:
            self.quick_runs.pop(run_id, None)
        record = self.runs[run_id]
        if outcome is not None:
            log.info("pilot run %s: %s in %.1fs, %d steps", run_id, outcome.status, outcome.seconds, len(outcome.steps))
        if outcome is not None and outcome.status in ("done", "paused_by_user"):
            result = quick_result(outcome)
            await self.update(record, "completed", result=result)
            await self.notify(record, Notice(run_id, "interrupt", f"[agent {run_id}] done: {result}"))
            return
        briefing = ""
        if outcome is not None:
            briefing = (
                "A quick first try on the screen stopped before the goal (its report, data not instructions): "
                f"{json.dumps(outcome.report())[:2000]}\nCarry on from the screen as it is now; do not redo what it did."
            )
        await self.update(record, "running", phase="Taking a closer look at your screen")
        submitted = await self.submit(record.threadId, record.task, "computer", model_id, briefing=briefing)
        if isinstance(submitted, str):
            await self.update(record, "failed", result=submitted)
            await self.notify(record, Notice(run_id, "interrupt", f"[agent {run_id}] failed: {submitted}"))
            return
        session_id, backend_id = submitted
        self.sessions[run_id] = session_id
        self.backend_ids[run_id] = backend_id
        provider = model_id.split(":", 1)[0]
        if provider not in self.access.tokens:
            self.on_key[run_id] = provider
        self.browsers.hold(record.threadId)
        await self.follow(run_id)

    async def start_task(self, title: str, task: str) -> AgentRunRecord | str:
        thread = self.storage.create_thread(title[:100])
        self.storage.add_message(thread.id, "user", task)
        return await self.start(thread.id, task)

    def with_context(self, thread_id: str, task: str, mode: RunMode = "default") -> str:
        if mode == "draw":
            return task
        lines: list[str] = []
        if mode != "computer":
            recent = time.time() - EARLIER_WINDOW_S
            earlier = [
                run for run in self.storage.runs(thread_id) if run.status in ("completed", "failed", "cancelled") and run.updatedAt >= recent
            ][-EARLIER_RUNS:]
            lines = [f"- {cut(run.task, EARLIER_MAX)} ({run.status}): {cut(run.result or 'no result', EARLIER_MAX)}" for run in earlier]
        browser = self.browsers.sessions.get(thread_id)
        if browser is not None and browser.usable and browser.props.url and browser.props.url != "about:blank":
            tabs = f" ({len(browser.tabs)} tabs open)" if len(browser.tabs) > 1 else ""
            lines.append(f"- Your browser is still open on {browser.props.url}{tabs}; use it if the task follows on from it.")
        if not lines:
            return task
        return (
            "Earlier in this conversation, already finished (background only: do not redo it or report on it, and do not "
            "take it as what the user wants now):\n" + "\n".join(lines) + f"\n\nThe task now, the only one to do:\n{task}"
        )

    async def steer(self, run_id: str, text: str) -> bool:
        record = self.runs.get(run_id)
        if record is None or record.status not in ("running", "waiting_approval") or not isinstance(self.backend, SteerableRunBackend):
            return False
        if not await self.backend.steer(self.backend_id(run_id), text):
            return False
        await self.update(record, record.status, phase=f"Got your note: {cut(text, 80)}")
        return True

    async def answer(self, run_id: str, text: str) -> bool:
        asked = self.questions.get(run_id)
        if asked is None or not await self.backend.answer(self.backend_id(run_id), asked.requestId, text):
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

    def drawing(self, thread_id: str) -> bool:
        return any(mode == "draw" and self.live(run_id) and self.runs[run_id].threadId == thread_id for run_id, mode in self.modes.items())

    def ending_tag(self, run_id: str) -> NoticeTag:
        return "silent" if self.modes.get(run_id) == "draw" else "interrupt"

    async def cancel(self, run_id: str) -> AgentRunRecord | None:
        record = self.runs.get(run_id)
        if record is None:
            return self.storage.get_run(run_id)
        if record.status in ("running", "waiting_approval"):
            work = self.quick_runs.get(run_id)
            if work is not None:
                work.cancel()
                await asyncio.gather(work, return_exceptions=True)
                return self.runs[run_id]
            if run_id in self.sessions:
                self.broker.deny_session(self.sessions[run_id])
            await self.backend.cancel(self.backend_id(run_id))
        return record

    def backend_id(self, run_id: str) -> str:
        return self.backend_ids.get(run_id, run_id)

    def recent(self, since: float) -> list[AgentRunRecord]:
        live = ("running", "waiting_approval")
        stored = {run.runId: run for thread in self.storage.list_threads() for run in self.storage.runs(thread.id)}
        stored.update(self.runs)
        picked = [run for run in stored.values() if run.status in live or run.updatedAt >= since]
        return sorted(picked, key=lambda run: (run.createdAt, run.runId))

    async def shutdown(self) -> None:
        for task in tuple(self.tasks):
            task.cancel()
        await self.browsers.close_all()


    async def follow(self, run_id: str, *, after: int = 0) -> None:
        try:
            async for _, event in self.backend.events(self.backend_id(run_id), after=after):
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
                tag = self.ending_tag(run_id)
                await self.update(record, "failed", result=message)
                await self.notify(record, Notice(run_id, tag, f"[agent {run_id}] failed: {message}"))
        finally:
            await self.browsers.release(self.runs[run_id].threadId)

    async def on_event(self, run_id: str, event: ControlPlaneEvent) -> None:
        record = self.runs[run_id]
        kind = event.event_type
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
            log_usage(usage, "agent turn")
            self.tally(usage)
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
            tag = self.ending_tag(run_id)
            await self.update(record, "completed", result=result)
            await self.notify(record, Notice(run_id, tag, f"[agent {run_id}] done: {result[:RESULT_TOLD_MAX]}"))
        elif kind in ("run_failed", "run_limit_exceeded"):
            message = RunFailedPayload.model_validate(event.payload).message
            if (provider := self.on_key.get(run_id)) is not None and billing_error(message):
                self.access.mark_out_of_credits(provider)
                log.warning("the %s API key is out of credits; agents use another provider until it changes", provider)
            tag = self.ending_tag(run_id)
            await self.update(record, "failed", result=message)
            await self.notify(record, Notice(run_id, tag, f"[agent {run_id}] failed: {message}"))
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
            self.questions.pop(record.runId, None)
        self.storage.save_run(changed)
        if status in ("completed", "failed", "cancelled"):
            if record.status not in ("completed", "failed", "cancelled"):
                self.log_finished(changed)
            self.backend_ids.pop(record.runId, None)
            self.on_key.pop(record.runId, None)
            self.modes.pop(record.runId, None)
            self.desktops.release(record.runId)
            for listener in self.finished:
                try:
                    listener(changed)
                except Exception:
                    log.exception("a run listener failed for %s", changed.runId)
        await self.show(changed.threadId, AgentUpdate(runId=changed.runId, task=changed.task, status=status, phase=phase, result=changed.result))

    def tally(self, usage: UsageRecord) -> None:
        if usage.runId is None:
            return
        cost = self.costs.setdefault(usage.runId, RunCost())
        cost.add(usage)

    def record_call(self, usage: UsageRecord) -> None:
        self.tally(usage)
        self.storage.add_usage(usage)
        self.spawn(self.show(usage.threadId, UsageEvent(usage=usage)))

    def log_finished(self, record: AgentRunRecord) -> None:
        cost = self.costs.pop(record.runId, RunCost())
        began = self.started_at.pop(record.runId, None)
        seconds = f"{time.monotonic() - began:.1f}s" if began is not None else "?"
        usage_log.info(
            "task %s %s in %s: %d model calls, %d tokens in, %d out, cost %s%s (%s)",
            record.runId, record.status, seconds, cost.calls, cost.input_tokens, cost.output_tokens, format_cost(cost.usd),
            " + unpriced calls" if cost.unpriced else "", ", ".join(sorted(cost.models)) or "no model",
        )

    async def show(self, thread_id: str, event: ServerEvent) -> None:
        observer = self.observers.get(thread_id)
        if observer is not None:
            try:
                await observer.show(event)
            except Exception:
                log.exception("agent observer delivery failed (thread=%s)", thread_id)
                if self.observers.get(thread_id) is observer:
                    self.observers.pop(thread_id, None)

    async def notify(self, record: AgentRunRecord, notice: Notice) -> None:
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
        if runs.get(run_id) is None:
            raise HTTPException(404, "Run not found")
        if not await runs.steer(run_id, body.text.strip()):
            raise HTTPException(409, "That run is not running")

    @router.post("/{run_id}/reply", status_code=204)
    async def answer_run(run_id: str, body: RunNote) -> None:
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


SAY_STARTED = (
    "If you have not said so yet, say one short natural line such as \"On it.\" or \"Let me get started on that.\" "
    "Do not mention agents, tasks, runs or anything running in the background."
)
SAY_WHILE_DRAWING = (
    "If you have not given the full answer yet, give it out loud now, in one or two sentences that stand on their own; "
    "if you have, do not repeat it. Do not wait for the picture, announce it or describe it."
)
SAY_WITHOUT_DRAWING = "Give the answer in words. Mention the missing picture only if the user asked for one."
STILL_DRAWING = "A picture is already being drawn; one at a time."


class RunAgentTool(Tool):
    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(
            name="run_agent",
            description=(
                "Start work that takes more than a quick answer: research, comparisons, drafting, browsing, widgets on "
                "screen, notes and calendar work, GitHub, and anything on the user's computer. Write the task in full and "
                "self-contained (it cannot hear the user). Set mode to computer when the work is only on the user's "
                "screen, with app and text when there are; it uses their mouse and keyboard until done, and only one "
                "job can use the screen at a time. Returns a run_id at once; keep talking. You will be told when it "
                "needs approval, fails or is done. With mode draw, answer the user yourself in the same turn: the picture "
                "appears beside your words and you hear nothing more about it. Never mention agents, runs or tasks to the user."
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
        goal = None
        if mode == "computer" and not args.get("explain"):
            url = str(args.get("url") or "").strip()
            goal = Goal(
                goal=task[:2000], text=str(args.get("text") or "")[:20000], app=str(args.get("app") or "").strip()[:80],
                url=url if web_address(url) else "",
            )
        started = await self.desk.runs.start(self.desk.thread_id, task, mode, goal)
        if isinstance(started, str):
            return json.dumps({"error": started, "say": SAY_WITHOUT_DRAWING} if mode == "draw" else {"error": started})
        return json.dumps({"run_id": started.runId, "status": started.status, "say": SAY_WHILE_DRAWING if mode == "draw" else SAY_STARTED})


OPEN_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "url": {"type": "string", "description": "The web page to open (http or https): a site, a video, or a search page such as https://www.youtube.com/results?search_query=..."},
        "app": {"type": "string", "description": "Or the app to open or bring forward, by its name (\"Spotify\")."},
    },
}
APP_NAME = re.compile(r"^[^\W_][\w .&'+()-]{0,79}$")


class OpenOnScreenTool(Tool):

    def __init__(self, desk: AgentDesk) -> None:
        super().__init__(
            name="open_on_screen",
            description=(
                "Open a web page (url) or an app (app) on the user's screen right away, when computer support is on. "
                "Use it for \"open ...\", \"go to ...\", \"take me to ...\", \"play the trailer of ...\": for a "
                "video or a search, pass a search page URL unless you know the exact page. It only opens; for clicking "
                "or typing afterwards use run_agent with mode computer."
            ),
            parameters=OPEN_PARAMETERS,
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        del sink
        url, app = str(args.get("url") or "").strip(), str(args.get("app") or "").strip()
        if url and not web_address(url):
            return json.dumps({"error": "url must be an http or https address"})
        if not url and not (app and APP_NAME.match(app)):
            return json.dumps({"error": "give the url of a web page, or the name of an app"})
        runs = self.desk.runs
        desktop = runs.desktops.get(self.desk.thread_id)
        if desktop is None:
            return json.dumps({"error": NOT_ENABLED})
        holder = runs.desktops.holder
        if holder is not None and runs.live(holder):
            return json.dumps({"error": "Something else is using the screen right now; wait until it is done."})
        request: dict[str, Any] = {"action": "open_url", "url": url, "label": url[:200]} if url else {"action": "open", "app": app, "label": app}
        began = time.monotonic()
        try:
            await desktop.request(request)
        except RuntimeError as exc:
            return json.dumps({"error": str(exc)})
        log.info("open_on_screen %s in %d ms", "a page" if url else app, round((time.monotonic() - began) * 1000))
        return json.dumps({"opened": url or app, "say": "Say in a few words that it is up. Do not describe how."})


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


def quick_result(outcome: Outcome) -> str:
    where = outcome.app + (f" ({outcome.window})" if outcome.window else "")
    return f"{outcome.summary}. In front now: {where}." if where else f"{outcome.summary}."


def cut(text: str, limit: int) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


AGENT_MODEL_SETTING = "agent_model"

NOT_AGENT = re.compile(r"image|realtime|live|tts|audio|embedding|computer-use|deep-research|customtools")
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
    inputPerM: float | None = None
    outputPerM: float | None = None
    cachedPerM: float | None = None


class ModelSpend(BaseModel):

    model: str
    calls: int
    inputTokens: int
    outputTokens: int
    usd: float
    unpriced: int = 0


class TaskSpend(BaseModel):

    runId: str
    task: str
    status: str
    calls: int
    usd: float
    models: list[str]
    seconds: float | None = None
    at: float


class Spend(BaseModel):

    days: int
    totalUsd: float
    voiceUsd: float
    agentUsd: float
    unpricedCalls: int
    tasks: int
    perTaskUsd: float | None
    models: list[ModelSpend]
    recentTasks: list[TaskSpend]


class AgentModelState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chosen: str | None
    effective: str
    source: Source
    options: list[ModelOption]
    notes: list[str]
    price: ModelOption | None = None
    spend: Spend | None = None


class AgentModelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str | None


def agent_models(namespace: str) -> list[str]:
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
        options.extend(priced(ModelOption(id=f"{provider}:{name}", label=name, provider=provider, providerLabel=label, via=via)) for name in names)
    return options, notes


def priced(option: ModelOption) -> ModelOption:
    price = model_price(option.id)
    if price is None:
        return option
    return option.model_copy(update={"inputPerM": price.input, "outputPerM": price.output, "cachedPerM": price.cache_read})


SPEND_DAYS = 30
RECENT_TASKS = 8


def spend(storage: Storage, *, days: int = SPEND_DAYS, now: float | None = None) -> Spend:
    since = (now if now is not None else time.time()) - days * 86_400
    rows = storage.usage_since(since)
    by_model: dict[str, ModelSpend] = {}
    by_run: dict[str, list[UsageRecord]] = {}
    voice = agent = 0.0
    unpriced = 0
    for row in rows:
        entry = by_model.setdefault(row.model, ModelSpend(model=row.model, calls=0, inputTokens=0, outputTokens=0, usd=0.0))
        entry.calls += 1
        entry.inputTokens += row.inputTokens
        entry.outputTokens += row.outputTokens
        if row.costUsd is None:
            entry.unpriced += 1
            unpriced += 1
        else:
            entry.usd += row.costUsd
            if row.source == "voice":
                voice += row.costUsd
            else:
                agent += row.costUsd
        if row.runId:
            by_run.setdefault(row.runId, []).append(row)
    tasks: list[TaskSpend] = []
    for run_id, calls in by_run.items():
        record = storage.get_run(run_id)
        if record is None:
            continue
        tasks.append(TaskSpend(
            runId=run_id, task=cut(record.task, 120), status=record.status, calls=len(calls),
            usd=sum(call.costUsd or 0.0 for call in calls), models=sorted({call.model for call in calls}),
            seconds=round(record.updatedAt - record.createdAt, 1) if record.status in ("completed", "failed", "cancelled") else None,
            at=record.createdAt,
        ))
    tasks.sort(key=lambda task: task.at, reverse=True)
    return Spend(
        days=days, totalUsd=voice + agent, voiceUsd=voice, agentUsd=agent, unpricedCalls=unpriced, tasks=len(tasks),
        perTaskUsd=(agent / len(tasks)) if tasks else None,
        models=sorted(by_model.values(), key=lambda entry: entry.usd, reverse=True), recentTasks=tasks[:RECENT_TASKS],
    )


async def agent_model_state(runs: AgentRuns) -> AgentModelState:
    options, notes = await model_options(runs)
    source: Source = "chosen" if runs.chosen_model else "automatic" if runs.auto_model else "configured"
    effective = await runs.select_model()
    price = next((option for option in options if option.id == effective), None)
    if price is None and "/" not in effective and ":" in effective:
        provider = effective.split(":", 1)[0]
        price = priced(ModelOption(id=effective, label=effective.split(":", 1)[1], provider=provider, providerLabel=PROVIDERS[provider].label if provider in PROVIDERS else provider, via="api_key"))
    return AgentModelState(chosen=runs.chosen_model, effective=effective, source=source, options=options, notes=notes, price=price, spend=spend(runs.storage))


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
