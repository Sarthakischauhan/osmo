"""Hermetic fixtures: a fake Grok realtime server and an app wired to it."""

from __future__ import annotations

import asyncio
import json
import queue
import threading
from collections.abc import Callable, Iterator, Sequence
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from core_ai import GrokProvider, ModelRegistry
from core_ai.voice import VOICE_MODELS, VoiceInfo, VoiceModelSpec
from core_ai.voice.grok import open_grok_realtime
from core_ai.voice.models import REALTIME_CLIENTS
from fake_chrome import FakeChrome
from fastapi.testclient import TestClient
from pydantic import SecretStr
from starlette.testclient import WebSocketTestSession
from websockets.asyncio.server import ServerConnection, serve

import symphony_server.voice.catalog
from symphony_server.app import create_app
from symphony_server.credentials import DEFAULT_OWNER, FileSecretStore, ProviderAuth, SecretStore
from symphony_server.keychain import Keychain
from symphony_server.providers import TEXT_PROVIDERS
from symphony_server.settings import Settings

# Hermetic per-model context windows (xAI documents none; the server requires them configured).


# A recorded `GET https://api.x.ai/v1/tts/voices` (trimmed). The shipped catalog lists only the
# realtime spec's example voice unless it was generated with XAI_API_KEY; tests need several.
XAI_TTS_VOICES = (VoiceInfo("eve", "Eve"), VoiceInfo("ara", "Ara"), VoiceInfo("sal", "Sal"), VoiceInfo("rex", "Rex"))


@pytest.fixture(autouse=True)
def symphony_home(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> None:
    """Subscription tokens go to core_ai's token files (`$SYMPHONY_HOME/oauth`): a fresh folder per test, never the user's."""
    monkeypatch.setenv("SYMPHONY_HOME", str(tmp_path_factory.mktemp("symphony-home")))


@pytest.fixture(autouse=True)
def grok_voices(monkeypatch: pytest.MonkeyPatch) -> None:
    """The catalog as generated with XAI_API_KEY: grok models carry the recorded voices."""

    def keyed(model: VoiceModelSpec) -> VoiceModelSpec:
        if model.provider != "grok":
            return model
        assert model.sources is not None
        return replace(model, voices=XAI_TTS_VOICES, sources=replace(model.sources, voices="https://api.x.ai/v1/tts/voices"))

    monkeypatch.setattr(symphony_server.voice.catalog, "VOICE_MODELS", tuple(keyed(m) for m in VOICE_MODELS))


class FakeGrok:
    """A local realtime endpoint. Records what Symphony sends; replays what tests push."""

    def __init__(self) -> None:
        self.received: queue.Queue[str | bytes] = queue.Queue()
        self.headers: queue.Queue[str] = queue.Queue()
        # Request path (with `?model=`) of each upstream connection, and the path of each one that closed.
        self.paths: queue.Queue[str] = queue.Queue()
        self.closed: queue.Queue[str] = queue.Queue()
        self.loop = asyncio.new_event_loop()
        self.outbox: asyncio.Queue[str | bytes] | None = None
        self.port = 0
        ready = threading.Event()
        self.thread = threading.Thread(target=self._run, args=(ready,), daemon=True)
        self.thread.start()
        ready.wait(5)

    def _run(self, ready: threading.Event) -> None:
        asyncio.set_event_loop(self.loop)
        self.outbox = asyncio.Queue()

        async def handler(conn: ServerConnection) -> None:
            self.headers.put(conn.request.headers.get("Authorization", "") if conn.request else "")
            path = conn.request.path if conn.request else ""
            self.paths.put(path)
            outbox = self.outbox
            assert outbox is not None

            requests: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

            async def push() -> None:
                while True:
                    await conn.send(await echo_metadata(await outbox.get(), requests))

            pusher = asyncio.create_task(push())
            try:
                async for message in conn:
                    self.received.put(message)
                    record_request(message, requests)
            finally:
                pusher.cancel()
                self.closed.put(path)

        async def main() -> None:
            server = await serve(handler, "127.0.0.1", 0)
            self.port = next(iter(server.sockets)).getsockname()[1]
            ready.set()
            await server.serve_forever()

        self.loop.run_until_complete(main())

    @property
    def base_url(self) -> str:
        """xAI's REST base on this server; core_ai opens `ws://…/v1/realtime?model=…` from it."""
        return f"http://127.0.0.1:{self.port}/v1"

    def send(self, message: dict[str, Any] | bytes) -> None:
        payload: str | bytes = message if isinstance(message, bytes) else json.dumps(message)
        outbox = self.outbox
        assert outbox is not None
        self.loop.call_soon_threadsafe(outbox.put_nowait, payload)

    def next_json(self, timeout: float = 5) -> dict[str, Any]:
        while True:
            message = self.received.get(timeout=timeout)
            if isinstance(message, str):
                parsed: dict[str, Any] = json.loads(message)
                return parsed

    def next_of(self, event_type: str, timeout: float = 5) -> dict[str, Any]:
        while True:
            event = self.next_json(timeout)
            if event["type"] == event_type:
                return event

    def next_bytes(self, timeout: float = 5) -> bytes:
        while True:
            message = self.received.get(timeout=timeout)
            if isinstance(message, bytes):
                return message


# How long the fake waits for a pending `response.create` before treating a pushed
# `response.created` as a server-VAD response (null metadata).
REQUEST_WAIT_S = 0.2
LOCAL_BASE_URL = "http://127.0.0.1:8787"


class LocalClient(TestClient):
    """A TestClient that, like the desktop app, calls the server as 127.0.0.1:8787 (WebSockets included: Starlette
    otherwise sends them as `testserver`, a host LocalAccess refuses)."""

    def websocket_connect(self, url: str, subprotocols: Sequence[str] | None = None, **kwargs: Any) -> WebSocketTestSession:
        """Open `url` with the local Host header unless the test sets its own."""
        headers = {"host": "127.0.0.1:8787", **kwargs.pop("headers", {})}
        return super().websocket_connect(url, subprotocols, headers=headers, **kwargs)


def record_request(message: str | bytes, requests: asyncio.Queue[dict[str, Any]]) -> None:
    """Queue the metadata of each `response.create` the client sends, as xAI does."""
    if isinstance(message, str):
        event = json.loads(message)
        if event["type"] == "response.create":
            requests.put_nowait(event.get("response", {}).get("metadata"))


async def echo_metadata(payload: str | bytes, requests: asyncio.Queue[dict[str, Any]]) -> str | bytes:
    """Echo the oldest pending request's metadata on a test-pushed `response.created`
    (docs.x.ai: response.create metadata is returned on response.created/done; server-VAD
    responses carry null metadata)."""
    if isinstance(payload, bytes):
        return payload
    event = json.loads(payload)
    if event["type"] != "response.created" or "metadata" in event["response"]:
        return payload
    try:
        event["response"]["metadata"] = await asyncio.wait_for(requests.get(), REQUEST_WAIT_S)
    except TimeoutError:
        event["response"]["metadata"] = None
    return json.dumps(event)


# Where core_ai's Grok clients go in tests that start no FakeGrok: nowhere.
OFFLINE_BASE_URL = "http://127.0.0.1:9/v1"


def point_grok_at(monkeypatch: pytest.MonkeyPatch, base_url: str) -> None:
    """Send core_ai's Grok text provider and realtime voice client to `base_url` instead of api.x.ai."""
    monkeypatch.setitem(TEXT_PROVIDERS, "grok", partial(GrokProvider, base_url=base_url))
    monkeypatch.setitem(REALTIME_CLIENTS, "grok", (open_grok_realtime, base_url))


@pytest.fixture(autouse=True)
def offline_grok(monkeypatch: pytest.MonkeyPatch) -> None:
    point_grok_at(monkeypatch, OFFLINE_BASE_URL)


@pytest.fixture
def grok(monkeypatch: pytest.MonkeyPatch) -> FakeGrok:
    fake = FakeGrok()
    point_grok_at(monkeypatch, fake.base_url)
    return fake


def unreachable(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"unexpected network call to {request.url}")


def make_client(
    settings: Settings,
    handler: Callable[[httpx.Request], httpx.Response] = unreachable,
    secret_store: SecretStore | None = None,
    context_limits: dict[str, int] | None = None,
    registry: ModelRegistry | None = None,
    keychain: Keychain | None = None,
) -> TestClient:
    """The app with every outbound HTTP call answered by `handler` (by default: fail the test)."""
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    # core_ai's sync OAuth calls (subscription sign-in and refresh) go to the same handler.
    oauth_client = httpx.Client(transport=httpx.MockTransport(handler))
    app = create_app(
        settings,
        http_client=http_client,
        oauth_http_client=oauth_client,
        secret_store=secret_store,
        context_limits=context_limits,
        registry=registry,
        keychain=keychain,
    )
    # The address the desktop app uses: LocalAccess refuses any other Host.
    return LocalClient(app, base_url=LOCAL_BASE_URL)


def xai_key_store(key: str = "test-key") -> SecretStore:
    """An in-memory SecretStore holding an xAI key, as the provider auth flow would leave it."""
    store = FileSecretStore(None)
    store.put(DEFAULT_OWNER, ProviderAuth(provider="grok", kind="api_key", secret=SecretStr(key)))
    return store


@pytest.fixture
def client(grok: FakeGrok) -> Iterator[TestClient]:
    with make_client(Settings(), secret_store=xai_key_store()) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def quick_browser_settle(monkeypatch: pytest.MonkeyPatch) -> None:
    """Browser actions wait a moment for what they set off; the fake Chrome sets nothing off."""
    import symphony_server.browser.session as browser_session

    monkeypatch.setattr(browser_session, "SETTLE_SECONDS", 0.0)


@pytest.fixture
def chrome(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeChrome]:
    fake = FakeChrome(tmp_path, monkeypatch)
    yield fake
    fake.close()
