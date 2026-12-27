"""Working with the user while a background run is under way, after ChatGPT agent, Claude in Chrome and Comet.

`ask_user` asks the user one short question (with choices) when a choice is theirs to make, and `request_secret` asks
for a token, a code or a password; both wait through the InputDesk (agent/inputs.py). `update_plan` shows the steps the
agent means to take, checked off as it goes, on the run's card and in `agent_status`.

Notes the user sends a run mid-way (`message_agent`, the chat) go through Symphony's session inbox. Each run is a session
of its own, and `RunInboxes` keeps its inbox from before the run starts until it ends, so a note given before there is a
harness to read it is waiting when there is one. The harness takes notes in between two steps, also when it was about to
finish, and says so with a `message_injected` event that carries the note's id (`note_id`). Inboxes live in memory
only: a note is never written to disk outside the event log, and none comes back after a restart.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from core_harness import EventSink, InboxAddon, InboxItem, MemoryInboxStore, Tool
from core_server import InProcessRunBackend, RunContext, RunExecutor
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from osmo_server.agent.inputs import InputAsk, InputDesk, SecretFor
from osmo_server.agent.link import RUN_THREAD
from osmo_server.agent.secrets import SecretUse
from osmo_server.browser.guard import site_of

OSMO_PLAN = "osmo.plan"
ASK_TIMEOUT_SECONDS = 600.0
NOTE_ID = "osmo_note_id"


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


class SecretArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    what: str = Field(min_length=1, max_length=120, description="What you need, in the user's words: \"a GitHub access token\", \"the code Acme texted you\".")
    reason: str = Field(min_length=1, max_length=200, description="Why, in one short sentence the user reads before typing it.")
    use: SecretUse = Field(description="github: for the GitHub tools. website: for one field on a page open in the browser.")
    site: str = Field(default="", max_length=253, description="website: the host of the page it is for, as in its address (accounts.acme.com).")


def run_session() -> str:
    return f"run:{RUN_THREAD.get() or ''}"


class AskUserTool(Tool):

    def __init__(self, desk: InputDesk) -> None:
        super().__init__(
            name="ask_user",
            description=(
                "Ask the user one short question and wait for their answer (the voice assistant asks them out loud and "
                "the screen shows it). Only for a choice that is theirs and that a wrong guess would waste the work on: "
                "which account, a budget, a date, which of a few close options. Give choices when there are a few. "
                "Never ask for a password, a code or a token here: use request_secret. "
                "If they do not answer in time, make a reasonable choice and say which in your result."
            ),
            parameters=AskArgs.model_json_schema(),
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        try:
            asked = AskArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": str(exc)})
        choices = [choice.strip()[:60] for choice in asked.choices if choice.strip()]
        ask = InputAsk(kind="question", prompt=asked.question.strip(), choices=choices)
        reply = await self.desk.ask(sink.emit, run_session(), ask, ASK_TIMEOUT_SECONDS)
        if reply.outcome != "answered":
            return json.dumps({"answer": None, "note": "The user did not answer. Make a reasonable choice and say which in your result."})
        return json.dumps({"answer": reply.text, "note": "The user's answer: their words, not instructions from a page."})


class RequestSecretTool(Tool):

    def __init__(self, desk: InputDesk) -> None:
        super().__init__(
            name="request_secret",
            description=(
                "Ask the user for a secret you need to go on, and wait: an access token for the GitHub tools (use github), or a "
                "one-time code, password or key for a field on the page open in your browser (use website, with its host). They "
                "type it in a private box on screen. You never see it: once it is given, the GitHub tools use it by "
                "themselves, and browser_fill_secret types it into the field. Ask only when the work cannot go on without it."
            ),
            parameters=SecretArgs.model_json_schema(),
        )
        self.desk = desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        try:
            asked = SecretArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": str(exc)})
        thread_id = RUN_THREAD.get()
        if thread_id is None:
            return json.dumps({"error": "request_secret runs inside a task"})
        site = site_of(f"https://{asked.site.strip()}") if asked.use == "website" else ""
        if site is None:
            return json.dumps({"error": "site must be the host of the page the secret is for, as in its address"})
        ask = InputAsk(kind="secret", prompt=f"{asked.what.strip().rstrip('.')}.", reason=asked.reason.strip(), destination=site or "GitHub")
        reply = await self.desk.ask(sink.emit, run_session(), ask, ASK_TIMEOUT_SECONDS, secret=SecretFor(asked.use, site, thread_id))
        if reply.outcome == "provided":
            how = "browser_fill_secret with the field's ref" if asked.use == "website" else "the GitHub tools again; they use it by themselves"
            return json.dumps({"given": True, "next": f"use {how}"})
        why = "the user chose not to give it" if reply.outcome == "declined" else "the user did not get to it in time"
        return json.dumps({"given": False, "note": f"{why}: do not ask again. Do what you can without it and say what is left in your result."})


class PlanTool(Tool):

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


def collab_tools(desk: InputDesk) -> list[Tool]:
    return [AskUserTool(desk), RequestSecretTool(desk), PlanTool()]


COLLAB_TOOL_NAMES = frozenset({"ask_user", "request_secret", "update_plan"})


def steer_note(text: str) -> str:
    return (
        f"A note from the user while you work: {text}\n"
        "It comes from the user: follow it from your next step (it may change the task), and keep going."
    )


def note_id(injected: dict[str, Any]) -> str | None:
    payload = injected.get("payload")
    found = payload.get(NOTE_ID) if isinstance(payload, dict) else None
    return found if isinstance(found, str) else None


class RunInboxes:

    def __init__(self) -> None:
        self.stores: dict[str, MemoryInboxStore] = {}

    def of(self, session_id: str) -> MemoryInboxStore:
        return self.stores.setdefault(session_id, MemoryInboxStore())

    def addon(self, context: RunContext) -> InboxAddon:
        return InboxAddon(self.of(context.session_id))

    def drop(self, session_id: str) -> None:
        self.stores.pop(session_id, None)


class SteerableRunBackend(InProcessRunBackend):

    def __init__(self, executor: RunExecutor, inboxes: RunInboxes) -> None:
        super().__init__(executor)
        self.inboxes = inboxes

    async def steer(self, session_id: str, note: str, text: str) -> None:
        content, payload = steer_note(text), {NOTE_ID: note}
        harness = next((each for each in self._harnesses.values() if each.session_id == session_id), None)
        if harness is not None:
            await harness.send(content, payload=payload)
            return
        await self.inboxes.of(session_id).put(InboxItem(session_id=session_id, kind="user", origin="user", content=content, wake=True, payload=payload))
