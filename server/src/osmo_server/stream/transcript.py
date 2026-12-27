"""What a conversation says when it is read back from its log.

`transcript` is the conversation in words: what the user said, typed and tapped, what Osmo answered (up to the point
where the user cut in), and what background work reported. The chat's own view keeps more (cards, plans, waits) and is
built from the same events by the web app (clients/web/src/feed/feed.ts).

`notice_for` is how an event reads to the voice model, which hears about background work as short bracketed reports.
It is a pure function of the event: a new voice session told the thread so far hears exactly what an open one heard.
`interrupt` notices are spoken about as soon as the model is free; `silent` ones only join its context.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict

from osmo_server.protocol import (
    AgentSteer,
    AgentUpdate,
    BargeIn,
    InputRequested,
    InputResolved,
    StreamEvent,
    StreamItem,
    TranscriptDelta,
)

VOICE_RUN = "voice"
RESULT_TOLD_MAX = 4000

NoticeTag = Literal["interrupt", "silent"]
MessageRole = Literal["user", "assistant", "agent"]


@dataclass(frozen=True)
class Notice:

    run_id: str
    tag: NoticeTag
    text: str


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: int
    threadId: str
    role: MessageRole
    text: str
    createdAt: float
    interrupted: bool | None = None


def notice_for(event: StreamEvent) -> Notice | None:
    if isinstance(event, AgentUpdate):
        return _update_notice(event)
    if isinstance(event, InputRequested) and event.runId != VOICE_RUN:
        return Notice(event.runId, "interrupt", f"[agent {event.runId}] {_request_text(event)}")
    if isinstance(event, InputResolved) and event.runId != VOICE_RUN:
        told = _resolved_text(event)
        return Notice(event.runId, "silent", f"[agent {event.runId}] {told}") if told is not None else None
    if isinstance(event, AgentSteer) and event.state == "carried":
        return Notice(event.runId, "silent", f"[agent {event.runId}] finished before the user's note reached it; it is being done now as [agent {event.nextRunId}]")
    return None


def _update_notice(event: AgentUpdate) -> Notice | None:
    tag: NoticeTag = "silent" if event.quiet else "interrupt"
    if event.status == "completed":
        return Notice(event.runId, tag, f"[agent {event.runId}] done: {(event.result or '')[:RESULT_TOLD_MAX]}")
    if event.status == "failed":
        return Notice(event.runId, tag, f"[agent {event.runId}] failed: {event.result or ''}")
    if event.status == "cancelled":
        return Notice(event.runId, "silent", f"[agent {event.runId}] was cancelled")
    return None


def _request_text(event: InputRequested) -> str:
    if event.kind == "approval":
        return f"needs approval to: {event.prompt}. Ask the user to tap Approve or Deny on screen."
    if event.kind == "handoff":
        return (
            f"needs the user in the browser: {event.prompt} Tell them in one line. It carries on "
            "by itself once they are through; if they would rather skip it, pass 'Skip it' with answer_agent."
        )
    if event.kind == "secret":
        return (
            f"needs a secret from the user: {event.prompt} Ask them to type it in the box on screen, never to say it out loud. "
            "You never see it: do not ask for it, repeat it or pass it on."
        )
    choices = f" Choices: {'; '.join(event.choices)}." if event.choices else ""
    return f"asks the user: {event.prompt}{choices} Ask them, then pass their answer with answer_agent."


def _resolved_text(event: InputResolved) -> str | None:
    if event.outcome in ("approved", "denied"):
        return f"the user {event.outcome} the step"
    if event.outcome == "provided":
        return "the user gave the secret on screen; it is carrying on"
    if event.outcome == "declined":
        return "the user chose not to give the secret"
    return None


def transcript(items: Iterable[StreamItem]) -> list[Message]:
    said: list[Message] = []
    answers: dict[str, int] = {}
    for item in items:
        event = item.event
        if isinstance(event, TranscriptDelta) and event.final and event.text:
            if event.role == "assistant" and event.itemId is not None:
                answers[event.itemId] = len(said)
            said.append(Message(id=item.seq or 0, threadId=item.threadId, role=event.role, text=event.text, createdAt=item.at))
        elif isinstance(event, BargeIn) and event.itemId in answers:
            at = answers[event.itemId]
            said[at] = said[at].model_copy(update={"interrupted": True})
        elif (notice := notice_for(event)) is not None:
            said.append(Message(id=item.seq or 0, threadId=item.threadId, role="agent", text=notice.text, createdAt=item.at))
    return said
