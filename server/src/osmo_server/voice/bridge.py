"""One Osmo voice session: the browser socket on one side, a core_ai voice session on the other.

The bridge owns the voice turns. The voice model answers on its own (server VAD) and calls its
quick tools (web search, notes, the calendar, music, set_voice), which the bridge runs directly and
hands back. Longer work goes to a background agent (`run_agent`, see agent/runs.py).

What is said and done goes on the thread's event stream (osmo_server/stream), which every screen follows; this socket
carries only what belongs to the connection: audio, the session's state and voice, and requests to the device
(`SessionEvent` in protocol.py). The bridge follows the stream too, on the voice model's behalf (`narrate`): what a
run reports is told to the model as `conversation.item.create` plus `response.create`, at the moment the notice's
tag asks for. Barge-in stops the speech only; agent runs keep going.

A new voice session (reconnect or model switch) is seeded from the thread's recent transcript.

Switching the voice: picker commits (`session.configure`) and the model's `set_voice`, validated against the
available models and applied to the live session. A voice or effort change updates the session in place; a model
is fixed per voice session, so a model switch opens a new one (seeded from the thread) and closes the old.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import secrets
import time
from collections.abc import Coroutine, Sequence
from typing import Any, Literal, Protocol

from core_ai.voice import ResponseDone, VoiceConfig, VoiceSession
from core_harness import Tool
from pydantic import ValidationError
from starlette.websockets import WebSocket, WebSocketDisconnect
from websockets.exceptions import WebSocketException

from osmo_server.agent.computer import DesktopSession
from osmo_server.agent.inputs import InputDesk
from osmo_server.agent.runs import (
    AgentDesk,
    AgentRuns,
    AgentStatusTool,
    AnswerAgentTool,
    CancelAgentTool,
    MessageAgentTool,
    OpenOnScreenTool,
    RunAgentTool,
)
from osmo_server.music.tools import MusicNow
from osmo_server.observability import log_usage, voice_usage
from osmo_server.protocol import (
    BrowserClick,
    BrowserClose,
    BrowserKey,
    BrowserScroll,
    BrowserTakeover,
    DesktopConfigure,
    DesktopFrame,
    DesktopResult,
    DesktopUser,
    Interrupt,
    ModelsEvent,
    MusicState,
    OsmoState,
    SessionConfigure,
    SessionEnd,
    SessionEvent,
    SessionStart,
    StateEvent,
    StreamEvent,
    ThreadEvent,
    UsageEvent,
    VoiceConfigured,
    VoicePreviewRequest,
    VoicePreviewResult,
    WidgetAction,
    client_event_adapter,
)
from osmo_server.providers.credentials import PROVIDERS, ModelAccess
from osmo_server.stream.hub import EventStream, Follower
from osmo_server.stream.transcript import Message, Notice, notice_for, transcript
from osmo_server.threads.storage import DEFAULT_THREAD_TITLE, Storage, ThreadRecord
from osmo_server.turn_events import action_text, picked_label
from osmo_server.voice.catalog import (
    PREVIEW_RATE_LIMIT,
    PREVIEW_RATE_WINDOW_S,
    PREVIEW_SECONDS,
    PreviewCache,
    RateLimiter,
    Selection,
    SetVoiceArgs,
    VoiceModel,
    default_selection,
    find_model,
    preview_error,
    resolve_selection,
)
from osmo_server.voice.turns import (
    BARGE_IN,
    Transcript,
    VoiceToolCalls,
    VoiceToolSink,
    VoiceTurns,
    conversation_title,
)
from osmo_server.widgets import WidgetBoard

log = logging.getLogger("symphony.voice")


class VoiceBridge:

    def __init__(
        self,
        browser: WebSocket,
        *,
        instructions: str,
        tools: Sequence[Tool],
        agents: AgentRuns,
        storage: Storage,
        stream: EventStream,
        access: ModelAccess,
        board: WidgetBoard,
        previews: PreviewCache,
        default_voice: str,
        inputs: InputDesk,
        approval_tools: frozenset[str],
        music: MusicNow,
    ) -> None:
        self.browser, self.instructions = browser, instructions
        self.music = music
        self.desktop = DesktopSession(self.emit)
        self.agents, self.storage, self.stream, self.access, self.board = agents, storage, stream, access, board
        self.previews = SessionPreviews(access, previews)
        self.desk = AgentDesk(agents)
        self.transcript = Transcript(stream, instructions)
        self.switch = VoiceSwitch(self)
        sink = VoiceToolSink(self.emit, self.transcript, self.switch.configure)
        voice_tools = [
            *tools, RunAgentTool(self.desk), OpenOnScreenTool(self.desk), AgentStatusTool(self.desk), CancelAgentTool(self.desk),
            MessageAgentTool(self.desk), AnswerAgentTool(self.desk),
        ]
        self.inputs = inputs
        self.calls = VoiceToolCalls(
            voice_tools,
            inputs=inputs,
            approval_tools=approval_tools,
            session_id=f"voice-{secrets.token_hex(6)}",
            sink=sink,
            say=self.say,
            set_state=self.set_state,
        )
        self.thread: ThreadRecord | None = None
        self.voice: VoiceSession | None = None
        self.selection = default_selection(access.models(), default_voice)
        self.state: OsmoState = "idle"
        self.state_detail: str | None = None
        self.turns = VoiceTurns(self, browser, self.transcript, self.calls)
        self.tasks: set[asyncio.Task[None]] = set()
        self.narrator: asyncio.Task[None] | None = None
        self.pending_notices: list[Notice] = []
        self.notice_lock = asyncio.Lock()
        self.audio_frames = 0

    async def run(self) -> None:
        models = self.access.models()
        await self.emit(ModelsEvent(models=list(models), selection=self.selection))
        try:
            while True:
                message = await self.browser.receive()
                if message["type"] == "websocket.disconnect":
                    break
                data = message.get("bytes")
                text = message.get("text")
                if data is not None:
                    await self.forward_audio(data)
                elif text is not None:
                    await self.handle_client_text(text)
        except WebSocketDisconnect:
            pass
        finally:
            for task in tuple(self.tasks):
                task.cancel()
            if self.thread is not None:
                self.agents.desktops.detach(self.thread.id, self.desktop)
            self.inputs.dismiss(self.calls.approvals.session_id)
            self.desktop.configure(False)
            await self.close_voice()

    def spawn(self, work: Coroutine[Any, Any, None]) -> asyncio.Task[None]:
        task: asyncio.Task[None] = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    async def forward_audio(self, pcm: bytes) -> None:
        if self.voice is None or self.previews.mic_paused():
            return
        try:
            await self.voice.send_audio(pcm)
            self.audio_frames += 1
            if self.audio_frames % 50 == 0 and os.getenv("OSMO_AUDIO_DEBUG") == "1":
                log.info("voice PCM frames forwarded to provider: %d", self.audio_frames)
        except WebSocketException:
            await self.voice_lost()

    async def handle_client_text(self, text: str) -> None:
        try:
            event = client_event_adapter.validate_json(text)
        except ValidationError as exc:
            log.warning("bad client event: %s", [(error["loc"], error["type"]) for error in exc.errors()[:3]])
            return
        if isinstance(event, DesktopConfigure):
            self.desktop.configure(event.enabled)
        elif isinstance(event, DesktopResult):
            self.desktop.resolve(event)
        elif isinstance(event, DesktopFrame):
            self.desktop.frame(event)
        elif isinstance(event, DesktopUser):
            self.desktop.user()
        elif isinstance(event, SessionStart):
            await self.start(event)
        elif isinstance(event, SessionEnd):
            await self.close_voice()
            await self.set_state("idle")
            if self.thread is not None:
                await self.agents.browsers.end(self.thread.id)
        elif isinstance(event, (BrowserClick, BrowserScroll, BrowserKey)):
            if self.thread is not None:
                self.spawn(self.agents.browsers.drive(self.thread.id, event))
        elif isinstance(event, BrowserClose):
            if self.thread is not None and self.agents.browsers.widget_session(self.thread.id, event.id) is not None:
                await self.agents.browsers.close(self.thread.id)
        elif isinstance(event, MusicState):
            self.music.state = event
        elif isinstance(event, BrowserTakeover):
            if self.thread is not None and self.agents.browsers.widget_session(self.thread.id, event.id) is not None:
                await self.agents.browsers.take_over(self.thread.id, event.user)
        elif isinstance(event, Interrupt):
            await self.interrupt(event.by)
        elif isinstance(event, WidgetAction):
            await self.widget_action(event)
        elif isinstance(event, SessionConfigure):
            self.spawn(self.switch.from_client(SetVoiceArgs(model=event.model, voice=event.voice, effort=event.effort)))
        elif isinstance(event, VoicePreviewRequest):
            self.spawn(self.preview(event))

    def say(self, event: StreamEvent) -> None:
        self.transcript.say(event)

    async def emit(self, event: SessionEvent) -> None:
        try:
            await self.browser.send_text(event.model_dump_json(exclude_none=True))
        except (WebSocketDisconnect, RuntimeError):
            log.info("browser gone while sending %s", event.type)

    async def set_state(self, state: OsmoState, detail: str | None = None) -> None:
        if state == self.state and detail == self.state_detail:
            return
        self.state, self.state_detail = state, detail
        changed = StateEvent(state=state, detail=detail)
        await self.emit(changed)
        self.say(changed)

    async def open_thread(self, thread_id: str | None) -> None:
        thread = self.storage.get_thread(thread_id) if thread_id is not None else None
        if thread is None:
            thread = self.storage.create_thread()
        if self.thread is not None:
            self.agents.desktops.detach(self.thread.id, self.desktop)
        if self.narrator is not None:
            self.narrator.cancel()
        self.thread = thread
        self.transcript.thread_id = thread.id
        self.desk.thread_id = thread.id
        self.agents.desktops.attach(thread.id, self.desktop)
        self.narrator = self.spawn(self.narrate(self.stream.follow(thread_id=thread.id)))
        self.agents.browsers.resume(thread.id)
        await self.emit(ThreadEvent(thread=thread))
        self.say(ThreadEvent(thread=thread))

    async def narrate(self, follower: Follower) -> None:
        try:
            while not self.stream.closed:
                item = await follower.next()
                notice = notice_for(item.event) if item is not None else None
                if notice is not None:
                    await self.tell(notice)
        finally:
            follower.close()

    async def record_usage(self, done: ResponseDone) -> None:
        if self.thread is None:
            return
        model = self.model()
        usage = voice_usage(self.thread.id, f"{model.provider}:{model.id}", done)
        if usage is not None:
            log_usage(usage, "voice response")
            self.storage.add_usage(usage)
            self.say(UsageEvent(usage=usage))

    async def title_from(self, text: str) -> None:
        if self.thread is None or self.thread.title != DEFAULT_THREAD_TITLE:
            return
        title = conversation_title(text)
        if title is None:
            return
        renamed = self.storage.rename_thread(self.thread.id, title)
        if renamed is not None:
            self.thread = renamed
            await self.emit(ThreadEvent(thread=renamed))
            self.say(ThreadEvent(thread=renamed))

    async def start(self, event: SessionStart) -> None:
        if self.voice is not None:
            return
        await self.open_thread(event.threadId)
        change = SetVoiceArgs(model=event.model, voice=event.voice, effort=event.effort)
        picked = resolve_selection(self.access.models(), change, self.selection)
        if isinstance(picked, Selection):
            self.selection = picked
        provider = self.model().provider
        if not await self.access.prepare(provider, voice=True):
            await self.set_state("idle", f"{PROVIDERS[provider].label} is not connected: add a key in Providers")
            return
        if not await self.open_voice():
            await self.set_state("idle", "could not reach the voice model")
            return
        await self.set_state("listening")
        await self.emit(VoiceConfigured(selection=self.selection, source="client"))

    def model(self) -> VoiceModel:
        models = self.access.models()
        return find_model(models, self.selection.model) or models[0]

    def voice_config(self) -> VoiceConfig:
        return VoiceConfig(
            voice=self.selection.voice,
            instructions=self.instructions,
            tools=tuple(tool.get_schema() for tool in self.calls.tools.values()),
            reasoning_effort=self.selection.effort,
        )

    async def open_voice(self) -> bool:
        model = self.model()
        if not await self.access.prepare(model.provider, voice=True):
            return False
        try:
            voice = await self.access.open_voice(model, self.voice_config())
            await self.replay(voice)
        except (OSError, WebSocketException) as exc:
            log.error("could not open the voice session on %s: %s", model.id, exc)
            return False
        self.voice = voice
        log.info("voice session open (model %s)", model.id)
        self.spawn(self.turns.pump(voice))
        self.spawn(self.turns.answer(voice))
        return True

    async def replay(self, voice: VoiceSession) -> None:
        if self.thread is None:
            return
        for message in recent_messages(transcript(self.stream.history(self.thread.id)), time.time()):
            await voice.add_message("assistant" if message.role == "assistant" else "user", f"{message.text} …" if message.interrupted else message.text)

    async def close_voice(self) -> None:
        voice, self.voice = self.voice, None
        self.turns.idle.set()
        self.transcript.flush_held()
        self.pending_notices.clear()
        if voice is not None:
            await voice.aclose()

    async def voice_lost(self) -> None:
        await self.close_voice()
        await self.set_state("idle", "voice session ended")

    async def interrupt(self, by: Literal["voice", "tap"]) -> None:
        if self.voice is None:
            return
        await self.turns.cut_off(self.voice, by)
        await self.set_state("listening", BARGE_IN)

    async def widget_action(self, action: WidgetAction) -> None:
        widget = self.board.get(action.id)
        if self.voice is None or widget is None:
            return
        text = action_text(action, widget)
        if text is None or not self.board.answer(action.id):
            return
        await self.turns.cut_off(self.voice, "tap")
        self.transcript.asked(text, "tap", picked_label(action, widget))
        await self.set_state("thinking")
        await self.voice.add_message("user", text)
        await self.turns.ask(self.voice)

    async def tell(self, notice: Notice) -> None:
        if self.voice is None:
            return
        self.pending_notices.append(notice)
        if self.turns.idle.is_set():
            await self.flush_notices()

    async def flush_notices(self) -> bool:
        async with self.notice_lock:
            voice = self.voice
            if voice is None or not self.turns.idle.is_set() or not self.pending_notices:
                return False
            notices = self.pending_notices[:]
            self.pending_notices.clear()
            try:
                for notice in notices:
                    await voice.add_message("user", notice.text)
                if any(notice.tag == "interrupt" for notice in notices):
                    await self.set_state("thinking")
                    await self.turns.ask(voice)
            except Exception:
                self.pending_notices[:0] = notices
                log.exception("failed to relay background notices to voice")
                return False
            return True

    async def preview(self, request: VoicePreviewRequest) -> None:
        await self.emit(await self.previews.play(request, self.state))


REPLAY_WINDOW_S = 2 * 60 * 60
REPLAY_MAX = 40


def recent_messages(messages: Sequence[Message], now: float) -> list[Message]:
    since = now - REPLAY_WINDOW_S
    return [message for message in messages if message.createdAt >= since][-REPLAY_MAX:]


SWAP_WAIT_S = 15.0

Source = Literal["client", "tool"]


class TurnState(Protocol):

    idle: asyncio.Event
    swap_after_turn: bool


class SwitchHost(Protocol):

    selection: Selection
    voice: VoiceSession | None
    access: ModelAccess
    turns: TurnState

    async def emit(self, event: SessionEvent) -> None:
        pass

    async def set_state(self, state: OsmoState, detail: str | None = None) -> None:
        pass

    async def open_voice(self) -> bool:
        pass

    def voice_config(self) -> VoiceConfig:
        pass


class VoiceSwitch:

    def __init__(self, host: SwitchHost) -> None:
        self.host = host
        self.lock = asyncio.Lock()

    async def from_client(self, change: SetVoiceArgs) -> None:
        host = self.host
        async with self.lock:
            swapping = host.voice is not None and (change.model or host.selection.model) != host.selection.model
            if swapping:
                try:
                    async with asyncio.timeout(SWAP_WAIT_S):
                        await host.turns.idle.wait()
                except TimeoutError:
                    log.warning("model switch waited %.0fs for the answer to end; switching anyway", SWAP_WAIT_S)
            before = host.voice
            outcome = await self.configure(change, "client")
            if isinstance(outcome, Selection) and host.voice is not before:
                await host.set_state("listening")

    async def configure(self, change: SetVoiceArgs, source: Source) -> Selection | str:
        host = self.host
        picked = resolve_selection(host.access.models(), change, host.selection)
        if isinstance(picked, str):
            log.warning("rejected voice change from %s: %s", source, picked)
            await host.emit(VoiceConfigured(selection=host.selection, source=source, error=picked))
            return picked
        previous, host.selection = host.selection, picked
        if host.voice is None:
            await host.emit(VoiceConfigured(selection=picked, source=source))
            return picked
        if picked.model == previous.model:
            await host.voice.update(host.voice_config())
        elif source == "tool":
            host.turns.swap_after_turn = True
            return picked
        elif not await self.swap():
            host.selection = previous
            error = f"could not open {picked.model}; still on {previous.model}"
            await host.emit(VoiceConfigured(selection=previous, source=source, error=error))
            return error
        await host.emit(VoiceConfigured(selection=picked, source=source))
        return picked

    async def apply_swap(self, source: Source) -> None:
        error = None if await self.swap() else f"could not open {self.host.selection.model}"
        await self.host.emit(VoiceConfigured(selection=self.host.selection, source=source, error=error))

    async def swap(self) -> bool:
        old = self.host.voice
        if not await self.host.open_voice():
            return False
        if old is not None:
            await old.aclose()
        return True


PREVIEW_STATES: tuple[OsmoState, ...] = ("idle", "listening")


class SessionPreviews:
    def __init__(self, access: ModelAccess, cache: PreviewCache) -> None:
        self.access, self.cache = access, cache
        self.limiter = RateLimiter(PREVIEW_RATE_LIMIT, PREVIEW_RATE_WINDOW_S)
        self.mic_paused_until = 0.0

    def mic_paused(self) -> bool:
        return time.monotonic() < self.mic_paused_until

    async def play(
        self, request: VoicePreviewRequest, state: OsmoState
    ) -> VoicePreviewResult:
        refused = preview_error(self.access.models(), request.model, request.voice)
        if refused is None and state not in PREVIEW_STATES:
            refused = f"previews play only while idle or listening (now {state})"
        if refused is None and not self.limiter.allow():
            refused = "too many previews; try again in a few seconds"
        if refused is not None:
            return VoicePreviewResult(
                requestId=request.requestId,
                model=request.model,
                voice=request.voice,
                error=refused,
            )
        try:
            audio = await self.cache.get(request.model, request.voice)
        except Exception as exc:
            log.warning(
                "voice preview %s/%s failed: %s", request.model, request.voice, exc
            )
            return VoicePreviewResult(
                requestId=request.requestId,
                model=request.model,
                voice=request.voice,
                error=str(exc),
            )
        self.mic_paused_until = time.monotonic() + PREVIEW_SECONDS
        return VoicePreviewResult(
            requestId=request.requestId,
            model=request.model,
            voice=request.voice,
            audio=base64.b64encode(audio).decode("ascii"),
        )
