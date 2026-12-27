"""Where every live run stands, folded from the event stream.

`RunBoard` listens to the stream and keeps, per run, what the user would see on its card right now: the phase, the
plan, what it is waiting for the user to do and which of their notes have not reached it. Nothing sets these directly:
a run changes them by publishing an event, so `GET /api/runs`, `agent_status` and every screen agree.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from osmo_server.protocol import (
    AgentPlan,
    AgentPlanStep,
    AgentSteer,
    AgentUpdate,
    InputKind,
    InputRequested,
    InputResolved,
    StreamItem,
)
from osmo_server.threads.storage import LIVE_STATUSES


@dataclass
class RunState:

    phase: str | None = None
    plan: list[AgentPlanStep] = field(default_factory=list)
    inputs: dict[str, InputRequested] = field(default_factory=dict)
    steers: dict[str, AgentSteer] = field(default_factory=dict)


class RunBoard:

    def __init__(self) -> None:
        self.states: dict[str, RunState] = {}

    def of(self, run_id: str) -> RunState:
        return self.states.get(run_id) or RunState()

    def waiting_for(self, run_id: str, *kinds: InputKind) -> InputRequested | None:
        return next((asked for asked in self.of(run_id).inputs.values() if not kinds or asked.kind in kinds), None)

    def queued(self, run_id: str) -> list[AgentSteer]:
        return list(self.of(run_id).steers.values())

    def apply(self, item: StreamItem) -> None:
        event = item.event
        if isinstance(event, AgentUpdate):
            if event.reasoning is not None:
                return
            state = self._state(event.runId)
            if event.status in LIVE_STATUSES:
                state.phase = event.phase
            else:
                self.states[event.runId] = RunState(plan=state.plan)
        elif isinstance(event, AgentPlan):
            self._state(event.runId).plan = event.steps
        elif isinstance(event, InputRequested):
            self._state(event.runId).inputs[event.requestId] = event
        elif isinstance(event, InputResolved):
            self._state(event.runId).inputs.pop(event.requestId, None)
        elif isinstance(event, AgentSteer):
            steers = self._state(event.runId).steers
            if event.state == "queued":
                steers[event.steerId] = event
            else:
                steers.pop(event.steerId, None)

    def _state(self, run_id: str) -> RunState:
        return self.states.setdefault(run_id, RunState())
