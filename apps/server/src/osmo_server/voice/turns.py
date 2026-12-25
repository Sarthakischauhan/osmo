"""The voice turns of a session: reading what the voice model says and does, answer by answer.

The voice model answers on its own (server VAD). Each answer is shown and stored, and the tools it calls run and go
back to it with their results. Barge-in stops the speech only (never an agent run); a tool round started before it
does not ask for another answer.

What a voice session keeps of its conversation: the thread's messages, the utterances still awaiting their
transcript, the answers held back until those arrive, and the Langfuse turn of each utterance.

Transcription finishes after the answer has often started, so each utterance's bubble is opened when speech stops
and filled in later; an answer is stored only once every utterance it replies to is, so the stored thread reads in
the order things were said.

The voice model's quick tools: running a call (behind the same approval gate an agent run has) and the sink the
tools emit widgets, voice changes and music commands through.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import Awaitable, Callable, Coroutine, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, Protocol

from core_ai.voice import (
    AudioDelta,
    ResponseDone,
    SpeechStarted,
    SpeechStopped,
    TextDelta,
    ToolCall,
    UserTranscript,
    VoiceError,
    VoiceEvent,
    VoiceSession,
)
from core_harness import EventSink, Tool
from starlette.websockets import WebSocket, WebSocketDisconnect

from osmo_server import observability
from osmo_server.agent.approvals import (
    APPROVAL_REQUIRED,
    ApprovalAddon,
    ApprovalBroker,
    ApprovalPayload,
    ApprovalResolvedPayload,
)
from osmo_server.music.tools import OSMO_MUSIC
from osmo_server.protocol import (
    ApprovalRequest,
    ApprovalResolved,
    MusicCommand,
    OsmoState,
    ServerEvent,
    TranscriptDelta,
    VoiceErrorEvent,
    widget_event_adapter,
)
from osmo_server.storage import MessageRole, Storage
from osmo_server.turn_events import activity_label
from osmo_server.voice.catalog import OSMO_VOICE, Selection, SetVoiceArgs, VoiceModel
from osmo_server.voice.compat import ReasoningDelta
from osmo_server.widgets import OSMO_WIDGET

if TYPE_CHECKING:
    from osmo_server.voice.bridge import VoiceSwitch

log = logging.getLogger("symphony.voice")

# `state` detail telling the client to drop queued assistant audio immediately.
BARGE_IN = "barge-in"
# An utterance's bubble waits this long for its transcript (some never come: noise, a failed
# transcription, a closed voice session) before it is dropped.
UNHEARD_WAIT_S = 10.0
# Tools whose result needs no answer when the answer that called them already said something:
# "I'll look into it" is enough, and a second line after run_agent returns only repeats it. A picture (mode draw) is
# the exception: it goes with an answer, and what was said before the call may only have led up to it.
ANNOUNCED_TOOLS = frozenset({"run_agent"})


def announced(call: ToolCall) -> bool:
    if call.name not in ANNOUNCED_TOOLS:
        return False
    try:
        args = json.loads(call.arguments or "{}")
    except ValueError:
        return True
    return not (isinstance(args, dict) and args.get("mode") == "draw")


@dataclass
class Response:
    """One voice model response as read off the session."""

    # The answer's bubble in the browser: its deltas carry this id, and a `final` one ends it.
    item_id: str = field(default_factory=lambda: f"a-{secrets.token_hex(6)}")
    text: list[str] = field(default_factory=list)
    reasoning: list[str] = field(default_factory=list)
    calls: list[ToolCall] = field(default_factory=list)
    done: ResponseDone | None = None
    # Utterances still awaiting their transcript when the response began; stored after them.
    after: frozenset[str] | None = None


class TurnHost(Protocol):
    """What the turns need from the session that runs them (voice_bridge.VoiceBridge)."""

    voice: VoiceSession | None
    selection: Selection
    switch: VoiceSwitch

    async def emit(self, event: ServerEvent) -> None:
        """Send an event to the browser."""

    async def set_state(self, state: OsmoState, detail: str | None = None) -> None:
        """Tell the browser Osmo's state."""

    def spawn(self, work: Coroutine[Any, Any, None]) -> None:
        """Run `work` beside the session."""

    def model(self) -> VoiceModel:
        """The selected voice model."""

    async def title_from(self, text: str) -> None:
        """Name an untitled thread after the first thing said in it."""

    async def record_usage(self, done: ResponseDone) -> None:
        """Store and show what an answer used."""

    async def voice_lost(self) -> None:
        """The voice session ended on its own."""

    async def flush_notices(self) -> bool:
        """Deliver queued background-run notices when the active voice turn has finished."""


class VoiceTurns:
    """Reads one voice session's events and answers for as long as it is the session's voice."""

    def __init__(self, host: TurnHost, browser: WebSocket, transcript: Transcript, calls: VoiceToolCalls) -> None:
        self.host, self.browser, self.transcript, self.calls = host, browser, transcript, calls
        # Set while no answer is under way: model switches wait for it.
        self.idle = asyncio.Event()
        self.idle.set()
        # Bumped on every barge-in, so a tool round started before it does not ask for another answer.
        self.barge_ins = 0
        # Cancellation must also unblock a response reader if the provider omits response.done.
        self.response_task: asyncio.Task[Response] | None = None
        self.response_active = False
        # A model switch asked for by set_voice mid-answer; applied once the answer ends.
        self.swap_after_turn = False

    async def pump(self, voice: VoiceSession) -> None:
        """Handle the session's events until it closes; a session that closes on its own is lost."""
        async for event in voice.events():
            await self.on_voice_event(voice, event)
        if self.host.voice is voice:
            await self.host.voice_lost()

    async def cancel_response(self, voice: VoiceSession) -> None:
        """Stop the answer under way, including a reader waiting on a response.done that may never come."""
        await voice.cancel()
        if voice is self.host.voice and self.response_task is not None and self.response_active:
            self.response_task.cancel()

    async def cut_off(self, voice: VoiceSession) -> None:
        """Barge in on the answer under way: stop it, and keep a tool round already running from asking for another."""
        self.barge_ins += 1
        await self.cancel_response(voice)

    async def on_voice_event(self, voice: VoiceSession, event: VoiceEvent) -> None:
        """React to speech starting and stopping, transcripts, audio and errors."""
        if isinstance(event, SpeechStarted):
            log.debug("voice VAD speech_started")
            self.idle.clear()
            # Barge-in: stop the speech (never an agent run) and tell the client to flush its
            # playback queue now (a plain `listening` at the end of a turn must not cut audio off).
            await self.cut_off(voice)
            await self.host.set_state("listening", BARGE_IN)
        elif isinstance(event, SpeechStopped):
            log.debug("voice VAD speech_stopped")
            self.idle.clear()
            utterance = self.transcript.next_utterance()
            self.transcript.unheard.append(utterance)
            self.transcript.open_trace(utterance, self.host.model(), self.host.selection.voice)
            await self.host.emit(TranscriptDelta(role="user", text="", itemId=utterance))
            self.host.spawn(self.expire(utterance))
            await self.host.set_state("thinking")
        elif isinstance(event, UserTranscript):
            log.debug("voice transcript received (chars=%d)", len(event.text))
            utterance = self.transcript.unheard.pop(0) if self.transcript.unheard else self.transcript.next_utterance()
            await self.host.emit(TranscriptDelta(role="user", text=event.text, itemId=utterance, final=True))
            if event.text:
                self.transcript.record("user", event.text)
                await self.host.title_from(event.text)
            self.transcript.finish_trace(utterance, event.text)
            self.transcript.store_held()
            if not event.text:
                # Noise, not words: drop whatever the model started saying about it.
                await self.cancel_response(voice)
                await self.turn_over()
        elif isinstance(event, AudioDelta):
            await self.host.set_state("speaking")
            try:
                await self.browser.send_bytes(event.audio)
            except (WebSocketDisconnect, RuntimeError):
                log.info("browser gone while sending audio")
        elif isinstance(event, VoiceError):
            log.error("voice model error: %s", event.message)
            await self.host.emit(VoiceErrorEvent(code="provider_error", message="Voice provider reported an error. Try reconnecting your voice session."))

    async def expire(self, utterance: str) -> None:
        """Close an utterance's bubble when its transcript never comes."""
        await asyncio.sleep(UNHEARD_WAIT_S)
        if self.transcript.forget(utterance):
            log.warning("speech was detected but transcript was not received before timeout (utterance=%s)", utterance)
            await self.host.emit(TranscriptDelta(role="user", text="", itemId=utterance, final=True))
            await self.host.emit(VoiceErrorEvent(code="transcript_timeout", message="Speech was detected, but transcription did not arrive. Please try again."))
            await self.host.set_state("listening", "Speech was detected, but transcription did not arrive.")

    async def answer(self, voice: VoiceSession) -> None:
        """Read the session's responses in order for as long as it is open: show and store each
        answer, and run the tools it calls, asking for the next answer with their results."""
        while self.host.voice is voice:
            task = asyncio.create_task(self.read_response(voice))
            self.response_task = task
            try:
                response = await task
            except asyncio.CancelledError:
                current = asyncio.current_task()
                if current is not None and current.cancelling():
                    raise
                continue
            finally:
                if self.response_task is task:
                    self.response_task = None
                    self.response_active = False
            if response.done is None or self.host.voice is not voice:
                return
            await self.host.record_usage(response.done)
            if response.text:
                text = "".join(response.text)
                self.transcript.note_answer(response.after, text)
                self.transcript.hold(response.after or frozenset(), text)
            if response.calls and response.done.error is None:
                await self.run_tools(voice, response.calls, spoke=bool(response.text))
            else:
                await self.turn_over()

    async def read_response(self, voice: VoiceSession) -> Response:
        """Read one response off the session, showing its text and reasoning as they come."""
        response = Response()
        async for event in voice.response():
            self.response_active = True
            if response.after is None:
                response.after = frozenset(self.transcript.unheard)
            if isinstance(event, TextDelta):
                response.text.append(event.text)
                await self.host.emit(TranscriptDelta(role="assistant", text=event.text, itemId=response.item_id))
            elif isinstance(event, ReasoningDelta):
                response.reasoning.append(event.text)
                await self.host.emit(TranscriptDelta(role="assistant", text="", reasoning=event.text, itemId=response.item_id))
            elif isinstance(event, ToolCall):
                response.calls.append(event)
            else:
                response.done = event
        if response.text or response.reasoning:
            await self.host.emit(
                TranscriptDelta(
                    role="assistant",
                    text="".join(response.text),
                    reasoning="".join(response.reasoning) or None,
                    itemId=response.item_id,
                    final=True,
                )
            )
        return response

    async def run_tools(self, voice: VoiceSession, calls: list[ToolCall], *, spoke: bool) -> None:
        """Run an answer's tool calls and hand the results back, asking for the next answer unless that would repeat it."""
        self.idle.clear()
        barge_ins = self.barge_ins
        for call in calls:
            await voice.add_tool_result(call.call_id, await self.calls.run(call))
        if self.barge_ins != barge_ins:
            return  # the user spoke meanwhile: the answer server VAD starts for that sees the results
        if spoke and all(announced(call) for call in calls):
            await self.turn_over()
        else:
            await voice.respond()

    async def turn_over(self) -> None:
        """No answer is under way: apply a deferred model switch, and go back to listening."""
        self.idle.set()
        if self.swap_after_turn:
            self.swap_after_turn = False
            await self.host.switch.apply_swap("tool")
        await self.host.set_state("listening")
        await self.host.flush_notices()

    async def ask(self, voice: VoiceSession) -> None:
        """Ask the model for an answer now."""
        self.idle.clear()
        await voice.respond()


# A thread is titled from its first utterance, cut to this length.
TITLE_FROM_SPEECH_MAX = 60


def conversation_title(text: str) -> str | None:
    """A short title from the first line of a conversation, or None when there is nothing to name it with."""
    line = " ".join(text.split())
    if not line:
        return None
    cut = line[:TITLE_FROM_SPEECH_MAX].rsplit(" ", 1)[0] if len(line) > TITLE_FROM_SPEECH_MAX and " " in line[:TITLE_FROM_SPEECH_MAX] else line[:TITLE_FROM_SPEECH_MAX]
    title = cut.strip(" \t.,;:!?-—–")
    return title or None


class Transcript:
    """The conversation of one voice session on its thread (`thread_id`; nothing is stored while it is None)."""

    def __init__(self, storage: Storage, instructions: str) -> None:
        self.storage, self.instructions = storage, instructions
        self.thread_id: str | None = None
        self.utterances = 0
        # Ended utterances whose transcript has not arrived, oldest first.
        self.unheard: list[str] = []
        # The open Langfuse turn, keyed by utterance id. Closed when its transcript is stored.
        self.traces: dict[str, Any] = {}
        # Answers held back from storage until the utterances they reply to are stored.
        self.held: list[tuple[frozenset[str], str]] = []

    def record(self, role: MessageRole, text: str) -> None:
        """Store one message on the thread."""
        if self.thread_id is not None:
            self.storage.add_message(self.thread_id, role, text)

    def next_utterance(self) -> str:
        """A new utterance id (the id of its bubble in the browser)."""
        self.utterances += 1
        return f"u{self.utterances}"

    def forget(self, utterance: str) -> bool:
        """Give up on an utterance's transcript; False when it had already arrived."""
        if utterance not in self.unheard:
            return False
        self.unheard.remove(utterance)
        self.store_held()
        return True

    def history(self) -> list[tuple[Any, str]]:
        """The thread so far, as (role, text) for a trace."""
        if self.thread_id is None:
            return []
        return [(message.role, message.text) for message in self.storage.messages(self.thread_id)]

    def open_trace(self, utterance: str, model: VoiceModel, voice: str) -> None:
        """Start the turn before its transcript exists. The transcript fills the input later."""
        if not observability.enabled() or utterance in self.traces:
            return
        context = observability.turn(
            session_id=self.thread_id,
            user_text="",
            instructions=self.instructions,
            history=self.history(),
            model=observability.model_name(model),
            voice=voice,
        )
        span, generation = context.__enter__()
        self.traces[utterance] = (context, span, generation)

    def finish_trace(self, utterance: str, user_text: str) -> None:
        """Close an utterance's turn with what was said."""
        open_trace = self.traces.pop(utterance, None)
        if open_trace is None:
            return
        context, span, generation = open_trace
        if span is not None:
            span.update(input=user_text)
        if generation is not None:
            generation.update(input=observability.messages(self.instructions, self.history(), user_text))
        context.__exit__(None, None, None)

    def note_answer(self, after: frozenset[str] | None, text: str) -> None:
        """The answer belongs to the utterance it replies to, which is still open."""
        utterance = next((item for item in (after or ()) if item in self.traces), None)
        if utterance is None:
            return
        _, span, generation = self.traces[utterance]
        if span is not None:
            span.update(output=text)
        if generation is not None:
            generation.update(output=text)

    def hold(self, after: frozenset[str], text: str) -> None:
        """An answer to store once the utterances in `after` are stored (now, when they all are)."""
        self.held.append((after, text))
        self.store_held()

    def store_held(self) -> None:
        """Store held answers, in order, once nothing they reply to is still unheard."""
        while self.held and not self.held[0][0].intersection(self.unheard):
            self.record("assistant", self.held.pop(0)[1])

    def flush_held(self) -> None:
        """The voice session is over: transcripts still owed will not come, so store the held answers now."""
        for _, text in self.held:
            self.record("assistant", text)
        self.held.clear()


# The run id a voice tool's approval card carries: it belongs to the voice session, not to an agent run.
VOICE_RUN = "voice"
# A voice tool waits this long for the user's Approve / Deny; the voice turn is held meanwhile, so it is shorter than a run's.
VOICE_APPROVAL_TIMEOUT_S = 120.0
# What a tool's error and output keep in its trace.
TRACE_OUTPUT_MAX = 4000

Emit = Callable[[ServerEvent], Awaitable[None]]
SetState = Callable[[OsmoState, str | None], Awaitable[None]]
Configure = Callable[[SetVoiceArgs, Literal["client", "tool"]], Awaitable[Selection | str]]


class VoiceToolSink(EventSink):
    """The sink a voice tool runs with: widget and voice events go straight to the browser."""

    def __init__(self, emit: Emit, transcript: Transcript, configure: Configure) -> None:
        super().__init__()
        self.show, self.transcript, self.configure = emit, transcript, configure

    async def deliver(self, event_type: str, payload: dict[str, Any]) -> None:
        """Route one tool event to the browser, the transcript or the voice settings."""
        if event_type == OSMO_WIDGET:
            await self.show(widget_event_adapter.validate_python(payload))
        elif event_type == OSMO_VOICE:
            await self.configure(SetVoiceArgs.model_validate(payload), "tool")
        elif event_type == OSMO_MUSIC:
            await self.show(MusicCommand.model_validate(payload))


def tool_output(result: Any) -> str:
    """A tool's result as the text the voice model gets back."""
    return result if isinstance(result, str) else json.dumps(result, default=str)


class VoiceToolCalls:
    """Runs the voice model's tool calls. The risky ones (vault_write, ...) wait on the user exactly as an agent run's do."""

    def __init__(
        self,
        tools: Sequence[Tool],
        *,
        broker: ApprovalBroker,
        approval_tools: frozenset[str],
        session_id: str,
        sink: EventSink,
        emit: Emit,
        set_state: SetState,
    ) -> None:
        self.tools = {tool.name: tool for tool in tools}
        self.approvals = ApprovalAddon(broker, session_id, approval_tools, VOICE_APPROVAL_TIMEOUT_S)
        self.sink, self.emit, self.set_state = sink, emit, set_state

    async def run(self, call: ToolCall) -> str:
        """Run one call and return its result (or `{"error": ...}`) for the model."""
        log.info("voice requested tool %s", call.name)
        tool = self.tools.get(call.name)
        if tool is None:
            return json.dumps({"error": f"unknown tool {call.name}"})
        try:
            args = json.loads(call.arguments or "{}")
        except json.JSONDecodeError:
            return json.dumps({"error": "arguments must be a JSON object"})
        if not isinstance(args, dict):
            return json.dumps({"error": "arguments must be a JSON object"})
        await self.set_state("working", activity_label(call.name, args))
        refused = await self.approvals.before_tool(tool_name=call.name, arguments=args, emit=self.approval_event)
        if refused is not None:
            return json.dumps({"error": refused})
        with observability.tool_call(call.name, args) as observation:
            try:
                result = tool_output(await tool.execute(sink=self.sink, args=args))
            except Exception as exc:  # a tool failure is the model's to explain, as in a harness run
                log.warning("voice tool %s failed: %s", call.name, exc)
                result = json.dumps({"error": str(exc) or type(exc).__name__})
                if observation is not None:
                    observation.update(level="ERROR", status_message=type(exc).__name__)
            if observation is not None:
                observation.update(output=result[:TRACE_OUTPUT_MAX])
            return result

    async def approval_event(self, kind: str, payload: dict[str, Any]) -> None:
        """A voice tool's approval, as the same feed card an agent run's approval gets."""
        if kind == APPROVAL_REQUIRED:
            asked = ApprovalPayload.model_validate(payload)
            await self.emit(ApprovalRequest(approvalId=asked.approval_id, runId=VOICE_RUN, tool=asked.tool, summary=asked.summary, arguments=asked.arguments, digest=asked.digest))
        else:
            resolved = ApprovalResolvedPayload.model_validate(payload)
            await self.emit(ApprovalResolved(approvalId=resolved.approval_id, runId=VOICE_RUN, approved=resolved.approved))
