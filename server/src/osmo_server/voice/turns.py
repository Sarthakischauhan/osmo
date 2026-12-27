"""The voice turns of a session: reading what the voice model says and does, answer by answer.

The voice model answers on its own (server VAD). Everything said goes on the event stream: partial text live, and
each finished utterance and answer saved, which is what the chat and the next voice session read back. The tools it
calls run and go back to it with their results.

Barge-in, talking over Osmo or tapping it quiet, stops the speech only (never an agent run); a tool round started
before it does not ask for another answer. What Osmo had said so far is saved as its answer, followed by a `barge_in`
event that names it, so the transcript shows where the user cut in instead of losing the answer.

Transcription finishes after the answer has often started, so each utterance's bubble is opened when speech stops
and filled in later; an answer is saved only once every utterance it replies to is, so the log reads in the order
things were said.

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
from osmo_server.agent.approvals import ApprovalAddon
from osmo_server.agent.inputs import INPUT_REQUESTED, InputAsk, InputDesk, InputEnd
from osmo_server.agent.runs import input_requested, input_resolved
from osmo_server.music.tools import OSMO_MUSIC
from osmo_server.protocol import (
    BargeIn,
    MusicCommand,
    OsmoState,
    SaidVia,
    SessionEvent,
    StreamEvent,
    TranscriptDelta,
    VoiceErrorEvent,
    widget_event_adapter,
)
from osmo_server.stream.hub import EventStream
from osmo_server.stream.transcript import VOICE_RUN, transcript
from osmo_server.turn_events import activity_label
from osmo_server.voice.catalog import OSMO_VOICE, Selection, SetVoiceArgs, VoiceModel
from osmo_server.voice.compat import ReasoningDelta
from osmo_server.widgets import OSMO_WIDGET

if TYPE_CHECKING:
    from osmo_server.voice.bridge import VoiceSwitch

log = logging.getLogger("symphony.voice")

BARGE_IN = "barge-in"
UNHEARD_WAIT_S = 10.0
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

    item_id: str = field(default_factory=lambda: f"a-{secrets.token_hex(6)}")
    text: list[str] = field(default_factory=list)
    reasoning: list[str] = field(default_factory=list)
    calls: list[ToolCall] = field(default_factory=list)
    done: ResponseDone | None = None
    after: frozenset[str] | None = None

    def finished(self) -> TranscriptDelta:
        return TranscriptDelta(role="assistant", text="".join(self.text), reasoning="".join(self.reasoning) or None, itemId=self.item_id, final=True)


class TurnHost(Protocol):

    voice: VoiceSession | None
    selection: Selection
    switch: VoiceSwitch

    async def emit(self, event: SessionEvent) -> None:
        pass

    def say(self, event: StreamEvent) -> None:
        pass

    async def set_state(self, state: OsmoState, detail: str | None = None) -> None:
        pass

    def spawn(self, work: Coroutine[Any, Any, None]) -> object:
        pass

    def model(self) -> VoiceModel:
        pass

    async def title_from(self, text: str) -> None:
        pass

    async def record_usage(self, done: ResponseDone) -> None:
        pass

    async def voice_lost(self) -> None:
        pass

    async def flush_notices(self) -> bool:
        pass


class VoiceTurns:

    def __init__(self, host: TurnHost, browser: WebSocket, transcript: Transcript, calls: VoiceToolCalls) -> None:
        self.host, self.browser, self.transcript, self.calls = host, browser, transcript, calls
        self.idle = asyncio.Event()
        self.idle.set()
        self.barge_ins = 0
        self.response_task: asyncio.Task[Response] | None = None
        self.response_active = False
        self.speaking: Response | None = None
        self.last_answer: str | None = None
        self.swap_after_turn = False

    async def pump(self, voice: VoiceSession) -> None:
        async for event in voice.events():
            await self.on_voice_event(voice, event)
        if self.host.voice is voice:
            await self.host.voice_lost()

    async def cancel_response(self, voice: VoiceSession) -> None:
        await voice.cancel()
        if voice is self.host.voice and self.response_task is not None and self.response_active:
            self.response_task.cancel()

    async def cut_off(self, voice: VoiceSession, by: Literal["voice", "tap"], *, heard: bool = True) -> None:
        self.barge_ins += 1
        cut = self.speaking if voice is self.host.voice and self.response_active else None
        await self.cancel_response(voice)
        if cut is not None and cut.text:
            self.speaking = self.last_answer = None
            self.transcript.note_answer(cut.after, "".join(cut.text))
            self.transcript.hold(cut.after or frozenset(), cut.finished(), BargeIn(by=by, itemId=cut.item_id))
            return
        last, self.last_answer = self.last_answer, None
        if heard and last is not None:
            self.host.say(BargeIn(by=by, itemId=last))

    async def on_voice_event(self, voice: VoiceSession, event: VoiceEvent) -> None:
        if isinstance(event, SpeechStarted):
            log.debug("voice VAD speech_started")
            self.idle.clear()
            await self.cut_off(voice, "voice", heard=False)
            await self.host.set_state("listening", BARGE_IN)
        elif isinstance(event, SpeechStopped):
            log.debug("voice VAD speech_stopped")
            self.idle.clear()
            utterance = self.transcript.next_utterance()
            self.transcript.unheard.append(utterance)
            self.transcript.open_trace(utterance, self.host.model(), self.host.selection.voice)
            self.host.say(TranscriptDelta(role="user", text="", itemId=utterance))
            self.host.spawn(self.expire(utterance))
            await self.host.set_state("thinking")
        elif isinstance(event, UserTranscript):
            log.debug("voice transcript received (chars=%d)", len(event.text))
            utterance = self.transcript.unheard.pop(0) if self.transcript.unheard else self.transcript.next_utterance()
            self.host.say(TranscriptDelta(role="user", text=event.text, itemId=utterance, final=True, via="voice"))
            if event.text:
                await self.host.title_from(event.text)
            self.transcript.finish_trace(utterance, event.text)
            self.transcript.store_held()
            if not event.text:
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
        await asyncio.sleep(UNHEARD_WAIT_S)
        if self.transcript.forget(utterance):
            log.warning("speech was detected but transcript was not received before timeout (utterance=%s)", utterance)
            self.host.say(TranscriptDelta(role="user", text="", itemId=utterance, final=True))
            await self.host.emit(VoiceErrorEvent(code="transcript_timeout", message="Speech was detected, but transcription did not arrive. Please try again."))
            await self.host.set_state("listening", "Speech was detected, but transcription did not arrive.")

    async def answer(self, voice: VoiceSession) -> None:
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
                self.transcript.note_answer(response.after, "".join(response.text))
                self.transcript.hold(response.after or frozenset(), response.finished())
                self.last_answer = response.item_id
            if response.calls and response.done.error is None:
                await self.run_tools(voice, response.calls, spoke=bool(response.text))
            else:
                await self.turn_over()

    async def read_response(self, voice: VoiceSession) -> Response:
        response = self.speaking = Response()
        async for event in voice.response():
            self.response_active = True
            if response.after is None:
                response.after = frozenset(self.transcript.unheard)
            if isinstance(event, TextDelta):
                response.text.append(event.text)
                self.host.say(TranscriptDelta(role="assistant", text=event.text, itemId=response.item_id))
            elif isinstance(event, ReasoningDelta):
                response.reasoning.append(event.text)
                self.host.say(TranscriptDelta(role="assistant", text="", reasoning=event.text, itemId=response.item_id))
            elif isinstance(event, ToolCall):
                response.calls.append(event)
            else:
                response.done = event
        return response

    async def run_tools(self, voice: VoiceSession, calls: list[ToolCall], *, spoke: bool) -> None:
        self.idle.clear()
        barge_ins = self.barge_ins
        for call in calls:
            await voice.add_tool_result(call.call_id, await self.calls.run(call))
        if self.barge_ins != barge_ins:
            return
        if spoke and all(announced(call) for call in calls):
            await self.turn_over()
        else:
            await voice.respond()

    async def turn_over(self) -> None:
        self.idle.set()
        if self.swap_after_turn:
            self.swap_after_turn = False
            await self.host.switch.apply_swap("tool")
        await self.host.set_state("listening")
        await self.host.flush_notices()

    async def ask(self, voice: VoiceSession) -> None:
        self.idle.clear()
        await voice.respond()


TITLE_FROM_SPEECH_MAX = 60


def conversation_title(text: str) -> str | None:
    line = " ".join(text.split())
    if not line:
        return None
    cut = line[:TITLE_FROM_SPEECH_MAX].rsplit(" ", 1)[0] if len(line) > TITLE_FROM_SPEECH_MAX and " " in line[:TITLE_FROM_SPEECH_MAX] else line[:TITLE_FROM_SPEECH_MAX]
    title = cut.strip(" \t.,;:!?-—–")
    return title or None


class Transcript:

    def __init__(self, stream: EventStream, instructions: str) -> None:
        self.stream, self.instructions = stream, instructions
        self.thread_id: str | None = None
        self.unheard: list[str] = []
        self.traces: dict[str, Any] = {}
        self.held: list[tuple[frozenset[str], tuple[StreamEvent, ...]]] = []

    def say(self, event: StreamEvent) -> None:
        if self.thread_id is not None:
            self.stream.publish(self.thread_id, event)

    def asked(self, text: str, via: SaidVia, display: str | None = None) -> None:
        self.say(TranscriptDelta(role="user", text=text, itemId=self.next_utterance(), final=True, via=via, display=display))

    def next_utterance(self) -> str:
        return f"u-{secrets.token_hex(6)}"

    def forget(self, utterance: str) -> bool:
        if utterance not in self.unheard:
            return False
        self.unheard.remove(utterance)
        self.store_held()
        return True

    def history(self) -> list[tuple[Any, str]]:
        if self.thread_id is None:
            return []
        return [(message.role, message.text) for message in transcript(self.stream.history(self.thread_id))]

    def open_trace(self, utterance: str, model: VoiceModel, voice: str) -> None:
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
        utterance = next((item for item in (after or ()) if item in self.traces), None)
        if utterance is None:
            return
        _, span, generation = self.traces[utterance]
        if span is not None:
            span.update(output=text)
        if generation is not None:
            generation.update(output=text)

    def hold(self, after: frozenset[str], *events: StreamEvent) -> None:
        self.held.append((after, events))
        self.store_held()

    def store_held(self) -> None:
        while self.held and not self.held[0][0].intersection(self.unheard):
            for event in self.held.pop(0)[1]:
                self.say(event)

    def flush_held(self) -> None:
        self.unheard.clear()
        self.store_held()


VOICE_APPROVAL_TIMEOUT_S = 120.0
TRACE_OUTPUT_MAX = 4000

Emit = Callable[[SessionEvent], Awaitable[None]]
SetState = Callable[[OsmoState, str | None], Awaitable[None]]
Configure = Callable[[SetVoiceArgs, Literal["client", "tool"]], Awaitable[Selection | str]]


class VoiceToolSink(EventSink):

    def __init__(self, emit: Emit, transcript: Transcript, configure: Configure) -> None:
        super().__init__()
        self.show, self.transcript, self.configure = emit, transcript, configure

    async def deliver(self, event_type: str, payload: dict[str, Any]) -> None:
        if event_type == OSMO_WIDGET:
            self.transcript.say(widget_event_adapter.validate_python(payload))
        elif event_type == OSMO_VOICE:
            await self.configure(SetVoiceArgs.model_validate(payload), "tool")
        elif event_type == OSMO_MUSIC:
            await self.show(MusicCommand.model_validate(payload))


def tool_output(result: Any) -> str:
    return result if isinstance(result, str) else json.dumps(result, default=str)


class VoiceToolCalls:

    def __init__(
        self,
        tools: Sequence[Tool],
        *,
        inputs: InputDesk,
        approval_tools: frozenset[str],
        session_id: str,
        sink: EventSink,
        say: Callable[[StreamEvent], None],
        set_state: SetState,
    ) -> None:
        self.tools = {tool.name: tool for tool in tools}
        self.approvals = ApprovalAddon(inputs, session_id, approval_tools, VOICE_APPROVAL_TIMEOUT_S)
        self.sink, self.say, self.set_state = sink, say, set_state

    async def run(self, call: ToolCall) -> str:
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
            except Exception as exc:
                log.warning("voice tool %s failed: %s", call.name, exc)
                result = json.dumps({"error": str(exc) or type(exc).__name__})
                if observation is not None:
                    observation.update(level="ERROR", status_message=type(exc).__name__)
            if observation is not None:
                observation.update(output=result[:TRACE_OUTPUT_MAX])
            return result

    async def approval_event(self, kind: str, payload: dict[str, Any]) -> None:
        if kind == INPUT_REQUESTED:
            self.say(input_requested(VOICE_RUN, InputAsk.model_validate(payload)))
        else:
            self.say(input_resolved(VOICE_RUN, InputEnd.model_validate(payload)))
