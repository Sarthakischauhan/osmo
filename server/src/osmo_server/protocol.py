"""Osmo wire protocol (browser <-> server), mirroring packages/composer/src/protocol.ts.

Two channels, with one job each:

- `StreamEvent`: everything that happens in a conversation (what was said, runs, plans, waits for the user, steering,
  barge-in, widgets). It goes on the event stream (osmo_server/stream), which saves it and serves it to every
  screen at `GET /api/events` inside a `StreamItem`.
- `SessionEvent` and `ClientEvent`: one voice session's socket (`/ws`). It carries what belongs to that connection
  only: audio (binary PCM16 frames), the session's state, voice and model, and requests to the device it runs on.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from osmo_server.threads.storage import AgentRunStatus, ThreadRecord, UsageRecord
from osmo_server.voice.catalog import Effort, Selection, VoiceModel

OsmoState = Literal["idle", "listening", "thinking", "speaking", "working"]


class _Event(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SessionStart(_Event):
    type: Literal["session.start"]
    voice: str | None = None
    model: str | None = None
    effort: Effort | None = None
    threadId: str | None = None


class SessionConfigure(_Event):

    type: Literal["session.configure"]
    model: str = Field(min_length=1)
    voice: str = Field(min_length=1)
    effort: Effort | None = None


class VoicePreviewRequest(_Event):
    type: Literal["voice.preview"]
    requestId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    voice: str = Field(min_length=1)


class SessionEnd(_Event):
    type: Literal["session.end"]


class Interrupt(_Event):
    type: Literal["interrupt"]
    by: Literal["voice", "tap"] = "tap"


class WidgetAction(_Event):
    type: Literal["widget.action"]
    id: str = Field(min_length=1)
    action: str = Field(min_length=1)
    value: str | None = None


class BrowserClick(_Event):

    type: Literal["browser.click"]
    id: str = Field(min_length=1)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class BrowserScroll(_Event):

    type: Literal["browser.scroll"]
    id: str = Field(min_length=1)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    deltaX: float
    deltaY: float


class BrowserKey(_Event):

    type: Literal["browser.key"]
    id: str = Field(min_length=1)
    key: str = Field(min_length=1)
    code: str
    keyCode: int = Field(ge=0)


class BrowserTakeover(_Event):

    type: Literal["browser.takeover"]
    id: str = Field(min_length=1)
    user: bool


class BrowserClose(_Event):

    type: Literal["browser.close"]
    id: str = Field(min_length=1)


class DesktopConfigure(_Event):
    type: Literal["desktop.configure"]
    enabled: bool


class DesktopResult(_Event):
    type: Literal["desktop.result"]
    requestId: str = Field(min_length=1, max_length=64)
    result: dict[str, Any] | None = None
    error: str | None = Field(default=None, max_length=2000)


class DesktopFrame(_Event):

    type: Literal["desktop.frame"]
    image: str = Field(min_length=1, max_length=3_000_000)
    width: int = Field(gt=0, le=8192)
    height: int = Field(gt=0, le=8192)
    motion: float = Field(ge=0, le=1)
    keyframe: bool = False


class DesktopUser(_Event):

    type: Literal["desktop.user"]
    kind: Literal["pointer"] = "pointer"


class DesktopRequest(_Event):
    type: Literal["desktop.request"] = "desktop.request"
    requestId: str
    action: dict[str, Any]


class Track(_Event):

    id: str
    source: Literal["local", "spotify"]
    title: str
    artist: str
    album: str | None = None
    durationMs: int | None = None
    art: str | None = None
    url: str | None = None
    uri: str | None = None

    def label(self) -> str:
        return f"{self.title} by {self.artist}" if self.artist else self.title


class MusicCommand(_Event):

    type: Literal["music.command"] = "music.command"
    action: Literal["play", "pause", "resume", "next", "previous", "volume", "handoff"]
    query: str | None = Field(default=None, max_length=200)
    tracks: list[Track] = []
    volume: int | None = Field(default=None, ge=0, le=100)


class MusicState(_Event):

    type: Literal["music.state"]
    playing: bool
    track: Track | None = None
    positionMs: int = Field(default=0, ge=0)
    volume: int = Field(default=80, ge=0, le=100)
    error: str | None = None


ClientEvent = Annotated[
    Union[
        SessionStart,
        SessionEnd,
        Interrupt,
        WidgetAction,
        BrowserClick,
        BrowserScroll,
        BrowserKey,
        BrowserClose,
        BrowserTakeover,
        MusicState,
        SessionConfigure,
        VoicePreviewRequest,
        DesktopConfigure,
        DesktopResult,
        DesktopFrame,
        DesktopUser,
    ],
    Field(discriminator="type"),
]
client_event_adapter: TypeAdapter[ClientEvent] = TypeAdapter(ClientEvent)


class StateEvent(_Event):
    type: Literal["state"] = "state"
    state: OsmoState
    detail: str | None = None


class VoiceErrorEvent(_Event):

    type: Literal["voice.error"] = "voice.error"
    code: Literal["transcript_timeout", "provider_error"]
    message: str


SaidVia = Literal["voice", "typed", "tap"]


class TranscriptDelta(_Event):
    type: Literal["transcript.delta"] = "transcript.delta"
    role: Literal["user", "assistant"]
    text: str
    itemId: str | None = None
    final: bool | None = None
    reasoning: str | None = None
    via: SaidVia | None = None
    display: str | None = None


class BargeIn(_Event):

    type: Literal["barge_in"] = "barge_in"
    by: Literal["voice", "tap"]
    itemId: str


class RenderedWidget(_Event):
    id: str
    type: str
    props: dict[str, Any]


class WidgetRender(_Event):

    type: Literal["widget.render"] = "widget.render"
    widget: RenderedWidget


class WidgetUpdate(_Event):
    type: Literal["widget.update"] = "widget.update"
    id: str
    patch: dict[str, Any]


class ModelsEvent(_Event):

    type: Literal["models"] = "models"
    models: list[VoiceModel]
    selection: Selection


class VoiceConfigured(_Event):

    type: Literal["voice.configured"] = "voice.configured"
    selection: Selection
    source: Literal["client", "tool"]
    error: str | None = None


class VoicePreviewResult(_Event):

    type: Literal["voice.preview"] = "voice.preview"
    requestId: str
    model: str
    voice: str
    audio: str | None = None
    error: str | None = None


WidgetEvent = Annotated[Union[WidgetRender, WidgetUpdate], Field(discriminator="type")]
widget_event_adapter: TypeAdapter[WidgetEvent] = TypeAdapter(WidgetEvent)

class ThreadEvent(_Event):

    type: Literal["thread"] = "thread"
    thread: ThreadRecord


class AgentUpdate(_Event):

    type: Literal["agent.update"] = "agent.update"
    runId: str
    task: str
    status: AgentRunStatus
    phase: str | None = None
    reasoning: str | None = None
    result: str | None = None
    quiet: bool | None = None


class AgentPlanStep(BaseModel):
    text: str
    status: Literal["pending", "active", "done", "skipped"]


class AgentPlan(_Event):

    type: Literal["agent.plan"] = "agent.plan"
    runId: str
    steps: list[AgentPlanStep]


SteerState = Literal["queued", "delivered", "carried", "dropped"]
Delivery = Literal["steer", "queue"]


class AgentSteer(_Event):

    type: Literal["agent.steer"] = "agent.steer"
    steerId: str
    runId: str
    text: str
    via: SaidVia
    delivery: Delivery
    state: SteerState
    nextRunId: str | None = None


InputKind = Literal["approval", "question", "handoff", "secret"]
InputOutcome = Literal["approved", "denied", "answered", "provided", "declined", "expired", "cancelled"]


class InputRequested(_Event):

    type: Literal["input.requested"] = "input.requested"
    requestId: str
    runId: str
    kind: InputKind
    prompt: str
    choices: list[str] = []
    tool: str | None = None
    arguments: str | None = None
    digest: str | None = None
    destination: str | None = None
    reason: str | None = None


class InputResolved(_Event):

    type: Literal["input.resolved"] = "input.resolved"
    requestId: str
    runId: str
    kind: InputKind
    outcome: InputOutcome
    answer: str | None = None


class UsageEvent(_Event):

    type: Literal["usage"] = "usage"
    usage: UsageRecord


SessionEvent = Union[
    StateEvent,
    VoiceErrorEvent,
    ModelsEvent,
    VoiceConfigured,
    VoicePreviewResult,
    ThreadEvent,
    DesktopRequest,
    MusicCommand,
]

StreamEvent = Annotated[
    Union[
        StateEvent,
        TranscriptDelta,
        BargeIn,
        WidgetRender,
        WidgetUpdate,
        ThreadEvent,
        AgentUpdate,
        AgentPlan,
        AgentSteer,
        InputRequested,
        InputResolved,
        UsageEvent,
    ],
    Field(discriminator="type"),
]
stream_event_adapter: TypeAdapter[StreamEvent] = TypeAdapter(StreamEvent)


class StreamItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seq: int | None = None
    threadId: str
    at: float
    event: StreamEvent
