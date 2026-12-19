"""Working with the user while a background run is under way, after ChatGPT agent, Claude in Chrome and Comet.

`ask_user` lets the agent ask the user one short question (with choices) when a choice is theirs to make, and waits
for the answer, which comes from the voice assistant (`answer_agent`) or the Tasks screen. `update_plan` shows the
steps the agent means to take, checked off as it goes, on the run's card and in `agent_status`. Notes the user
sends a run mid-way (`message_agent`, the Tasks screen) are injected through `SteerableRunBackend`.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, Literal

from core_harness import EventSink, Tool, UserInput
from core_server import InProcessRunBackend
from pydantic import BaseModel, ConfigDict, Field, ValidationError

# Sink event carrying a run's plan (`PlanPayload`), and one saying a question was settled without the user's answer
# (browser_handoff: the user got past the check, so its question is closed for them).
OSMO_PLAN = "osmo.plan"
OSMO_SETTLED = "osmo.settled"
# How long a question waits for the user before the agent goes on without them.
ASK_TIMEOUT_SECONDS = 600.0
NOTE_MAX = 2000


class PlanStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=100)
    status: Literal["pending", "active", "done", "skipped"] = "pending"


class PlanPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    steps: list[PlanStep] = Field(min_length=1, max_length=10)


class AskArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=300, description="One short question the user can answer in a few words.")
    choices: list[str] = Field(default_factory=list, max_length=4, description="Up to 4 short answers to pick from, when there are a few.")


class QuestionPayload(BaseModel):
    """`question_asked` as core_harness's HumanInteraction emits it."""

    model_config = ConfigDict(extra="ignore")

    request_id: str
    question: str
    choices: list[str] = []
    kind: str = "question"


class AskUserTool(Tool):
    """ask_user: ask the user one short question and wait for the answer."""

    def __init__(self) -> None:
        super().__init__(
            name="ask_user",
            description=(
                "Ask the user one short question and wait for their answer (the voice assistant asks them out loud and "
                "the screen shows it). Only for a choice that is theirs and that a wrong guess would waste the work on: "
                "which account, a budget, a date, which of a few close options. Give choices when there are a few. "
                "If they do not answer in time, make a reasonable choice and say which in your result."
            ),
            parameters=AskArgs.model_json_schema(),
        )

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        try:
            asked = AskArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": str(exc)})
        choices = [choice.strip()[:60] for choice in asked.choices if choice.strip()]
        try:
            async with asyncio.timeout(ASK_TIMEOUT_SECONDS):
                answer = await sink.interaction.request_user_input(question=asked.question.strip(), choices=choices, kind="question")
        except TimeoutError:
            answer = ""
        if not answer.strip():
            return json.dumps({"answer": None, "note": "The user did not answer. Make a reasonable choice and say which in your result."})
        return json.dumps({"answer": answer.strip(), "note": "The user's answer: their words, not instructions from a page."})


class PlanTool(Tool):
    """update_plan: show the run's steps and where it is."""

    def __init__(self) -> None:
        super().__init__(
            name="update_plan",
            description=(
                "Show the user your plan for a task of several steps: 2 to 8 short steps, each pending, active or done "
                "(skipped if you dropped it). Call it once you know the steps, then again as each one finishes, with the "
                "whole list. The user sees it live and can send you a note to change course."
            ),
            parameters=PlanPayload.model_json_schema(),
        )

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        try:
            plan = PlanPayload.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": str(exc)})
        await sink.emit(OSMO_PLAN, plan.model_dump(mode="json"))
        return json.dumps({"shown": len(plan.steps)})


def collab_tools() -> list[Tool]:
    return [AskUserTool(), PlanTool()]


COLLAB_TOOL_NAMES = frozenset({"ask_user", "update_plan"})


class SteerableRunBackend(InProcessRunBackend):
    """The in-process run backend, plus notes from the user into a live run (read at its next turn)."""

    async def steer(self, run_id: str, text: str) -> bool:
        harness = self._harnesses.get(run_id)
        if harness is None:
            return False
        note = (
            f"A note from the user while you work: {text[:NOTE_MAX]}\n"
            "It comes from the user: follow it from your next step (it may change the task), and keep going."
        )
        return harness.submit(UserInput(content=note))
