"""Osmo wire protocol (browser <-> Symphony), mirroring packages/osmo-composer/src/protocol.ts.

Binary frames are PCM16 audio; text frames are the JSON events below.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from symphony_server.storage import AgentRunStatus, ThreadRecord, UsageRecord
from symphony_server.voice.catalog import Effort, Selection, VoiceModel

OsmoState = Literal["idle", "listening", "thinking", "speaking", "working"]


class _Event(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SessionStart(_Event):
    type: Literal["session.start"]
    voice: str | None = None
    model: str | None = None
    effort: Effort | None = None
    # Continue a stored thread (its messages are replayed into the voice session); a new one when unset.
    threadId: str | None = None


class SessionConfigure(_Event):
    """The picker's commit: switch model, voice and reasoning effort."""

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


class WidgetAction(_Event):
    type: Literal["widget.action"]
    id: str = Field(min_length=1)
    action: str = Field(min_length=1)
    value: str | None = None


class BrowserClick(_Event):
    """The user clicked the browser widget's page. `x` and `y` are where, as fractions (0 to 1) of the displayed page."""

    type: Literal["browser.click"]
    id: str = Field(min_length=1)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class BrowserScroll(_Event):
    """The user scrolled the browser widget's page by `deltaX` and `deltaY` (a WheelEvent's, in pixels) at `x`, `y` (as in `browser.click`)."""

    type: Literal["browser.scroll"]
    id: str = Field(min_length=1)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    deltaX: float
    deltaY: float


class BrowserKey(_Event):
    """The user pressed a key with the browser widget's page focused; `key`, `code` and `keyCode` are a KeyboardEvent's."""

    type: Literal["browser.key"]
    id: str = Field(min_length=1)
    key: str = Field(min_length=1)
    code: str
    keyCode: int = Field(ge=0)


class BrowserTakeover(_Event):
    """The user takes the thread's browser over (`user`) from the agent, or hands it back."""

    type: Literal["browser.takeover"]
    id: str = Field(min_length=1)
    user: bool


class BrowserClose(_Event):
    """The user closed the thread's browser."""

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
    """A frame of the screen stream (computer_use.stream): the primary display, base64 JPEG, sent while computer support
    is on whenever it changed (`motion`: how much of the screen, 0..1) or as a keyframe of a still screen."""

    type: Literal["desktop.frame"]
    image: str = Field(min_length=1, max_length=3_000_000)
    width: int = Field(gt=0, le=8192)
    height: int = Field(gt=0, le=8192)
    motion: float = Field(ge=0, le=1)
    keyframe: bool = False


class DesktopUser(_Event):
    """The user moved the pointer while computer support was on (not the agent): the screen is theirs first."""

    type: Literal["desktop.user"]
    kind: Literal["pointer"] = "pointer"


class DesktopRequest(_Event):
    type: Literal["desktop.request"] = "desktop.request"
    requestId: str
    action: dict[str, Any]


class Track(_Event):
    """Something the app can play: a local file (`url`) or a Spotify track (`uri`)."""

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
    """`music.command`: what the app's player should do. `play` plays `tracks[0]` and queues the rest."""

    type: Literal["music.command"] = "music.command"
    action: Literal["play", "pause", "resume", "next", "previous", "volume", "handoff"]
    query: str | None = Field(default=None, max_length=200)
    tracks: list[Track] = []
    volume: int | None = Field(default=None, ge=0, le=100)


class MusicState(_Event):
    """`music.state` from the app: what its player is doing."""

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
    """A recoverable voice/transcription failure, surfaced to the client instead of hidden in server logs."""

    type: Literal["voice.error"] = "voice.error"
    code: Literal["transcript_timeout", "provider_error"]
    message: str


class TranscriptDelta(_Event):
    type: Literal["transcript.delta"] = "transcript.delta"
    role: Literal["user", "assistant"]
    text: str
    # Each utterance and each answer carries an id, one bubble per id (like a chat SDK's text part):
    # deltas append, and the `final` one carries the whole text (empty when nothing was said). An
    # utterance's empty delta opens its bubble when speech stops.
    itemId: str | None = None
    final: bool | None = None
    reasoning: str | None = None


class RenderedWidget(_Event):
    id: str
    type: str
    props: dict[str, Any]


class WidgetRender(_Event):
    """Spec payload (id, type, props), nested because `type` is the discriminator."""

    type: Literal["widget.render"] = "widget.render"
    widget: RenderedWidget


class WidgetUpdate(_Event):
    type: Literal["widget.update"] = "widget.update"
    id: str
    patch: dict[str, Any]


class ModelsEvent(_Event):
    """The voice model registry the picker shows, plus the server's current selection."""

    type: Literal["models"] = "models"
    models: list[VoiceModel]
    selection: Selection


class VoiceConfigured(_Event):
    """The session's model/voice/effort changed (picker commit or the `set_voice` tool)."""

    type: Literal["voice.configured"] = "voice.configured"
    selection: Selection
    source: Literal["client", "tool"]
    # Set when the change was rejected or failed; `selection` is then what is still in effect.
    error: str | None = None


class VoicePreviewResult(_Event):
    """Answer to a `voice.preview` request: base64 PCM16 24 kHz mono, about 2 s, or an error."""

    type: Literal["voice.preview"] = "voice.preview"
    requestId: str
    model: str
    voice: str
    audio: str | None = None
    error: str | None = None


WidgetEvent = Annotated[Union[WidgetRender, WidgetUpdate], Field(discriminator="type")]
# The payload of an `osmo.widget` run event (see widgets.py).
widget_event_adapter: TypeAdapter[WidgetEvent] = TypeAdapter(WidgetEvent)

class ThreadEvent(_Event):
    """The stored thread this session reads and writes (sent on start and when its title changes)."""

    type: Literal["thread"] = "thread"
    thread: ThreadRecord


class AgentUpdate(_Event):
    """A background agent run started by `run_agent` changed status or phase."""

    type: Literal["agent.update"] = "agent.update"
    runId: str
    task: str
    status: AgentRunStatus
    phase: str | None = None
    reasoning: str | None = None
    result: str | None = None


class AgentPlanStep(BaseModel):
    text: str
    status: Literal["pending", "active", "done", "skipped"]


class AgentPlan(_Event):
    """A background run showed (or updated) its plan: the steps it means to take and where it is."""

    type: Literal["agent.plan"] = "agent.plan"
    runId: str
    steps: list[AgentPlanStep]


class AgentQuestion(_Event):
    """A background run asks the user something and waits (`POST /api/runs/{runId}/reply`, or `answer_agent`).
    `kind` is "handoff" when it waits for the user to do a step in the browser (a bot check, a sign-in)."""

    type: Literal["agent.question"] = "agent.question"
    runId: str
    requestId: str
    question: str
    choices: list[str] = []
    kind: Literal["question", "handoff"] = "question"


class AgentAnswered(_Event):
    """A run's question was answered (here or on another screen): its prompt goes away."""

    type: Literal["agent.answered"] = "agent.answered"
    runId: str
    requestId: str
    answer: str


class ApprovalRequest(_Event):
    """An agent run waits for the user to approve a risky step (`POST /api/approvals/{approvalId}`)."""

    type: Literal["approval.request"] = "approval.request"
    approvalId: str
    runId: str
    tool: str
    summary: str
    # All of the step's arguments (JSON) and their SHA-256.
    arguments: str
    digest: str


class ApprovalResolved(_Event):
    type: Literal["approval.resolved"] = "approval.resolved"
    approvalId: str
    runId: str
    approved: bool


class UsageEvent(_Event):
    """A voice response or agent turn on this thread used tokens (observability.py); the usage dialog ticks."""

    type: Literal["usage"] = "usage"
    usage: UsageRecord


ServerEvent = Union[
    StateEvent,
    VoiceErrorEvent,
    TranscriptDelta,
    WidgetRender,
    WidgetUpdate,
    ModelsEvent,
    VoiceConfigured,
    VoicePreviewResult,
    ThreadEvent,
    AgentUpdate,
    AgentPlan,
    AgentQuestion,
    AgentAnswered,
    ApprovalRequest,
    ApprovalResolved,
    DesktopRequest,
    UsageEvent,
    MusicCommand,
]
