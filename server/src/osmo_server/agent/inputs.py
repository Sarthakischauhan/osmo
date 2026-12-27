"""Waiting for the user: the one way anything in Osmo pauses until they answer.

A risky step that needs approval, a question only the user can answer, a step in the browser that is theirs to do and a
secret only they have are the same event with a different `kind`. `InputDesk.ask` sends the request, waits, and sends
how it ended; `POST /api/inputs/{id}` (and the voice assistant, for a question) answers it. The request and its end are
events of whoever asked, a background run or a voice turn, so they reach the event stream with everything else, in
order, and every screen shows the same wait and sees it close.

A wait always ends with an event: answered, timed out (`expired`) or stopped with its run (`cancelled`). A secret never
passes through here: the route hands it to the SecretDesk (agent/secrets.py), and the wait only learns that it was given.
"""

from __future__ import annotations

import asyncio
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

from osmo_server.agent.secrets import SecretDesk, SecretUse
from osmo_server.protocol import InputKind, InputOutcome

INPUT_REQUESTED = "osmo.input_requested"
INPUT_RESOLVED = "osmo.input_resolved"
ANSWER_MAX = 4000

OUTCOMES: dict[InputKind, frozenset[InputOutcome]] = {
    "approval": frozenset({"approved", "denied"}),
    "question": frozenset({"answered"}),
    "handoff": frozenset({"answered"}),
    "secret": frozenset({"provided", "declined"}),
}

Emit = Callable[[str, dict[str, Any]], Awaitable[None]]


class InputAsk(BaseModel):
    model_config = ConfigDict(extra="ignore")

    request_id: str = Field(default_factory=lambda: f"in-{secrets.token_hex(8)}")
    kind: InputKind
    prompt: str
    choices: list[str] = []
    tool: str | None = None
    arguments: str | None = None
    digest: str | None = None
    destination: str | None = None
    reason: str | None = None


class InputEnd(BaseModel):
    model_config = ConfigDict(extra="ignore")

    request_id: str
    kind: InputKind
    outcome: InputOutcome
    answer: str | None = None


@dataclass(frozen=True)
class Reply:

    outcome: InputOutcome
    text: str = ""


@dataclass(frozen=True)
class SecretFor:

    use: SecretUse
    site: str
    thread_id: str


@dataclass(frozen=True)
class Waiting:

    ask: InputAsk
    session_id: str
    reply: asyncio.Future[Reply]
    secret: SecretFor | None


class InputDesk:

    def __init__(self) -> None:
        self.waiting: dict[str, Waiting] = {}

    async def ask(self, emit: Emit, session_id: str, ask: InputAsk, timeout_s: float, *, secret: SecretFor | None = None) -> Reply:
        waiting = Waiting(ask, session_id, asyncio.get_running_loop().create_future(), secret)
        self.waiting[ask.request_id] = waiting
        reply = Reply("cancelled")
        try:
            await emit(INPUT_REQUESTED, ask.model_dump(exclude_none=True))
            async with asyncio.timeout(timeout_s):
                reply = await waiting.reply
        except TimeoutError:
            reply = Reply("expired")
        finally:
            self.waiting.pop(ask.request_id, None)
            end = InputEnd(request_id=ask.request_id, kind=ask.kind, outcome=reply.outcome, answer=reply.text or None)
            await emit(INPUT_RESOLVED, end.model_dump(exclude_none=True))
        return reply

    def reply(self, request_id: str, reply: Reply) -> bool:
        waiting = self.waiting.get(request_id)
        if waiting is None or waiting.reply.done() or reply.outcome not in OUTCOMES[waiting.ask.kind]:
            return False
        waiting.reply.set_result(reply)
        return True

    def dismiss(self, session_id: str) -> None:
        for waiting in tuple(self.waiting.values()):
            if waiting.session_id == session_id and not waiting.reply.done():
                waiting.reply.set_result(Reply("cancelled"))


class InputBody(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    approved: bool | None = None
    answer: str | None = Field(default=None, min_length=1, max_length=ANSWER_MAX, pattern=r"\S")
    secret: SecretStr | None = None
    remember: bool = False
    declined: bool = False

    @model_validator(mode="after")
    def one_reply(self) -> InputBody:
        given = [self.approved is not None, self.answer is not None, self.secret is not None, self.declined]
        if sum(given) != 1:
            raise ValueError("give one of approved, answer, secret or declined")
        return self

    def reply(self) -> Reply:
        if self.approved is not None:
            return Reply("approved" if self.approved else "denied")
        if self.answer is not None:
            return Reply("answered", self.answer.strip())
        return Reply("declined" if self.declined else "provided")


def create_input_router(desk: InputDesk, vault: SecretDesk) -> APIRouter:
    router = APIRouter(prefix="/api/inputs")

    @router.post("/{request_id}", status_code=204)
    async def answer_input(request_id: str, body: InputBody) -> None:
        waiting = desk.waiting.get(request_id)
        if waiting is None or waiting.reply.done():
            raise HTTPException(404, "Nothing is waiting for that any more")
        reply = body.reply()
        if reply.outcome not in OUTCOMES[waiting.ask.kind]:
            raise HTTPException(409, f"That is waiting for {waiting.ask.kind}, not for this kind of answer")
        if body.secret is not None and waiting.secret is not None:
            problem = vault.keep(waiting.secret.use, waiting.secret.site, waiting.secret.thread_id, body.secret, remember=body.remember)
            if problem is not None:
                raise HTTPException(400, problem)
        desk.reply(request_id, reply)

    return router
