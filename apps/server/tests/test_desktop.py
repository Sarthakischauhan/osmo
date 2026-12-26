"""Computer support: requests go to the desktop app of the run's thread, every action comes back with a look at the
screen, and a dropped voice session or a reconnect does not take the screen away from a run."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from typing import Any

import httpx
import pytest
from conftest import FakeGrok, make_client, xai_key_store
from core_ai import ModelRegistry
from core_ai.types import Message, StreamEvent
from fastapi.testclient import TestClient
from test_agents import ScriptedAgent, Step, told
from test_session import answer, call, next_event, say, start, tool_output

from osmo_server.agent.computer import LABEL_MAX, NOT_ENABLED, ComputerTool, Desktops, DesktopSession, label
from osmo_server.agent.link import RUN_MODEL, RUN_THREAD
from osmo_server.protocol import DesktopRequest, DesktopResult
from osmo_server.settings import Settings
from osmo_server.web_search import EXA_MCP_URL

SCREEN = "Finder is in front. The Safari icon is in the Dock at (0.52, 0.96)."
AFTER_ACTION = "Did the last action work? Say what changed and describe the controls that matter now, with click targets."


def image_question(messages: list[Message]) -> str | None:
    """The question of a screenshot-reading call (a user message with an image), else None."""
    for message in messages:
        if isinstance(message.content, list) and any(isinstance(p, dict) and p.get("type") == "image" for p in message.content):
            return next(str(p["text"]) for p in message.content if isinstance(p, dict) and p.get("type") == "text")
    return None


class SeeingAgent(ScriptedAgent):
    """The agent's model, which is also its vision model: screenshots get `screen`, every other call the next step."""

    def __init__(self, steps: list[Step], screen: str = SCREEN) -> None:
        super().__init__(steps)
        self.screen = screen
        self.looks: list[str] = []
        self.seen: list[str] = []

    async def stream(self, model_name: str, messages: list[Message], *args: Any, **kwargs: Any) -> AsyncGenerator[StreamEvent, None]:
        question = image_question(messages)
        if question is not None:
            self.looks.append(question)
            yield StreamEvent(type="text_delta", delta=self.screen)
            yield StreamEvent(type="done")
            return
        self.seen.append(str(messages))
        async for event in super().stream(model_name, messages, *args, **kwargs):
            yield event


def desktop_client(agent: ScriptedAgent, handler: Any = None, **settings: Any) -> TestClient:
    registry = ModelRegistry()
    settings.setdefault("tool_categories", ("desktop",))
    extra = {"handler": handler} if handler else {}
    client = make_client(Settings(**settings), secret_store=xai_key_store(), registry=registry, **extra)
    registry.register("grok", agent)
    return client


def screenshot(ws: Any, request: dict[str, Any]) -> None:
    assert request["action"] == {"action": "screenshot"}
    ws.send_json({"type": "desktop.result", "requestId": request["requestId"], "result": {"image": "jpeg-bytes", "width": 1440, "height": 900}})


def ok(ws: Any, request: dict[str, Any]) -> None:
    ws.send_json({"type": "desktop.result", "requestId": request["requestId"], "result": {"ok": True}})


def finished(ws: Any) -> dict[str, Any]:
    update = next_event(ws, "agent.update")
    while update["status"] not in ("completed", "failed", "cancelled"):
        update = next_event(ws, "agent.update")
    return update


# ------------------------------------------------------------------ the RPC and the registry


async def test_revocation_cancels_pending_requests_and_ignores_late_replies() -> None:
    emitted: asyncio.Queue[DesktopRequest] = asyncio.Queue()
    desktop = DesktopSession(emitted.put)
    with pytest.raises(RuntimeError, match="Computer support is off"):
        await desktop.request({"action": "screenshot"})
    desktop.configure(True)
    task = asyncio.create_task(desktop.request({"action": "screenshot"}))
    event = await emitted.get()
    desktop.resolve(DesktopResult(type="desktop.result", requestId="unrelated", result={"ok": True}))
    assert not task.done()
    desktop.configure(False)
    with pytest.raises(RuntimeError, match="stopped"):
        await task
    desktop.resolve(DesktopResult(type="desktop.result", requestId=event.requestId, result={"image": "late"}))
    assert not desktop.pending


async def test_cancelled_tool_leaves_no_pending_request() -> None:
    emitted: asyncio.Queue[DesktopRequest] = asyncio.Queue()
    desktop = DesktopSession(emitted.put)
    desktop.configure(True)
    task = asyncio.create_task(desktop.request({"action": "screenshot"}))
    await emitted.get()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not desktop.pending


async def test_a_thread_uses_its_newest_desktop_with_computer_support_on() -> None:
    async def emit(_: DesktopRequest) -> None:
        return None

    desktops = Desktops()
    app, browser_tab = DesktopSession(emit), DesktopSession(emit)
    app.configure(True)
    desktops.attach("t1", app)
    # A web tab on the same thread (no computer support) does not take the screen from the desktop app.
    desktops.attach("t1", browser_tab)
    assert desktops.get("t1") is app and desktops.get("t2") is None and desktops.get(None) is None
    browser_tab.configure(True)
    assert desktops.get("t1") is browser_tab
    desktops.detach("t1", browser_tab)
    assert desktops.get("t1") is app
    desktops.detach("t1", app)
    assert desktops.by_thread == {}


# ------------------------------------------------------------------ the computer tool


class Registry:
    """A vision model that answers every screenshot with `answer` (or raises `fail`)."""

    def __init__(self, answer: str = SCREEN, fail: Exception | None = None) -> None:
        self.answer, self.fail = answer, fail
        self.calls: list[dict[str, Any]] = []

    async def stream(self, **kwargs: Any) -> AsyncGenerator[StreamEvent, None]:
        self.calls.append(kwargs)
        if self.fail is not None:
            raise self.fail
        yield StreamEvent(type="text_delta", delta=self.answer)


class Access:
    def __init__(self, registry: Registry) -> None:
        self.registry = registry

    async def prepare(self, provider: str) -> bool:
        return provider in ("grok", "openai")


class FakeDesktop:
    """A desktop app that answers each request at once and keeps what it was asked."""

    def __init__(self) -> None:
        self.asked: list[dict[str, Any]] = []
        self.session = DesktopSession(self.emit)
        self.session.configure(True)

    async def emit(self, request: DesktopRequest) -> None:
        self.asked.append(request.action)
        shot = {"image": "jpeg-bytes", "width": 1440, "height": 900} if request.action["action"] == "screenshot" else {"ok": True}
        self.session.resolve(DesktopResult(type="desktop.result", requestId=request.requestId, result=shot))


@pytest.fixture
def linked(monkeypatch: pytest.MonkeyPatch) -> tuple[Desktops, FakeDesktop]:
    """A run on thread t1 with model grok:agent-model, and t1's desktop app with computer support on."""
    monkeypatch.setattr("osmo_server.agent.computer.SETTLE_S", 0)
    desktops, desktop = Desktops(), FakeDesktop()
    desktops.attach("t1", desktop.session)
    RUN_THREAD.set("t1")
    RUN_MODEL.set("grok:agent-model")
    return desktops, desktop


async def act(tool: ComputerTool, **args: Any) -> dict[str, Any]:
    result: dict[str, Any] = json.loads(await tool.execute(sink=None, args=args))
    return result


async def test_observing_reads_the_screenshot_with_the_runs_own_model(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, desktop = linked
    registry = Registry()
    tool = ComputerTool(Access(registry), desktops)  # type: ignore[arg-type]

    result = await act(tool, action="observe", question="Where is Safari?")

    assert result == {"screen": SCREEN, "width": 1440, "height": 900}
    assert desktop.asked == [{"action": "screenshot"}]
    [vision] = registry.calls
    # No OSMO_DESKTOP_VISION_MODEL: the run's own model reads the screen. The image goes to it and nowhere else.
    assert vision["model_id"] == "grok:agent-model"
    assert vision["messages"][1].content == [{"type": "text", "text": "Where is Safari?"}, {"type": "image", "media_type": "image/jpeg", "data": "jpeg-bytes"}]
    assert "jpeg-bytes" not in json.dumps(result)


async def test_a_configured_vision_model_wins_over_the_runs_model(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, _ = linked
    registry = Registry()
    await act(ComputerTool(Access(registry), desktops, "openai:vision"), action="observe")  # type: ignore[arg-type]
    assert registry.calls[0]["model_id"] == "openai:vision"


async def test_every_action_comes_back_with_a_look_at_the_screen(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, desktop = linked
    registry = Registry("Safari opened; its address bar is at (0.5, 0.08).")
    tool = ComputerTool(Access(registry), desktops)  # type: ignore[arg-type]

    clicked = await act(tool, action="click", x=0.52, y=0.96, target="the Safari icon", question="Did Safari open?")
    typed = await act(tool, action="type", text="apple.com", observe=False)
    waited = await act(tool, action="wait", seconds=0.5)

    assert clicked == {"done": "click", "screen": "Safari opened; its address bar is at (0.5, 0.08).", "width": 1440, "height": 900}
    assert typed == {"done": "type"}
    assert waited["done"] == "wait" and "screen" in waited
    # Only what the desktop app accepts is sent: the target as the label it shows, no question or observe flag.
    assert desktop.asked == [
        {"action": "click", "x": 0.52, "y": 0.96, "button": "left", "label": "the Safari icon"},
        {"action": "screenshot"},
        {"action": "type", "text": "apple.com"},
        {"action": "screenshot"},
    ]
    assert [c["messages"][1].content[0]["text"] for c in registry.calls] == ["Did Safari open?", AFTER_ACTION]


async def test_the_target_goes_to_the_desktop_as_the_label_beside_its_cursor(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, desktop = linked
    tool = ComputerTool(Access(Registry()), desktops)  # type: ignore[arg-type]

    await act(tool, action="click", x=0.5, y=0.5, target="  Send\tbutton  ", observe=False)
    await act(tool, action="type", text="hi", target="the\x00 search\nfield\x7f", observe=False)
    await act(tool, action="key", keys=["enter"], target="", observe=False)
    await act(tool, action="scroll", amount=-3, target=" \t\n ", observe=False)
    await act(tool, action="observe", question="Is it sent?")

    assert desktop.asked == [
        {"action": "click", "x": 0.5, "y": 0.5, "button": "left", "label": "Send button"},
        {"action": "type", "text": "hi", "label": "the search field"},
        # No target, or only whitespace: no label at all.
        {"action": "key", "keys": ["enter"]},
        {"action": "scroll", "amount": -3},
        # A screenshot never carries a label.
        {"action": "screenshot"},
    ]


async def test_a_label_has_no_control_characters_and_at_most_its_maximum_length() -> None:
    assert label("a\x00b\x1bc\x85d\u200be") == "a b c d\u200be"
    assert label("\r\n") == ""
    long = label("x" * (LABEL_MAX - 1) + " " + "y" * 50)
    assert len(long) == LABEL_MAX - 1 and long == "x" * (LABEL_MAX - 1)
    assert len(label("z" * 500)) == LABEL_MAX


async def test_a_failed_look_after_an_action_still_says_the_action_happened(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, desktop = linked
    tool = ComputerTool(Access(Registry(fail=ValueError("model does not accept images"))), desktops)  # type: ignore[arg-type]

    result = await act(tool, action="key", keys=["command", "space"])

    assert result["done"] == "key"
    assert "could not read the screenshot: model does not accept images" in result["observe_error"]
    assert desktop.asked[0] == {"action": "key", "keys": ["command", "space"]}


async def test_bad_calls_get_errors_the_agent_can_act_on(linked: tuple[Desktops, FakeDesktop]) -> None:
    desktops, desktop = linked
    tool = ComputerTool(Access(Registry()), desktops)  # type: ignore[arg-type]

    assert (await act(tool, action="click"))["error"] == "click needs x, y"
    assert "x" in (await act(tool, action="click", x=2, y=0.5))["error"]
    assert "action" in (await act(tool, action="drag"))["error"]
    desktop.session.configure(False)
    assert (await act(tool, action="observe"))["error"] == NOT_ENABLED
    # Another thread's run never reaches this desktop.
    desktop.session.configure(True)
    RUN_THREAD.set("another-thread")
    assert (await act(tool, action="observe"))["error"] == NOT_ENABLED
    assert desktop.asked == []


# ------------------------------------------------------------------ through the app


def test_only_the_computer_preset_operates_the_screen() -> None:
    from osmo_server.app import AGENT_TOOLS, COMPUTER_RUN_TOOLS, DRAW_RUN_TOOLS, VOICE_TOOLS

    # A default run hands the screen to its computer subagent (spawn_agent) rather than having the tool itself; it may
    # draw there (screen_draw), which never touches the screen. The voice model does neither.
    assert "computer" not in VOICE_TOOLS and "computer" not in AGENT_TOOLS and COMPUTER_RUN_TOOLS == {"computer", "screen_draw"}
    assert "screen_draw" in AGENT_TOOLS and "screen_draw" not in VOICE_TOOLS and DRAW_RUN_TOOLS == {"screen_draw"}


def spawn(goal: str) -> Step:
    """The default run's step that hands `goal` to its computer subagent."""
    return Step(tool="spawn_agent", arguments=json.dumps({"prompt": goal, "label": "screen"}))


def test_an_agent_run_operates_the_desktop_of_its_thread_until_revoked(grok: FakeGrok) -> None:
    steps = [
        Step(tool="computer", arguments=json.dumps({"action": "click", "x": 0.8, "y": 0.2, "target": "Settings", "observe": False})),
        Step(tool="computer", arguments=json.dumps({"action": "key", "keys": ["enter"], "observe": False})),
        Step(text="Clicked settings; computer support was turned off before Enter."),
    ]
    with desktop_client(SeeingAgent(steps)) as client, client.websocket_connect("/ws") as ws:
        update = start(ws, grok)
        assert "computer" not in {tool["name"] for tool in update["session"]["tools"]}
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Click settings and press enter")
        call(grok, "run_agent", {"task": "Click settings, then press Enter", "mode": "computer"}, "delegate")
        started = tool_output(grok)
        assert started["status"] == "running"

        request = next_event(ws, "desktop.request")
        assert request["action"] == {"action": "click", "x": 0.8, "y": 0.2, "button": "left", "label": "Settings"}
        # Only the socket the request went to can answer it.
        with client.websocket_connect("/ws") as other:
            other.send_json({"type": "desktop.result", "requestId": request["requestId"], "result": {"ok": "wrong socket"}})
        ok(ws, request)

        # Turning computer support off stops the request still waiting; the run goes on and finishes.
        next_event(ws, "desktop.request")
        ws.send_json({"type": "desktop.configure", "enabled": False})
        done = finished(ws)
        assert done["runId"] == started["run_id"]
        assert done["result"] == "Clicked settings; computer support was turned off before Enter."


def test_without_computer_support_the_agent_is_told_to_ask_for_it(grok: FakeGrok) -> None:
    # A default run's computer subagent finds computer support off and says so; the run reports it.
    agent = SeeingAgent([
        spawn("Describe the screen"),
        Step(tool="computer", arguments=json.dumps({"action": "observe"})),
        Step(text="Computer support is off."),
        Step(text="Computer support is off."),
    ])
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "What is on my screen?")
        call(grok, "run_agent", {"task": "Describe the screen"}, "delegate")
        assert tool_output(grok)["status"] == "running"
        assert finished(ws)["result"] == "Computer support is off."
        assert any(NOT_ENABLED in seen for seen in agent.seen)


def test_the_screen_stays_with_the_run_when_the_voice_session_ends(grok: FakeGrok) -> None:
    """Before, closing the voice session turned computer support off, so a run lost the screen mid-task."""
    agent = SeeingAgent([
        Step(tool="computer", arguments=json.dumps({"action": "click", "x": 0.52, "y": 0.96, "target": "the Safari icon"})),
        Step(text="Safari is open."),
    ])
    agent.gate.clear()
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "computer"}, "delegate")
        assert tool_output(grok)["status"] == "running"
        ws.send_json({"type": "session.end"})
        while next_event(ws, "state")["state"] != "idle":
            pass
        agent.gate.set()

        phases: list[str | None] = []
        asked: list[str] = []
        while True:
            event = json.loads(ws.receive_text())
            if event["type"] == "desktop.request":
                asked.append(event["action"]["action"])
                (screenshot if event["action"]["action"] == "screenshot" else ok)(ws, event)
            elif event["type"] == "agent.update":
                if event["status"] != "running":
                    break
                phases.append(event.get("phase"))
        assert asked == ["click", "screenshot"]
        assert event["status"] == "completed" and event["result"] == "Safari is open."
        assert "Clicking · the Safari icon" in phases
        assert agent.looks == [AFTER_ACTION]
        assert SCREEN in agent.seen[-1]


def test_a_run_finds_the_desktop_of_a_socket_that_opens_its_thread_later(grok: FakeGrok) -> None:
    """A run started from Tasks (or before a reconnect) uses the desktop app that opens its thread afterwards."""
    agent = SeeingAgent([
        spawn("Say which app is in front"),
        Step(tool="computer", arguments=json.dumps({"action": "observe", "question": "What app is in front?"})),
        Step(text="Finder."),
        Step(text="Finder."),
    ])
    agent.gate.clear()
    with desktop_client(agent) as client:
        thread = client.post("/api/threads", json={"title": "Screen"}).json()
        started = client.post("/api/runs/start/task", json={"threadId": thread["id"], "task": "What app is in front?"})
        assert started.status_code == 201
        with client.websocket_connect("/ws") as ws:
            ws.send_text(json.dumps({"type": "session.start", "voice": "eve", "threadId": thread["id"]}))
            assert next_event(ws, "state")["state"] == "listening"
            ws.send_json({"type": "desktop.configure", "enabled": True})
            next_event(ws, "voice.configured")
            agent.gate.set()
            screenshot(ws, next_event(ws, "desktop.request"))
            assert finished(ws)["result"] == "Finder."
        assert agent.looks == ["What app is in front?"]


# ------------------------------------------------------------------ the demo, end to end


def test_the_demo_voice_hands_off_the_agent_searches_then_works_the_screen(grok: FakeGrok) -> None:
    """The demo path: the user asks by voice, the voice model hands the task to run_agent and keeps talking, the agent
    searches the web, then opens a page on the user's screen (each action comes back with a look), and the answer is
    spoken back."""
    searches: list[str] = []

    def exa(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == EXA_MCP_URL
        searches.append(json.loads(request.content)["params"]["arguments"]["query"])
        reply = {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "Title: SFO weather\nSunny, 64F."}]}}
        return httpx.Response(200, text=f"event: message\ndata: {json.dumps(reply)}\n\n")

    agent = SeeingAgent([
        Step(tool="web_search", arguments=json.dumps({"query": "weather in San Francisco today"})),
        # The research is the run's; the screen is its computer subagent's.
        spawn("Open Safari on the user's Mac."),
        Step(tool="computer", arguments=json.dumps({"action": "key", "keys": ["command", "space"], "observe": False})),
        Step(tool="computer", arguments=json.dumps({"action": "type", "text": "Safari", "observe": False})),
        Step(tool="computer", arguments=json.dumps({"action": "key", "keys": ["enter"]})),
        Step(text="Safari is open on a blank page."),
        Step(text="It's sunny and 64 in San Francisco, and Safari is open."),
    ], screen="Safari is open on a blank page.")
    with desktop_client(agent, exa, tool_categories=("search", "desktop"), exa_api_key="exa-key") as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "What's the weather in San Francisco, and open Safari for me")
        call(grok, "run_agent", {"task": "Look up today's weather in San Francisco, then open Safari on the user's Mac."}, "delegate")
        output = tool_output(grok)
        assert output["status"] == "running"
        run_id = output["run_id"]
        answer(grok, "On it.", "ack")

        asked: list[Any] = []
        phases: list[str | None] = []
        while True:
            event = json.loads(ws.receive_text())
            if event["type"] == "desktop.request":
                action = event["action"]
                asked.append(action.get("keys") or action.get("text") or action["action"])
                (screenshot if action["action"] == "screenshot" else ok)(ws, event)
            elif event["type"] == "agent.update":
                if event["status"] != "running":
                    break
                phases.append(event.get("phase"))
        assert searches == ["weather in San Francisco today"]
        # Two chained steps with no look, then the last one comes back with a screenshot read by the run's model.
        assert asked == [["command", "space"], "Safari", ["enter"], "screenshot"]
        assert agent.looks == [AFTER_ACTION]
        assert "Safari is open on a blank page." in agent.seen[-1]  # the subagent's report, in the run's last turn
        assert {"Pressing · command+space", "Typing · “Safari”", "Pressing · enter"} <= set(phases)
        assert event["status"] == "completed"
        assert told(grok, f"[agent {run_id}]") == f"[agent {run_id}] done: It's sunny and 64 in San Francisco, and Safari is open."
