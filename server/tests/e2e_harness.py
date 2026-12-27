from __future__ import annotations

import asyncio
import base64
import json
import os
import queue
import socket
import sys
import tempfile
from collections.abc import AsyncGenerator
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import Annotated, Any, get_args, get_origin

import httpx
from conftest import FakeGrok
from core_ai import GrokProvider, ModelRegistry
from core_ai.providers.base import BaseProvider
from core_ai.types import Message, StreamEvent
from core_ai.voice import VOICE_MODELS, VoiceInfo, VoiceModelSpec
from core_ai.voice.grok import open_grok_realtime
from core_ai.voice.models import REALTIME_CLIENTS
from fastapi import Body
from fastapi.staticfiles import StaticFiles
from pydantic import SecretStr

import osmo_server.voice.catalog
from osmo_server.app import create_app
from osmo_server.credentials.keychain import MemoryKeychain
from osmo_server.credentials.store import DEFAULT_OWNER, FileSecretStore, ProviderAuth
from osmo_server.notes.index import Vault
from osmo_server.protocol import ClientEvent, SessionEvent
from osmo_server.protocol import StreamEvent as OsmoStreamEvent
from osmo_server.providers.credentials import TEXT_PROVIDERS
from osmo_server.serve import OsmoServer
from osmo_server.settings import Settings
from osmo_server.widgets import Widget

XAI_TTS_VOICES = (VoiceInfo("eve", "Eve"), VoiceInfo("ara", "Ara"), VoiceInfo("sal", "Sal"), VoiceInfo("rex", "Rex"))


@dataclass(frozen=True)
class ScriptStep:
    text: str = ""
    tool: str = ""
    arguments: str = "{}"


class QueueAgent(BaseProvider):
    def __init__(self) -> None:
        self.steps: list[ScriptStep] = []
        self.seen: list[str] = []

    def push(self, items: list[dict[str, Any]]) -> None:
        for item in items:
            self.steps.append(
                ScriptStep(
                    text=str(item.get("text", "")),
                    tool=str(item.get("tool", "")),
                    arguments=str(item.get("arguments", "{}")),
                )
            )

    async def stream(
        self,
        model_name: str,
        messages: list[Message],
        tools: list[dict[str, Any]] = [],  # noqa: B006
        max_output_tokens: int | None = None,
        reasoning_effort: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        del model_name, tools, max_output_tokens, reasoning_effort, extra_headers
        for message in messages:
            if isinstance(message.content, str):
                self.seen.append(message.content)
        if not self.steps:
            yield StreamEvent(type="text_delta", delta="Done.")
            yield StreamEvent(type="done")
            return
        step = self.steps.pop(0)
        if step.tool:
            yield StreamEvent(type="toolcall_start", tool_call_id=f"tc-{len(self.steps)}", tool_name=step.tool)
            yield StreamEvent(type="toolcall_delta", delta=step.arguments)
        else:
            yield StreamEvent(type="text_delta", delta=step.text)
        yield StreamEvent(type="done")


def event_types(union_type: Any) -> list[str]:
    outer = get_args(union_type)
    members = get_args(outer[0]) if get_origin(union_type) is Annotated else outer
    names: list[str] = []
    for member in members:
        literal = member.model_fields["type"].annotation
        for value in get_args(literal):
            names.append(str(value))
    return sorted(names)


def widget_types() -> list[str]:
    outer = get_args(Widget)
    members = get_args(outer[0]) if get_origin(Widget) is Annotated else outer
    names: list[str] = []
    for member in members:
        literal = member.model_fields["type"].annotation
        for value in get_args(literal):
            names.append(str(value))
    return sorted(names)


def unreachable(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"unexpected network call to {request.url}")


def main() -> None:
    tmp_dir = Path(tempfile.mkdtemp(prefix="osmo-e2e-"))
    os.environ["SYMPHONY_HOME"] = str(tmp_dir / "symphony-home")
    vault_dir = tmp_dir / "vault"
    vault_dir.mkdir(parents=True, exist_ok=True)
    (vault_dir / "welcome.md").write_text("# Welcome\nOsmo instant E2E note.\n")

    def keyed(model: VoiceModelSpec) -> VoiceModelSpec:
        if model.provider != "grok":
            return model
        assert model.sources is not None
        return replace(model, voices=XAI_TTS_VOICES, sources=replace(model.sources, voices="https://api.x.ai/v1/tts/voices"))

    osmo_server.voice.catalog.VOICE_MODELS = tuple(keyed(m) for m in VOICE_MODELS)

    grok = FakeGrok()
    TEXT_PROVIDERS["grok"] = partial(GrokProvider, base_url=grok.base_url)
    REALTIME_CLIENTS["grok"] = (open_grok_realtime, grok.base_url)

    store = FileSecretStore(None)
    store.put(DEFAULT_OWNER, ProviderAuth(provider="grok", kind="api_key", secret=SecretStr("e2e-xai-key")))

    agent = QueueAgent()
    registry = ModelRegistry()

    settings = Settings(
        database_file=tmp_dir / "osmo.db",
        vaults=(Vault("notes", vault_dir),),
        vault_index_file=tmp_dir / "vault-index.db",
        tool_categories=("search", "osmo", "desktop", "vault", "calendar"),
        approval_tools=("vault_write",),
        subscription_loopback=False,
        keychain=False,
        exa_api_key="e2e-exa-key",
    )

    http_client = httpx.AsyncClient(transport=httpx.MockTransport(unreachable))
    oauth_client = httpx.Client(transport=httpx.MockTransport(unreachable))
    app = create_app(
        settings,
        http_client=http_client,
        oauth_http_client=oauth_client,
        secret_store=store,
        registry=registry,
        keychain=MemoryKeychain(),
    )
    registry.register("grok", agent)

    @app.get("/__e2e/protocol")
    async def protocol_contract() -> dict[str, Any]:
        return {
            "clientEvents": event_types(ClientEvent),
            "sessionEvents": event_types(SessionEvent),
            "streamEvents": event_types(OsmoStreamEvent),
            "widgetTypes": widget_types(),
        }

    @app.post("/__e2e/grok/send")
    async def grok_send(payload: dict[str, Any] = Body(...)) -> dict[str, bool]:
        if "bytesBase64" in payload:
            grok.send(base64.b64decode(payload["bytesBase64"]))
        else:
            grok.send(payload["event"])
        return {"ok": True}

    @app.post("/__e2e/grok/wait")
    async def grok_wait(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        kind = str(payload.get("kind", "json"))
        timeout = float(payload.get("timeout", 5.0))
        if kind == "bytes":
            raw = await asyncio.to_thread(grok.next_bytes, timeout)
            return {"bytesLength": len(raw)}
        event_type = payload.get("type")
        if event_type:
            event = await asyncio.to_thread(grok.next_of, str(event_type), timeout)
            return {"event": event}
        event = await asyncio.to_thread(grok.next_json, timeout)
        return {"event": event}

    @app.post("/__e2e/grok/drain")
    async def grok_drain() -> dict[str, int]:
        drained = 0
        while True:
            try:
                grok.received.get_nowait()
                drained += 1
            except queue.Empty:
                break
        return {"drained": drained}

    @app.post("/__e2e/agent/push")
    async def agent_push(payload: dict[str, Any] = Body(...)) -> dict[str, int]:
        items = payload.get("steps", [])
        agent.push(items)
        return {"queued": len(agent.steps)}

    @app.get("/__e2e/agent/seen")
    async def agent_seen() -> dict[str, list[str]]:
        return {"seen": agent.seen}

    if (static := os.getenv("OSMO_STATIC_DIR")) is not None:
        app.mount("/", StaticFiles(directory=static, html=True))

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.listen(128)

    server = OsmoServer(app, host="127.0.0.1", port=port, log_level="warning")

    async def serve_app() -> None:
        async def announce() -> None:
            while not server.started:
                await asyncio.sleep(0.01)
            sys.stdout.write(json.dumps({"port": port, "pid": os.getpid(), "vaultDir": str(vault_dir)}) + "\n")
            sys.stdout.flush()

        task = asyncio.create_task(announce())
        try:
            await server.serve(sockets=[sock])
        finally:
            task.cancel()
            sock.close()

    asyncio.run(serve_app())


if __name__ == "__main__":
    main()
