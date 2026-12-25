"""Run modes: run_agent's `computer` mode runs the screen-only preset, and the screen is one run's at a time."""

from __future__ import annotations

import asyncio
import json
import queue
from collections.abc import AsyncGenerator
from typing import Any

import pytest
from conftest import FakeGrok
from core_ai.types import Message, StreamEvent
from core_harness import ControlPlaneEvent
from test_agent_phases import runs_with_observer
from test_agents import Step, told
from test_desktop import SCREEN, SeeingAgent, desktop_client, finished, screenshot
from test_session import answer, call, next_event, say, start, tool_output

from osmo_server.agent.computer import NOT_ENABLED, SCREEN_BUSY, ComputerTool, Desktops, DesktopSession
from osmo_server.agent.link import MODE, RUN_ID, RUN_THREAD
from osmo_server.agent.modes import run_mode
from osmo_server.agent.runs import SAY_WHILE_DRAWING, SAY_WITHOUT_DRAWING, STILL_DRAWING
from osmo_server.protocol import DesktopRequest


class RecordingAgent(SeeingAgent):
    """A SeeingAgent that also keeps the system prompt and the tool names of every agent call."""

    def __init__(self, steps: list[Step]) -> None:
        super().__init__(steps)
        self.prompts: list[str] = []
        self.tools: list[list[str]] = []

    async def stream(self, model_name: str, messages: list[Message], tools: list[dict[str, Any]] = [], *args: Any, **kwargs: Any) -> AsyncGenerator[StreamEvent, None]:  # noqa: B006
        if not any(isinstance(m.content, list) for m in messages):
            self.prompts.append(next((str(m.content) for m in messages if m.role == "system"), ""))
            self.tools.append(sorted(str(tool.get("name") or tool.get("function", {}).get("name")) for tool in tools))
        async for event in super().stream(model_name, messages, tools, *args, **kwargs):
            yield event


# ------------------------------------------------------------------ the parts


def test_a_run_without_a_mode_is_a_default_run() -> None:
    assert run_mode({}) == "default"
    assert run_mode({MODE: "computer"}) == "computer"
    assert run_mode({MODE: "draw"}) == "draw"
    assert run_mode({MODE: "something-new"}) == "default"


def test_the_screen_is_held_by_one_run_until_it_lets_go() -> None:
    desktops = Desktops()
    assert desktops.claim("a") is None
    assert desktops.claim("a") is None
    assert desktops.claim("b") == "a"
    desktops.release("b")
    assert desktops.claim("b") == "a"
    desktops.release("a")
    assert desktops.claim("b") is None


async def test_the_computer_tool_refuses_a_run_that_does_not_hold_the_screen() -> None:
    sent: list[DesktopRequest] = []

    async def emit(request: DesktopRequest) -> None:
        sent.append(request)

    desktops = Desktops()
    desktop = DesktopSession(emit)
    desktop.configure(True)
    desktops.attach("t1", desktop)
    desktops.claim("run-a")
    tool = ComputerTool(access=None, desktops=desktops)  # type: ignore[arg-type]

    async def as_run(run_id: str) -> dict[str, Any]:
        RUN_THREAD.set("t1")
        RUN_ID.set(run_id)
        return dict(json.loads(await tool.execute(sink=None, args={"action": "wait", "seconds": 0.5, "observe": False})))

    assert await asyncio.create_task(as_run("run-b")) == {"error": SCREEN_BUSY.format(holder="run-a")}
    assert await asyncio.create_task(as_run("run-a")) == {"done": "wait"}
    assert not sent


# ------------------------------------------------------------------ through the app


def test_a_computer_run_gets_the_screen_preset(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(tool="computer", arguments=json.dumps({"action": "observe"})), Step(text="Finder is in front.")])
    with desktop_client(agent, tool_categories=("search", "desktop"), exa_api_key="exa-key") as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "What app is in front?")
        call(grok, "run_agent", {"task": "Say which app is in front", "mode": "computer"}, "delegate")
        assert tool_output(grok)["status"] == "running"
        screenshot(ws, next_event(ws, "desktop.request"))
        assert finished(ws)["result"] == "Finder is in front."
    assert agent.tools[0] == ["computer", "screen_draw"]
    assert agent.prompts[0].startswith("You are Osmo's computer agent.")
    assert SCREEN in agent.seen[-1]


def test_a_default_run_hands_the_screen_to_a_subagent(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Done.")])
    with desktop_client(agent, tool_categories=("search", "desktop"), exa_api_key="exa-key") as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "Look something up")
        call(grok, "run_agent", {"task": "Look up the weather"}, "delegate")
        assert tool_output(grok)["status"] == "running"
        assert finished(ws)["result"] == "Done."
    # It draws on the screen (screen_draw) but does not operate it.
    assert {"spawn_agent", "web_search", "screen_draw"} <= set(agent.tools[0]) and "computer" not in agent.tools[0]
    assert agent.prompts[0].startswith("You are Osmo's background agent.")


def test_a_computer_run_needs_computer_support(grok: FakeGrok) -> None:
    with desktop_client(RecordingAgent([])) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "Open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "computer"}, "delegate")
        assert tool_output(grok) == {"error": NOT_ENABLED}
        assert client.get("/api/runs").json()["runs"] == []


def test_an_unknown_mode_is_refused(grok: FakeGrok) -> None:
    with desktop_client(RecordingAgent([])) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "Open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "turbo"}, "delegate")
        assert "mode must be one of" in tool_output(grok)["error"]


def test_a_second_computer_run_waits_for_the_screen(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Notes is open."), Step(text="Safari is open.")])
    agent.gate.clear()
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Open Notes")
        call(grok, "run_agent", {"task": "Open Notes", "mode": "computer"}, "first")
        first = tool_output(grok)["run_id"]

        say(grok, "And open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "computer"}, "second")
        assert tool_output(grok) == {"error": SCREEN_BUSY.format(holder=first)}

        agent.gate.set()
        assert finished(ws)["result"] == "Notes is open."
        # The first run let go of the screen when it finished: the next computer run starts.
        say(grok, "Now open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "computer"}, "third")
        assert tool_output(grok)["status"] == "running"
        assert finished(ws)["result"] == "Safari is open."


def test_a_finished_run_lets_go_of_the_screen_for_the_next(grok: FakeGrok) -> None:
    """A default run that used the computer holds the screen only while it runs."""
    look = Step(tool="computer", arguments=json.dumps({"action": "observe"}))
    spawn = Step(tool="spawn_agent", arguments=json.dumps({"prompt": "Say which app is in front"}))
    # Each run hands the look to its computer subagent, which holds the screen as its run.
    agent = RecordingAgent([spawn, look, Step(text="Finder."), Step(text="Finder."), spawn, look, Step(text="Safari."), Step(text="Safari.")])
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        for asked, seen in (("What is in front?", "Finder."), ("And now?", "Safari.")):
            say(grok, asked)
            call(grok, "run_agent", {"task": asked}, asked)
            assert tool_output(grok)["status"] == "running"
            looked = False
            while True:
                event = json.loads(ws.receive_text())
                if event["type"] == "desktop.request":
                    screenshot(ws, event)
                    looked = True
                elif event["type"] == "agent.update" and event["status"] != "running":
                    break
            # Refused with SCREEN_BUSY, the run would end without asking the desktop for a look.
            assert looked, asked
            assert event["result"] == seen


def test_the_computer_subagent_asks_for_approval_like_its_run(grok: FakeGrok) -> None:
    """A child would get none of its parent's add-ons: the subagent is given the run's approvals, so a gated computer
    step still waits for the user (and runs nothing when denied)."""
    agent = RecordingAgent([
        Step(tool="spawn_agent", arguments=json.dumps({"prompt": "Click Settings"})),
        Step(tool="computer", arguments=json.dumps({"action": "click", "x": 0.5, "y": 0.5, "target": "Settings"})),
        Step(text="The click was denied."),
        Step(text="You denied the click."),
    ])
    with desktop_client(agent, approval_tools=("computer",)) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Click settings")
        call(grok, "run_agent", {"task": "Click Settings"}, "delegate")
        run_id = tool_output(grok)["run_id"]
        asked = next_event(ws, "approval.request")
        assert asked["runId"] == run_id and asked["tool"] == "computer"
        assert client.post(f"/api/approvals/{asked['approvalId']}", json={"approved": False}).status_code == 204
        while True:
            event = json.loads(ws.receive_text())
            assert event["type"] != "desktop.request", "a denied step reached the desktop"
            if event["type"] == "agent.update" and event["status"] not in ("running", "waiting_approval"):
                break
        assert event["status"] == "completed" and event["result"] == "You denied the click."


# ------------------------------------------------------------------ a picture beside the answer

PICTURE = {"kind": "svg", "code": '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="#c33"/></svg>', "at": {"x": 0.8, "y": 0.45}, "height": 0.4, "label": "The heart"}
HEART = {"task": "A heart cut open, with its four chambers named", "mode": "draw"}


def test_a_picture_goes_beside_the_spoken_answer_and_ends_without_a_word(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(tool="screen_draw", arguments=json.dumps(PICTURE)), Step(text="Drew a heart.")])
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "How does the heart work?")
        call(grok, "run_agent", HEART, "picture")
        output = tool_output(grok)
        assert output["status"] == "running" and output["say"] == SAY_WHILE_DRAWING
        answer(grok, "It is two pumps side by side.", "spoken")

        request = next_event(ws, "desktop.request")
        assert request["action"]["action"] == "annotate" and request["action"]["annotation"]["label"] == "The heart"
        ws.send_json({"type": "desktop.result", "requestId": request["requestId"], "result": {"shown": True}})
        assert finished(ws)["status"] == "completed"
        assert told(grok, f"[agent {output['run_id']}]").endswith("done: Drew a heart.")
        with pytest.raises(queue.Empty):
            grok.next_of("response.create", timeout=0.3)
    assert agent.tools[0] == ["screen_draw"]
    assert agent.prompts[0].startswith("You are Osmo's illustrator.")


def test_a_picture_that_fails_is_not_spoken_about() -> None:
    runs, observer = runs_with_observer()
    runs.modes["r1"] = "draw"
    asyncio.run(runs.on_event("r1", ControlPlaneEvent.typed("run_failed", {"message": "boom"})))
    assert [(notice.tag, notice.text) for notice in observer.told] == [("silent", "[agent r1] failed: boom")]


def test_a_picture_that_cannot_be_drawn_leaves_the_answer_in_words(grok: FakeGrok) -> None:
    with desktop_client(RecordingAgent([])) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        say(grok, "How does the heart work?")
        call(grok, "run_agent", HEART, "picture")
        assert tool_output(grok) == {"error": NOT_ENABLED, "say": SAY_WITHOUT_DRAWING}
        assert client.get("/api/runs").json()["runs"] == []


def test_a_picture_never_interrupts_work_on_the_screen_or_another_picture(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Notes is open."), Step(text="Drew nothing."), Step(text="Safari is open.")])
    agent.gate.clear()
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Open Notes")
        call(grok, "run_agent", {"task": "Open Notes", "mode": "computer"}, "screen")
        working = tool_output(grok)["run_id"]
        say(grok, "How does the heart work?")
        call(grok, "run_agent", HEART, "refused")
        assert tool_output(grok) == {"error": SCREEN_BUSY.format(holder=working), "say": SAY_WITHOUT_DRAWING}
        agent.gate.set()
        assert finished(ws)["result"] == "Notes is open."

        agent.gate.clear()
        say(grok, "How does the heart work?")
        call(grok, "run_agent", HEART, "picture")
        assert tool_output(grok)["status"] == "running"
        say(grok, "And the lungs?")
        call(grok, "run_agent", {"task": "Lungs filling with air", "mode": "draw"}, "second")
        assert tool_output(grok) == {"error": STILL_DRAWING, "say": SAY_WITHOUT_DRAWING}
        say(grok, "Open Safari")
        call(grok, "run_agent", {"task": "Open Safari", "mode": "computer"}, "after")
        assert tool_output(grok)["status"] == "running"
        agent.gate.set()
        assert {finished(ws)["status"], finished(ws)["status"]} == {"completed"}
