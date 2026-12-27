"""Voice HTTP and WebSocket routes: /voice-models, /voice-preview, and /ws."""

from __future__ import annotations

import logging
from collections.abc import Sequence

from core_harness import Tool
from fastapi import APIRouter, Request, Response, WebSocket

from osmo_server.agent.inputs import InputDesk
from osmo_server.agent.runs import AgentRuns
from osmo_server.local_access import SOCKET_PROTOCOL, socket_protocols
from osmo_server.music.tools import MusicNow
from osmo_server.protocol import ModelsEvent
from osmo_server.providers.credentials import ModelAccess
from osmo_server.settings import Settings
from osmo_server.stream.hub import EventStream
from osmo_server.threads.storage import SQLiteStorage
from osmo_server.voice.bridge import VoiceBridge
from osmo_server.voice.catalog import (
    PREVIEW_SAMPLE_RATE,
    KeyedRateLimiter,
    PreviewCache,
    default_selection,
    preview_error,
)
from osmo_server.widgets import WidgetBoard

log = logging.getLogger(__name__)


def create_voice_router(
    *,
    settings: Settings,
    access: ModelAccess,
    previews: PreviewCache,
    preview_limiter: KeyedRateLimiter,
    voice_tools: Sequence[Tool],
    agents: AgentRuns,
    storage: SQLiteStorage,
    board: WidgetBoard,
    stream: EventStream,
    inputs: InputDesk,
    music_now: MusicNow,
) -> APIRouter:
    router = APIRouter()

    @router.get("/voice-models")
    async def voice_models() -> ModelsEvent:
        models = access.models()
        return ModelsEvent(models=list(models), selection=default_selection(models, settings.voice))

    @router.get("/voice-preview")
    async def voice_preview(request: Request, model: str = "", voice: str = "") -> Response:
        refused = preview_error(access.models(), model, voice)
        if refused is not None:
            return Response(refused, status_code=400, media_type="text/plain")
        if not preview_limiter.allow(request.client.host if request.client else "unknown"):
            return Response("too many previews; try again in a few seconds", status_code=429, media_type="text/plain")
        try:
            audio = await previews.get(model, voice)
        except Exception as exc:
            log.warning("voice preview %s/%s failed: %s", model, voice, exc)
            return Response(f"preview failed: {exc}", status_code=502, media_type="text/plain")
        return Response(audio, media_type=f"audio/L16;rate={PREVIEW_SAMPLE_RATE};channels=1")

    @router.websocket("/ws")
    async def osmo_socket(websocket: WebSocket) -> None:
        offered = socket_protocols(websocket.headers)
        await websocket.accept(subprotocol=SOCKET_PROTOCOL if SOCKET_PROTOCOL in offered else None)
        bridge = VoiceBridge(
            websocket,
            instructions=settings.instructions,
            tools=list(voice_tools),
            agents=agents,
            storage=storage,
            stream=stream,
            access=access,
            board=board,
            previews=previews,
            default_voice=settings.voice,
            inputs=inputs,
            approval_tools=frozenset(settings.approval_tools),
            music=music_now,
        )
        await bridge.run()

    return router
