"""Drawing on the user's screen: what screen_draw accepts (the overlay's contract and limits), what the desktop app is
sent, what the agent is told when nothing shows, and a voice-to-screen run that looks, then points and explains."""

from __future__ import annotations

import json
from typing import Any

import pytest
from conftest import FakeGrok
from pydantic import ValidationError
from test_agents import Step, told
from test_desktop import SeeingAgent, desktop_client, finished, screenshot, spawn
from test_session import answer, call, next_event, say, start, tool_output

from osmo_server.agent.computer import NOT_ENABLED, Desktops, DesktopSession
from osmo_server.agent.drawing import (
    ANNOTATION_MAX_BYTES,
    CHART_POINTS,
    HOLD_MAX_MS,
    HOLD_MIN_MS,
    LABEL_MAX,
    NODE_LABEL_MAX,
    ScreenDrawTool,
    annotation_adapter,
    annotation_payload,
)
from osmo_server.agent.link import RUN_ID, RUN_THREAD
from osmo_server.protocol import DesktopRequest, DesktopResult
from osmo_server.turn_events import activity_label

SUN = '<svg viewBox="0 0 100 100"><title>A sun</title><circle cx="50" cy="50" r="30" fill="gold"/></svg>'


def drawn(annotation: dict[str, Any]) -> dict[str, Any]:
    """`annotation` as the desktop app would be sent it."""
    return annotation_payload(annotation_adapter.validate_python(annotation))


def refused(annotation: dict[str, Any]) -> str:
    with pytest.raises(ValidationError) as caught:
        annotation_adapter.validate_python(annotation)
    return str(caught.value)


# ------------------------------------------------------------------ the contract


def test_every_kind_goes_to_the_desktop_with_the_overlays_field_names() -> None:
    assert drawn({"kind": "point", "x": 0.62, "y": 0.02, "label": "Wi-Fi"}) == {"kind": "point", "x": 0.62, "y": 0.02, "label": "Wi-Fi"}
    assert drawn({"kind": "arrow", "from": {"x": 0.1, "y": 0.1}, "to": {"x": 0.5, "y": 0.5}, "accent": "amber"}) == {
        "kind": "arrow", "from": {"x": 0.1, "y": 0.1}, "to": {"x": 0.5, "y": 0.5}, "accent": "amber",
    }
    assert drawn({"kind": "svg", "code": f"  {SUN}\n", "at": {"x": 0.5, "y": 0.2}, "anchor": [50, 100], "height": 0.3, "label": "Sunny"}) == {
        "kind": "svg", "code": SUN, "at": {"x": 0.5, "y": 0.2}, "anchor": [50.0, 100.0], "height": 0.3, "label": "Sunny",
    }
    assert drawn({"kind": "diagram", "nodes": [{"id": "a", "label": "Start", "shape": "pill"}, {"id": "b", "label": "Pay"}], "edges": [{"from": "a", "to": "b", "label": "then"}], "direction": "down"}) == {
        "kind": "diagram", "nodes": [{"id": "a", "label": "Start", "shape": "pill"}, {"id": "b", "label": "Pay"}], "edges": [{"from": "a", "to": "b", "label": "then"}], "direction": "down",
    }
    # A chart's x may come as a number (a year); it is drawn as text.
    assert drawn({"kind": "chart", "chart": "bar", "series": [{"name": "Sales", "points": [{"x": 2024, "y": 3}, {"x": 2025.5, "y": 4}, {"y": 5}]}], "unit": "$"}) == {
        "kind": "chart", "chart": "bar", "series": [{"name": "Sales", "points": [{"x": "2024", "y": 3.0}, {"x": "2025.5", "y": 4.0}, {"x": "", "y": 5.0}]}], "unit": "$",
    }
    assert drawn({"kind": "sketch", "strokes": [[{"x": 0, "y": 0}, {"x": 0.3, "y": 0.4}]]})["strokes"] == [[{"x": 0.0, "y": 0.0}, {"x": 0.3, "y": 0.4}]]


def test_coordinates_are_held_to_the_screen_and_text_and_times_to_their_limits() -> None:
    assert drawn({"kind": "point", "x": -0.5, "y": 1.7}) == {"kind": "point", "x": 0.0, "y": 1.0}
    assert drawn({"kind": "point", "x": 0.123456789, "y": 0.5})["x"] == 0.1235
    # A rect that runs off the screen is cut at its edge.
    assert drawn({"kind": "highlight", "rect": {"x": 0.8, "y": -0.1, "w": 0.5, "h": 0.3}})["rect"] == {"x": 0.8, "y": 0.0, "w": 0.2, "h": 0.3}
    assert drawn({"kind": "point", "x": 0, "y": 0, "label": "  the\x00 Wi-Fi\n icon  "})["label"] == "the  Wi-Fi  icon"
    assert len(drawn({"kind": "point", "x": 0, "y": 0, "label": "x" * 500})["label"]) == LABEL_MAX
    # A label with nothing left to show is dropped, never fatal.
    assert "label" not in drawn({"kind": "point", "x": 0, "y": 0, "label": " \t\x01 "})
    assert len(drawn({"kind": "diagram", "nodes": [{"id": "a", "label": "y" * 100}]})["nodes"][0]["label"]) == NODE_LABEL_MAX
    assert drawn({"kind": "point", "x": 0, "y": 0, "holdMs": 10})["holdMs"] == HOLD_MIN_MS
    assert drawn({"kind": "point", "x": 0, "y": 0, "holdMs": 1e9})["holdMs"] == HOLD_MAX_MS
    assert drawn({"kind": "point", "x": 0, "y": 0, "holdMs": 2500.4})["holdMs"] == 2500


def test_a_long_chart_series_is_thinned_to_the_overlays_points_first_and_last_kept() -> None:
    series = [{"name": "Price", "points": [{"x": f"d{i}", "y": i} for i in range(300)]}]
    points = drawn({"kind": "chart", "chart": "line", "series": series})["series"][0]["points"]
    assert len(points) == CHART_POINTS
    assert points[0] == {"x": "d0", "y": 0.0} and points[-1] == {"x": "d299", "y": 299.0}


@pytest.mark.parametrize(
    ("annotation", "problem"),
    [
        ({"kind": "laser", "x": 0, "y": 0}, "does not match any of the expected tags"),
        ({"x": 0.5, "y": 0.5}, "Unable to extract tag"),
        ({"kind": "point", "x": 0.5, "y": 0.5, "onClick": "rm"}, "Extra inputs"),
        ({"kind": "point", "x": float("nan"), "y": 0.5}, "finite"),
        ({"kind": "point", "x": 0.5}, "Field required"),
        ({"kind": "point", "x": 0, "y": 0, "holdMs": "soon"}, "milliseconds"),
        ({"kind": "highlight", "rect": {"x": 0.9995, "y": 0.1, "w": 0.3, "h": 0.3}}, "no area"),
        ({"kind": "highlight", "rect": {"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}, "shape": "star"}, "shape"),
        ({"kind": "highlight", "rect": {"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}, "accent": "pink"}, "accent"),
        ({"kind": "arrow", "from": {"x": 0.5, "y": 0.5}, "to": {"x": 0.501, "y": 0.5}}, "same place"),
        ({"kind": "sketch", "strokes": [[{"x": 0, "y": 0}]]}, "at least 2"),
        ({"kind": "sketch", "strokes": [[{"x": 0, "y": 0}, {"x": 1, "y": 1}]] * 25}, "at most 24"),
        ({"kind": "sketch", "strokes": [[{"x": i / 400, "y": 0.5} for i in range(400)]] * 7}, "2400 points"),
        ({"kind": "svg", "code": "<svg viewBox='0 0 9 9'><script>alert(1)</script></svg>"}, "<script> is not drawn here"),
        ({"kind": "svg", "code": "a rocket"}, "not well formed"),
        ({"kind": "svg", "code": SUN, "height": 3}, "less than or equal to 1"),
        ({"kind": "svg", "code": SUN, "rect": {"x": 0, "y": 0, "w": 1, "h": 1}, "height": 0.5}, "not both"),
        ({"kind": "svg", "paths": [{"d": "M0 0h9"}]}, "Field required"),
        ({"kind": "diagram", "nodes": []}, "at least 1"),
        ({"kind": "diagram", "nodes": [{"id": str(i), "label": "n"} for i in range(17)]}, "at most 16"),
        ({"kind": "diagram", "nodes": [{"id": "a", "label": "A"}, {"id": "a", "label": "B"}]}, "unique"),
        ({"kind": "diagram", "nodes": [{"id": "a", "label": "A"}], "edges": [{"from": "a", "to": "z"}]}, "not in nodes"),
        ({"kind": "diagram", "nodes": [{"id": "a", "label": "A"}], "edges": [{"from": "a", "to": "a"}]}, "goes nowhere"),
        ({"kind": "diagram", "nodes": [{"id": "a", "label": "  "}]}, "must not be empty"),
        ({"kind": "diagram", "nodes": [{"id": "a", "label": "A"}], "direction": "up"}, "direction"),
        ({"kind": "chart", "chart": "radar", "series": [{"name": "s", "points": [{"y": 1}]}]}, "chart"),
        ({"kind": "chart", "chart": "bar", "series": [{"name": f"s{i}", "points": [{"y": 1}]} for i in range(6)]}, "at most 5"),
        ({"kind": "chart", "chart": "bar", "series": [{"name": "s", "points": []}]}, "at least 1"),
        ({"kind": "chart", "chart": "bar", "series": [{"name": "s", "points": [{"x": "a", "y": float("inf")}]}]}, "finite"),
    ],
)
def test_what_the_overlay_cannot_draw_is_refused_with_a_reason(annotation: dict[str, Any], problem: str) -> None:
    assert problem in refused(annotation)


# ------------------------------------------------------------------ the tool


class Desktop:
    """A desktop app that answers each request with `answer` (or `error`) and keeps what it was asked."""

    def __init__(self, answer: dict[str, Any] | None = None, error: str | None = None) -> None:
        self.answer, self.error = answer if answer is not None else {"shown": True}, error
        self.asked: list[dict[str, Any]] = []
        self.session = DesktopSession(self.emit)
        self.session.configure(True)

    async def emit(self, request: DesktopRequest) -> None:
        self.asked.append(request.action)
        result = DesktopResult(type="desktop.result", requestId=request.requestId, result=None if self.error else self.answer, error=self.error)
        self.session.resolve(result)


def rig(desktop: Desktop) -> tuple[ScreenDrawTool, Desktops]:
    desktops = Desktops()
    desktops.attach("t1", desktop.session)
    RUN_THREAD.set("t1")
    RUN_ID.set("run-1")
    return ScreenDrawTool(desktops), desktops


async def draw(tool: ScreenDrawTool, **args: Any) -> dict[str, Any]:
    result: dict[str, Any] = json.loads(await tool.execute(sink=None, args=args))
    return result


async def test_a_drawing_is_one_request_with_no_look_after_it_and_a_short_result() -> None:
    desktop = Desktop()
    tool, desktops = rig(desktop)

    assert await draw(tool, kind="point", x=0.62, y=0.02, label="Wi-Fi") == {"drawn": "pointed at Wi-Fi"}
    assert await draw(tool, kind="highlight", rect={"x": 0.5, "y": 0, "w": 0.3, "h": 0.04}, shape="underline", label="the menu bar") == {"drawn": "underlined the menu bar"}
    nodes = [{"id": str(i), "label": f"Step {i}"} for i in range(5)]
    edges = [{"from": str(i), "to": str(i + 1)} for i in range(4)]
    assert await draw(tool, kind="diagram", nodes=nodes, edges=edges) == {"drawn": "drew a diagram with 5 nodes and 4 edges"}
    assert await draw(tool, kind="chart", chart="line", series=[{"name": "Price", "points": [{"y": 1}]}]) == {"drawn": "drew a line chart of Price"}
    assert await draw(tool, kind="svg", code=SUN) == {"drawn": "drew A sun"}
    assert await draw(tool, kind="svg", code=SUN, label="Sunny all day") == {"drawn": "drew Sunny all day"}

    assert [asked["action"] for asked in desktop.asked] == ["annotate"] * 6
    assert desktop.asked[0] == {"action": "annotate", "annotation": {"kind": "point", "x": 0.62, "y": 0.02, "label": "Wi-Fi"}}
    # Drawing never takes the screen: the run that next operates it is not held up by a run that only drew.
    assert desktops.holder is None


async def test_a_drawing_the_overlay_did_not_show_says_why() -> None:
    for reason, expected in [
        ("overlay_off", "switched off agent drawings"),
        ("computer_support_off", NOT_ENABLED),
        ("overlay_unavailable", "not ready"),
        ("something new", "did not show it"),
    ]:
        tool, _ = rig(Desktop({"shown": False, "reason": reason}))
        assert expected in (await draw(tool, kind="point", x=0.5, y=0.5))["not_shown"]
    tool, _ = rig(Desktop({"ok": True}))
    assert (await draw(tool, kind="point", x=0.5, y=0.5)) == {"not_shown": "the desktop app did not show it"}


async def test_without_computer_support_or_its_desktop_nothing_is_sent() -> None:
    desktop = Desktop()
    tool, _ = rig(desktop)
    desktop.session.configure(False)
    assert await draw(tool, kind="point", x=0.5, y=0.5) == {"error": NOT_ENABLED}
    desktop.session.configure(True)
    RUN_THREAD.set("another-thread")
    assert await draw(tool, kind="point", x=0.5, y=0.5) == {"error": NOT_ENABLED}
    assert desktop.asked == []


async def test_another_runs_screen_is_not_drawn_over_but_the_runs_own_is() -> None:
    desktop = Desktop()
    tool, desktops = rig(desktop)
    desktops.claim("run-2")
    assert "Another agent run (run-2) is using the screen" in (await draw(tool, kind="point", x=0.5, y=0.5))["error"]
    assert desktop.asked == []
    desktops.release("run-2")
    desktops.claim("run-1")
    assert (await draw(tool, kind="point", x=0.5, y=0.5))["drawn"]
    assert desktops.holder == "run-1"


async def test_bad_drawings_and_desktop_failures_come_back_as_errors_the_agent_can_act_on(monkeypatch: pytest.MonkeyPatch) -> None:
    desktop = Desktop()
    tool, _ = rig(desktop)
    assert (await draw(tool, kind="arrow", to={"x": 1, "y": 1}))["error"].startswith("nothing drawn: arrow.from: Field required")
    sketch = [[{"x": i / 997, "y": j / 991} for i in range(100)] for j in range(24)]
    assert (await draw(tool, kind="sketch", strokes=sketch))["drawn"] == "sketched 24 strokes"
    # Past what the desktop app takes in one drawing (the limits keep every valid one under it; see below).
    monkeypatch.setattr("osmo_server.agent.drawing.ANNOTATION_MAX_BYTES", 10_000)
    assert "too large" in (await draw(tool, kind="sketch", strokes=sketch))["error"]
    assert [asked["action"] for asked in desktop.asked] == ["annotate"]
    old = Desktop(error="Unsupported desktop action")
    tool, _ = rig(old)
    assert "cannot draw on the screen yet" in (await draw(tool, kind="point", x=0.5, y=0.5))["error"]
    tool, _ = rig(Desktop(error="Computer support stopped"))
    assert await draw(tool, kind="point", x=0.5, y=0.5) == {"error": "Computer support stopped"}


async def test_a_drawing_it_cannot_draw_tells_the_agent_what_to_change() -> None:
    desktop = Desktop()
    tool, _ = rig(desktop)
    masked = SUN.replace("</svg>", '<mask id="m"/></svg>')
    error = (await draw(tool, kind="svg", code=masked))["error"]
    assert error.startswith("nothing drawn: svg.code:") and "use <clipPath>" in error
    assert desktop.asked == []


async def test_the_largest_sketch_fits_what_the_desktop_app_takes() -> None:
    strokes = [[{"x": 0.123456789 + i * 1e-6, "y": 0.987654321} for i in range(400)] for _ in range(6)]
    payload = drawn({"kind": "sketch", "strokes": strokes, "label": "x" * 500})
    assert sum(map(len, payload["strokes"])) == 2400
    assert len(json.dumps(payload, separators=(",", ":")).encode()) <= ANNOTATION_MAX_BYTES


def test_the_activity_line_says_what_is_drawn() -> None:
    assert activity_label("screen_draw", {"kind": "point", "label": "Wi-Fi"}) == "Pointing · Wi-Fi"
    assert activity_label("screen_draw", {"kind": "diagram", "title": "How to pay"}) == "Drawing on your screen · How to pay"
    assert activity_label("screen_draw", {"kind": "arrow"}) == "Drawing on your screen"


# ------------------------------------------------------------------ voice to screen


def draw_step(**annotation: Any) -> Step:
    return Step(tool="screen_draw", arguments=json.dumps(annotation))


WIFI = "The menu bar is at the top. The Wi-Fi icon is at (0.62, 0.02); Control Centre is at (0.66, 0.02)."
POINT = {"kind": "point", "x": 0.62, "y": 0.02, "label": "Wi-Fi"}
HIGHLIGHT = {"kind": "highlight", "rect": {"x": 0.58, "y": 0.0, "w": 0.1, "h": 0.04}, "shape": "circle", "label": "your network menus"}
DIAGRAM = {
    "kind": "diagram",
    "title": "Joining a network",
    "nodes": [
        {"id": "click", "label": "Click Wi-Fi", "shape": "pill"},
        {"id": "pick", "label": "Pick a network"},
        {"id": "lock", "label": "Locked?", "shape": "diamond"},
        {"id": "password", "label": "Type the password"},
        {"id": "done", "label": "Connected", "shape": "pill", "accent": "green"},
    ],
    "edges": [
        {"from": "click", "to": "pick"}, {"from": "pick", "to": "lock"},
        {"from": "lock", "to": "password", "label": "yes"}, {"from": "lock", "to": "done", "label": "no"}, {"from": "password", "to": "done"},
    ],
}


def test_the_demo_voice_asks_where_wifi_is_and_the_agent_looks_then_points_and_explains(grok: FakeGrok) -> None:
    """The user asks by voice; the voice model hands it to a computer run, which looks at the screen once, then points
    at Wi-Fi, rings the menus and lays a diagram of the steps over the page. The desktop app gets each drawing in
    order and no look after any of them, and the explanation is spoken back."""
    agent = SeeingAgent([
        Step(tool="computer", arguments=json.dumps({"action": "observe", "question": "Where is the Wi-Fi menu?"})),
        draw_step(**POINT),
        draw_step(**HIGHLIGHT),
        draw_step(**DIAGRAM),
        Step(text="Wi-Fi is the fan icon at the top right of the menu bar: click it, pick your network, and type its password if it has a lock."),
    ], screen=WIFI)
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        update = start(ws, grok)
        # The voice model neither operates nor draws on the screen itself.
        assert not {"computer", "screen_draw"} & {tool["name"] for tool in update["session"]["tools"]}
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Where do I find the Wi-Fi settings? Show me")
        call(grok, "run_agent", {"task": "Show the user where Wi-Fi is on their screen and how to join a network.", "mode": "computer"}, "delegate")
        output = tool_output(grok)
        assert output["status"] == "running"
        run_id = output["run_id"]
        answer(grok, "Let me show you.", "ack")

        asked: list[dict[str, Any]] = []
        phases: list[str | None] = []
        while True:
            event = json.loads(ws.receive_text())
            if event["type"] == "desktop.request":
                asked.append(event["action"])
                if event["action"]["action"] == "screenshot":
                    screenshot(ws, event)
                else:
                    ws.send_json({"type": "desktop.result", "requestId": event["requestId"], "result": {"shown": True}})
            elif event["type"] == "agent.update":
                if event["status"] != "running":
                    break
                phases.append(event.get("phase"))

        assert [action["action"] for action in asked] == ["screenshot", "annotate", "annotate", "annotate"]
        assert [action["annotation"] for action in asked[1:]] == [drawn(POINT), drawn(HIGHLIGHT), drawn(DIAGRAM)]
        assert asked[1]["annotation"] == POINT and asked[3]["annotation"]["nodes"][2] == {"id": "lock", "label": "Locked?", "shape": "diamond"}
        assert agent.looks == ["Where is the Wi-Fi menu?"]
        # The run's model saw each short result, and nothing of the drawings' pixels.
        assert '"drawn": "drew a diagram with 5 nodes and 5 edges"' in agent.seen[-1]
        assert '"drawn": "pointed at Wi-Fi"' in agent.seen[-1] and '"drawn": "circled your network menus"' in agent.seen[-1]
        assert {"Looking at your screen", "Pointing · Wi-Fi", "Drawing on your screen · your network menus", "Drawing on your screen · Joining a network"} <= set(phases)
        assert event["status"] == "completed"
        assert told(grok, f"[agent {run_id}]").startswith(f"[agent {run_id}] done: Wi-Fi is the fan icon")


def test_a_default_run_draws_a_chart_itself_and_points_through_its_computer_subagent(grok: FakeGrok) -> None:
    """A mixed task: the default run lays a chart over the page itself (it needs no look), and hands pointing to its
    computer subagent, which has screen_draw beside the computer tool."""
    chart = {"kind": "chart", "chart": "bar", "title": "Battery by app", "unit": "%", "series": [{"name": "Battery", "points": [{"x": "Safari", "y": 41}, {"x": "Zoom", "y": 27}]}]}
    agent = SeeingAgent([
        draw_step(**chart),
        spawn("Point at the battery icon in the menu bar."),
        Step(tool="computer", arguments=json.dumps({"action": "observe", "question": "Where is the battery icon?"})),
        draw_step(kind="point", x=0.7, y=0.02, label="Battery"),
        Step(text="Pointed at the battery icon."),
        Step(text="Safari used the most battery; the battery icon is at the top right."),
    ], screen="The battery icon is at (0.7, 0.02).")
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "What's using my battery?")
        call(grok, "run_agent", {"task": "Show what used the battery and point at the battery icon."}, "delegate")
        assert tool_output(grok)["status"] == "running"
        asked: list[dict[str, Any]] = []
        while True:
            event = json.loads(ws.receive_text())
            if event["type"] == "desktop.request":
                asked.append(event["action"])
                if event["action"]["action"] == "screenshot":
                    screenshot(ws, event)
                else:
                    ws.send_json({"type": "desktop.result", "requestId": event["requestId"], "result": {"shown": True}})
            elif event["type"] == "agent.update" and event["status"] != "running":
                break
        assert [action["action"] for action in asked] == ["annotate", "screenshot", "annotate"]
        assert asked[0]["annotation"] == drawn(chart) and asked[2]["annotation"]["label"] == "Battery"
        assert event["status"] == "completed"


def test_a_drawing_with_the_overlay_switched_off_is_explained_in_words(grok: FakeGrok) -> None:
    agent = SeeingAgent([draw_step(**POINT), Step(text="Wi-Fi is at the top right of the menu bar.")])
    with desktop_client(agent) as client, client.websocket_connect("/ws") as ws:
        start(ws, grok)
        ws.send_json({"type": "desktop.configure", "enabled": True})
        say(grok, "Where is Wi-Fi?")
        call(grok, "run_agent", {"task": "Point at Wi-Fi", "mode": "computer"}, "delegate")
        assert tool_output(grok)["status"] == "running"
        request = next_event(ws, "desktop.request")
        ws.send_json({"type": "desktop.result", "requestId": request["requestId"], "result": {"shown": False, "reason": "overlay_off"}})
        assert finished(ws)["result"] == "Wi-Fi is at the top right of the menu bar."
        assert "switched off agent drawings" in agent.seen[-1]
