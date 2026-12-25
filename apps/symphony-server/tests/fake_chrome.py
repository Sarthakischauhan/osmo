"""A fake Chrome on a fake CDP endpoint, and the helpers browser tests drive it with."""

from __future__ import annotations

import asyncio
import itertools
import json
import stat
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
from core_harness import EventSink
from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed

import symphony_server.browser.guard as browser_guard
from symphony_server.browser.sessions import BrowserSessions
from symphony_server.browser.tools import browser_tools
from symphony_server.protocol import ServerEvent, WidgetUpdate
from symphony_server.widgets import WidgetBoard

# Chrome's screencast frames are JPEG by default; these are the start of a JPEG's base64 and nothing more.
FRAMES = ["/9j/AAAA", "/9j/BBBB", "/9j/CCCC"]
# What Chrome reports about every frame's page (the viewport in CSS pixels).
VIEWPORT = {"deviceWidth": 800, "deviceHeight": 600}
PAGE = "http://shop.test/"
# What the fake resolver answers for a host by default: a public address (example.com's).
PUBLIC_ADDRESS = "93.184.215.14"
STUB = """#!/bin/sh
echo $$ > "$FAKE_CHROME_PID"
# The arguments it was started with (the profile, headless or not).
echo "$*" > "$FAKE_CHROME_ARGS"
# A helper process, as chrome has (renderers, GPU): it must not outlive the browser.
sleep 60 >/dev/null 2>&1 &
echo $! > "$FAKE_CHROME_CHILD"
for arg in "$@"; do
  case "$arg" in --user-data-dir=*) echo "${arg#--user-data-dir=}" > "$FAKE_CHROME_PROFILE" ;; esac
done
case "$FAKE_CHROME_MODE" in
  crash) echo "no display" >&2; exit 1 ;;
  hang) exec sleep 60 ;;
esac
echo "DevTools listening on $FAKE_CHROME_URL" >&2
wait
"""
AX_NODES = [
    {
        "nodeId": "1",
        "role": {"value": "RootWebArea"},
        "name": {"value": "Shop"},
        "backendDOMNodeId": 1,
        "properties": [{"name": "focusable", "value": {"value": True}}],
    },
    {
        "nodeId": "2",
        "role": {"value": "textbox"},
        "name": {"value": "Search products"},
        "backendDOMNodeId": 2,
        "properties": [{"name": "focusable", "value": {"value": True}}],
    },
    {
        "nodeId": "3",
        "role": {"value": "button"},
        "name": {"value": "Buy now"},
        "backendDOMNodeId": 3,
        "properties": [{"name": "focusable", "value": {"value": True}}],
    },
    {"nodeId": "4", "role": {"value": "paragraph"}, "name": {"value": ""}, "backendDOMNodeId": 4, "properties": []},
    {
        "nodeId": "5",
        "ignored": True,
        "role": {"value": "none"},
        "backendDOMNodeId": 5,
        "properties": [{"name": "focusable", "value": {"value": True}}],
    },
]


def process_runs(pid: int) -> bool:
    """The process exists and is not a zombie (a killed process nobody has waited for yet)."""
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, check=False).stdout.strip()
    return bool(state) and not state.startswith("Z")


def until(condition: Callable[[], bool]) -> None:
    for _ in range(500):
        if condition():
            return
        time.sleep(0.01)
    raise AssertionError("timed out")


class FakeChrome:
    """A DevTools endpoint plus a stub `chrome` executable that announces it, as a real Chrome does on stderr."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        # Methods the endpoint takes but never answers, to catch a run mid-call.
        self.stall: set[str] = set()
        # Answers a test sets for some methods: a result, or a function of the params that makes one.
        self.answers: dict[str, dict[str, Any] | Callable[[dict[str, Any]], dict[str, Any]]] = {}
        self.connections: set[ServerConnection] = set()
        # Navigations go through Fetch interception as in Chrome: every hop (the page, then each redirect in
        # `redirects`) is paused until the browser session continues or fails it.
        self.redirects: dict[str, str] = {}
        self.verdicts: dict[str, asyncio.Future[str]] = {}
        self.request_ids = itertools.count(1)
        self.navigations: set[asyncio.Future[None]] = set()
        # What the guard's resolver answers per host: a public address unless a test says otherwise.
        self.dns: dict[str, list[str]] = {}

        async def resolve(host: str) -> list[str]:
            return self.dns.get(host, [PUBLIC_ADDRESS])

        monkeypatch.setattr(browser_guard, "system_resolve", resolve)
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.thread.start()
        # Profiles go under the test's directory, so stale-profile reaping never looks at the machine's.
        monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
        monkeypatch.setenv("TMPDIR", str(tmp_path))

        async def listen() -> Server:
            return await serve(self.handle, "127.0.0.1", 0)

        server = asyncio.run_coroutine_threadsafe(listen(), self.loop).result(5)
        port = server.sockets[0].getsockname()[1]
        self.pid_file, self.profile_file, self.child_file = tmp_path / "chrome.pid", tmp_path / "chrome.profile", tmp_path / "chrome.child"
        self.executable = tmp_path / "chrome"
        self.executable.write_text(STUB)
        self.executable.chmod(self.executable.stat().st_mode | stat.S_IXUSR)
        monkeypatch.setenv("FAKE_CHROME_URL", f"ws://127.0.0.1:{port}/devtools/browser/fake")
        monkeypatch.setenv("FAKE_CHROME_PID", str(self.pid_file))
        monkeypatch.setenv("FAKE_CHROME_PROFILE", str(self.profile_file))
        monkeypatch.setenv("FAKE_CHROME_CHILD", str(self.child_file))
        monkeypatch.setenv("FAKE_CHROME_MODE", "ok")
        self.args_file = tmp_path / "chrome.args"
        monkeypatch.setenv("FAKE_CHROME_ARGS", str(self.args_file))
        self.server = server

    def methods(self) -> list[str]:
        return [method for method, _ in self.calls]

    def params(self, method: str) -> list[dict[str, Any]]:
        return [params for name, params in self.calls if name == method]

    @property
    def pid(self) -> int:
        return int(self.pid_file.read_text())

    @property
    def profile(self) -> Path:
        return Path(self.profile_file.read_text().strip())

    def running(self) -> bool:
        return process_runs(self.pid)

    def child_running(self) -> bool:
        return process_runs(int(self.child_file.read_text()))

    def push_frame(self, data: str) -> None:
        """Chrome shows another frame of its own accord (the page changed); it needs no ack."""
        body = {"method": "Page.screencastFrame", "params": {"data": data, "sessionId": 99, "metadata": VIEWPORT}, "sessionId": "S1"}

        async def send() -> None:
            for connection in self.connections:
                await connection.send(json.dumps(body))

        asyncio.run_coroutine_threadsafe(send(), self.loop).result(5)

    def push(self, method: str, params: dict[str, Any], session: str | None = "S1") -> None:
        """Chrome sends an event of its own accord (a dialog, a tab opening), on a page's session or the browser's."""
        body: dict[str, Any] = {"method": method, "params": params, **({"sessionId": session} if session else {})}

        async def send() -> None:
            for connection in self.connections:
                await connection.send(json.dumps(body))

        asyncio.run_coroutine_threadsafe(send(), self.loop).result(5)

    async def handle(self, connection: ServerConnection) -> None:
        self.connections.add(connection)
        try:
            async for raw in connection:
                message = json.loads(raw)
                method, params = message["method"], message["params"]
                # A page's events come on the session (tab) the command was sent to.
                session = message.get("sessionId") or "S1"
                self.calls.append((method, params))
                if method in self.stall:
                    continue
                if method in ("Fetch.continueRequest", "Fetch.failRequest"):
                    verdict = self.verdicts.pop(params["requestId"], None)
                    if verdict is not None:
                        verdict.set_result(method)
                found = self.answers.get(method)
                # Chrome holds requests only once Fetch interception is on.
                intercepting = "Fetch.enable" in self.methods()
                if found is None and intercepting and method == "Page.navigate" and urlsplit(params["url"]).scheme in ("http", "https"):
                    self.navigations.add(asyncio.ensure_future(self.navigate_through(connection, message["id"], params["url"], session)))
                    continue
                result, after = ((found(params) if callable(found) else found), []) if found is not None else self.answer(method, params, session)
                await connection.send(json.dumps({"id": message["id"], "result": result}))
                for event in after:
                    await connection.send(json.dumps(event))
        except ConnectionClosed:
            pass  # the browser's client hung up (the session closed) mid-send
        finally:
            self.connections.discard(connection)

    def pause(self, url: str, resource_type: str) -> asyncio.Future[str]:
        """Pause a request as Chrome's Fetch interception does; the future gets the method the session answered with."""
        request_id = f"R{next(self.request_ids)}"
        verdict: asyncio.Future[str] = self.loop.create_future()
        self.verdicts[request_id] = verdict
        body = {"method": "Fetch.requestPaused", "params": {"requestId": request_id, "request": {"url": url}, "resourceType": resource_type}}

        async def send() -> None:
            for connection in self.connections:
                await connection.send(json.dumps(body))

        self.loop.create_task(send())
        return verdict

    async def request(self, url: str, resource_type: str = "Image") -> str:
        """A page's request of its own accord (a subresource, a worker's fetch): how the session answered it."""

        async def wait() -> str:
            if "Fetch.enable" not in self.methods():
                return "not intercepted"
            return await self.pause(url, resource_type)

        async with asyncio.timeout(5):
            return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(wait(), self.loop))

    async def navigate_through(self, connection: ServerConnection, message_id: int, url: str, session: str = "S1") -> None:
        """Page.navigate with each hop paused first; a failed hop ends it with Chrome's ERR_BLOCKED_BY_CLIENT."""
        hop = url
        while True:
            async with asyncio.timeout(5):
                verdict = await self.pause(hop, "Document")
            if verdict == "Fetch.failRequest":
                await connection.send(json.dumps({"id": message_id, "result": {"frameId": "F1", "loaderId": "L1", "errorText": "net::ERR_BLOCKED_BY_CLIENT"}}))
                return
            if hop not in self.redirects:
                break
            hop = self.redirects[hop]
        result, after = self.answer("Page.navigate", {"url": hop}, session)
        await connection.send(json.dumps({"id": message_id, "result": result}))
        for event in after:
            await connection.send(json.dumps(event))

    def answer(self, method: str, params: dict[str, Any], session: str = "S1") -> tuple[dict[str, Any], list[dict[str, Any]]]:
        def event(name: str, body: dict[str, Any]) -> dict[str, Any]:
            return {"method": name, "params": body, "sessionId": session}

        def frame(number: int) -> list[dict[str, Any]]:
            return [event("Page.screencastFrame", {"data": FRAMES[number - 1], "sessionId": number, "metadata": VIEWPORT})] if number <= len(FRAMES) else []

        if method == "Target.createTarget":
            return {"targetId": "T1"}, []
        if method == "Target.attachToTarget":
            return {"sessionId": "S1"}, []
        if method == "Page.startScreencast":
            return {}, frame(1)
        if method == "Page.screencastFrameAck":
            return {}, frame(params["sessionId"] + 1)
        if method == "Page.navigate" and params["url"].endswith(".invalid/"):
            return {"frameId": "F1", "errorText": "net::ERR_NAME_NOT_RESOLVED"}, []
        if method == "Page.navigate":
            return {"frameId": "F1", "loaderId": "L1"}, [
                event("Page.frameNavigated", {"frame": {"id": "F1", "url": params["url"]}}),
                event("Page.loadEventFired", {"timestamp": 1}),
            ]
        if method == "Runtime.evaluate" and "location.href" in params["expression"]:
            return {"result": {"type": "object", "value": {"url": PAGE, "title": "Shop", "text": "Boots\n$80"}}}, []
        if method == "Page.navigateToHistoryEntry":
            return {}, [event("Page.loadEventFired", {"timestamp": 2})]
        if method == "Accessibility.getFullAXTree":
            return {"nodes": AX_NODES}, []
        if method == "DOM.getBoxModel":
            return {"model": {"content": [10, 20, 110, 20, 110, 60, 10, 60]}}, []
        return {}, []

    def close(self) -> None:

        async def stop() -> None:
            self.server.close()
            await self.server.wait_closed()

        asyncio.run_coroutine_threadsafe(stop(), self.loop).result(5)
        self.loop.call_soon_threadsafe(self.loop.stop)
        self.thread.join(5)


class Shown:
    """What the browser sessions show on their threads: events by thread id."""

    def __init__(self) -> None:
        self.events: list[tuple[str, ServerEvent]] = []

    async def show(self, thread_id: str, event: ServerEvent) -> None:
        self.events.append((thread_id, event))

    def updates(self) -> list[dict[str, Any]]:
        return [event.patch for _, event in self.events if isinstance(event, WidgetUpdate)]


class Clock:
    """The time the idle check sees, moved by the test."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def sessions_for(chrome: FakeChrome | None, clock: Clock | None = None) -> tuple[BrowserSessions, Shown]:
    sessions = BrowserSessions(str(chrome.executable) if chrome else None, WidgetBoard(), *([clock] if clock else []))
    shown = Shown()
    sessions.show = shown.show
    return sessions, shown


async def use(sessions: BrowserSessions, name: str, **args: Any) -> dict[str, Any]:
    tool = next(tool for tool in browser_tools(sessions) if tool.name == name)
    result: dict[str, Any] = json.loads(await tool.execute(sink=EventSink(), args=args))
    return result


async def settle(shown: Shown, patch_key: str, count: int) -> None:
    """Wait until `count` updates carrying `patch_key` have been shown."""
    for _ in range(500):
        if sum(patch_key in patch for patch in shown.updates()) >= count:
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"timed out waiting for {count} {patch_key!r} updates: {shown.updates()}")
