"""The agent's actions drawn on its browser widget: what it clicked, typed into, scrolled, pressed and opened, where
on the page, numbered per browser, and never the user's own input."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from symphony_server.browser.session import page_box, shorten
from symphony_server.browser.sessions import RUN_BROWSER
from symphony_server.protocol import BrowserClick, BrowserKey, BrowserScroll
from symphony_server.widgets import BrowserProps, widget_adapter

from test_browser import PAGE, FakeChrome, Shown, chrome, sessions_for, use

__all__ = ["chrome"]  # the fixture, shared with test_browser

# A viewport that is not the frames' 800 x 600, to tell which one the places were measured against.
LAYOUT = {"cssLayoutViewport": {"pageX": 0, "pageY": 0, "clientWidth": 1000, "clientHeight": 500}}


def actions(shown: Shown) -> list[dict[str, Any]]:
    """The agent actions the widget was sent, in order."""
    return [patch["agent"] for patch in shown.updates() if "agent" in patch]


async def test_each_agent_step_is_drawn_where_it_happened_and_numbered(chrome: FakeChrome) -> None:
    chrome.answers["Page.getLayoutMetrics"] = LAYOUT
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-agent")

    await use(sessions, "browser_open", url=PAGE)
    await use(sessions, "browser_type", ref=2, target="the search box", text="boots", submit=False)
    await use(sessions, "browser_click", ref=3, target="Buy now")
    await use(sessions, "browser_scroll", direction="up")
    await use(sessions, "browser_press", key="Escape", target="close the menu")
    await use(sessions, "browser_read")  # reading draws nothing

    # The element's box is (10, 20) to (110, 60) in a 1000 x 500 viewport; a click lands on its middle.
    assert actions(shown) == [
        {"kind": "open", "seq": 0, "label": "shop.test"},
        {
            "kind": "type",
            "seq": 1,
            "x": pytest.approx(0.06),
            "y": pytest.approx(0.08),
            "box": {"x": 0.01, "y": 0.04, "w": pytest.approx(0.1), "h": pytest.approx(0.08)},
            "label": "the search box",
            "text": "boots",
        },
        {"kind": "click", "seq": 2, "x": 0.06, "y": 0.08, "label": "Buy now"},
        {"kind": "scroll", "seq": 3, "label": "up"},
        {"kind": "key", "seq": 4, "label": "Escape"},
    ]
    # Every one of them is a valid patch of the browser widget.
    for action in actions(shown):
        BrowserProps(status="live", agent=action)
    # The field is drawn before the text goes in, and the click before it is pressed.
    methods = chrome.methods()
    assert methods.index("DOM.focus") < methods.index("Input.insertText")
    await sessions.close_all()


async def test_without_layout_metrics_the_frame_size_places_the_step(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-frame")
    await use(sessions, "browser_open", url=PAGE)
    await use(sessions, "browser_click", ref=3, target="Buy now")
    # The fake answers no layout metrics: the frames' 800 x 600 is the viewport.
    [click] = [action for action in actions(shown) if action["kind"] == "click"]
    assert click == {"kind": "click", "seq": 1, "x": 60 / 800, "y": 40 / 600, "label": "Buy now"}
    await sessions.close_all()


async def test_a_secret_field_is_never_drawn_and_its_text_never_sent(chrome: FakeChrome) -> None:
    chrome.answers["DOM.describeNode"] = {"node": {"nodeName": "INPUT", "attributes": ["type", "password"]}}
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-secret")
    await use(sessions, "browser_open", url=PAGE)
    refused = await use(sessions, "browser_type", ref=2, target="the password", text="hunter2")
    assert "password field" in refused["error"]
    assert [action["kind"] for action in actions(shown)] == ["open"]
    assert "hunter2" not in repr(shown.events)
    await sessions.close_all()


async def test_the_users_own_input_is_never_drawn_as_the_agents(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-user")
    await use(sessions, "browser_open", url=PAGE)
    session = sessions.sessions["thread-user"]
    before = len(actions(shown))
    await sessions.drive("thread-user", BrowserClick(type="browser.click", id=session.widget_id, x=0.5, y=0.5))
    await sessions.drive("thread-user", BrowserScroll(type="browser.scroll", id=session.widget_id, x=0.5, y=0.5, deltaX=0, deltaY=120))
    await sessions.drive("thread-user", BrowserKey(type="browser.key", id=session.widget_id, key="a", code="KeyA", keyCode=65))
    assert chrome.params("Input.dispatchMouseEvent") and chrome.params("Input.dispatchKeyEvent")
    assert len(actions(shown)) == before
    # Nor is the agent's last action part of the widget a client gets back when it connects again.
    await use(sessions, "browser_click", ref=3, target="Buy now")
    assert "agent" not in session.render().widget.props
    await sessions.close_all()


async def test_a_long_label_or_text_is_shortened_and_a_box_cut_to_the_page(chrome: FakeChrome) -> None:
    chrome.answers["Page.getLayoutMetrics"] = LAYOUT
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-long")
    await use(sessions, "browser_open", url=PAGE)
    await use(sessions, "browser_type", ref=2, target="t" * 300, text="x" * 500)
    [typed] = [action for action in actions(shown) if action["kind"] == "type"]
    assert len(typed["label"]) == 120 and typed["label"].endswith("…")
    assert len(typed["text"]) == 200 and typed["text"].endswith("…")
    await sessions.close_all()


def test_page_box_and_shorten() -> None:
    # Half of it hangs off the right edge: only the part on the page is drawn.
    box = page_box((900, 100, 200, 50), 1000, 500)
    assert box is not None and (box.x, box.y, box.w, box.h) == pytest.approx((0.9, 0.2, 0.1, 0.1))
    assert page_box((1200, 100, 200, 50), 1000, 500) is None
    assert page_box((10, -80, 50, 40), 1000, 500) is None
    assert shorten("abc", 3) == "abc" and shorten("abcd", 3) == "ab…"


@pytest.mark.parametrize(
    "agent",
    [
        {"kind": "drag", "seq": 0},
        {"kind": "click", "seq": -1},
        {"kind": "click", "seq": 0, "x": 1.2},
        {"kind": "click", "seq": 0, "y": float("nan")},
        {"kind": "type", "seq": 0, "box": {"x": 0, "y": 0, "w": 2, "h": 0}},
        {"kind": "type", "seq": 0, "box": {"x": 0, "y": 0, "w": 0.1, "h": 0.1, "z": 1}},
        {"kind": "click", "seq": 0, "label": "l" * 121},
        {"kind": "type", "seq": 0, "text": "t" * 201},
        {"kind": "click", "seq": 0, "extra": True},
    ],
)
def test_bad_agent_actions_are_rejected(agent: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        widget_adapter.validate_python({"type": "browser", "props": {"status": "live", "agent": agent}})


def test_a_browser_widget_takes_an_agent_action() -> None:
    agent = {"kind": "type", "seq": 3, "x": 0.5, "y": 0.5, "box": {"x": 0.4, "y": 0.45, "w": 0.2, "h": 0.1}, "label": "Search", "text": "boots"}
    widget = widget_adapter.validate_python({"type": "browser", "props": {"status": "live", "agent": agent}})
    assert widget.props.model_dump(mode="json", exclude_none=True)["agent"] == agent
