"""What the agent browser learned from popular browser agents: compact reads, find, act-then-observe with explicit
failures, tabs, dialogs, marked screenshots, hover, scrolling to text and loop warnings (over the fake CDP endpoint)."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
from core_harness import EventSink

import symphony_server.browser.session as browser_session
from symphony_server.browser.session import ELEMENTS_MAX, TEXT_MAX, tidy_text
from symphony_server.browser.sessions import RUN_BROWSER
from symphony_server.browser.tools import browser_tools
from symphony_server.turn_events import activity_label

from test_browser import PAGE, FakeChrome, chrome, sessions_for, settle, use  # noqa: F401  (chrome is a fixture)


def control(ref: int, role: str, name: str, *props: tuple[str, Any]) -> dict[str, Any]:
    """An accessibility node of a control (focusable unless a property says otherwise)."""
    properties = [{"name": key, "value": {"value": value}} for key, value in props]
    if not any(key == "focusable" for key, _ in props):
        properties.append({"name": "focusable", "value": {"value": True}})
    return {"nodeId": str(ref), "role": {"value": role}, "name": {"value": name}, "backendDOMNodeId": ref, "properties": properties}


def page_text(text: str, url: str = PAGE) -> Any:
    def evaluate(params: dict[str, Any]) -> dict[str, Any]:
        if "location.href" in params["expression"]:
            return {"result": {"value": {"url": url, "title": "Shop", "text": text}}}
        return {"result": {"value": "complete" if params["expression"] == "document.readyState" else True}}

    return evaluate


async def test_a_read_is_compact_paged_and_marks_states_and_what_is_new(chrome: FakeChrome) -> None:
    long_text = "\n\n\n".join(f"Line {n}   " for n in range(3000))
    chrome.answers["Runtime.evaluate"] = page_text(long_text)
    nodes = [control(ref, "link", f"Item {ref}") for ref in range(10, 10 + ELEMENTS_MAX + 5)]
    nodes += [
        control(2, "button", "Pay", ("disabled", True), ("focusable", False)),
        control(3, "checkbox", "Gift wrap", ("checked", "true")),
        control(4, "button", "Menu", ("expanded", False)),
        # A disabled paragraph is not a control: it stays out.
        control(5, "paragraph", "Note", ("disabled", True), ("focusable", False)),
    ]
    chrome.answers["Accessibility.getFullAXTree"] = lambda params: {"nodes": nodes}
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-read")

    page = await use(sessions, "browser_read")
    assert len(page["text"]) == TEXT_MAX and "\n\n\n" not in page["text"] and "   \n" not in page["text"]
    assert f"text_offset={TEXT_MAX}" in page["more_text"]
    assert len(page["elements"]) == ELEMENTS_MAX and "browser_find" in page["more_elements"]
    assert not any(element.get("new") for element in page["elements"])

    rest = await use(sessions, "browser_read", text_offset=TEXT_MAX)
    assert rest["text_offset"] == TEXT_MAX and rest["text"] == tidy_text(long_text)[TEXT_MAX : 2 * TEXT_MAX]

    # A menu opened: the next look marks only what appeared, and states say what a click would change.
    nodes.insert(0, control(999, "menuitem", "Sign out"))
    assert [element for element in (await use(sessions, "browser_read"))["elements"] if element.get("new")] == [
        {"ref": 999, "role": "menuitem", "name": "Sign out", "new": True}
    ]
    found = await use(sessions, "browser_find", query="sign out")
    assert found["elements"] == [{"ref": 999, "role": "menuitem", "name": "Sign out"}] and found["lines"] == []
    states = {}
    for query in ("pay", "gift wrap", "menu button", "note"):
        states.update({element["name"]: element.get("state") for element in (await use(sessions, "browser_find", query=query))["elements"]})
    assert states["Pay"] == ["disabled"] and states["Gift wrap"] == ["checked"] and states["Menu"] == ["collapsed"]
    assert "Note" not in states
    lines = await use(sessions, "browser_find", query="line 2999")
    assert lines["lines"] == ["Line 2999"] and lines["elements"] == []
    assert "nothing on this page" in (await use(sessions, "browser_find", query="zebra"))["found"]
    await sessions.close_all()


async def test_an_action_reports_what_it_did_and_fails_with_the_reason(chrome: FakeChrome) -> None:
    urls = [PAGE]
    # Where the next click leads (Chrome navigates once the button is released).
    leads: list[str] = []
    nodes = [control(2, "button", "Open menu")]

    def mouse(params: dict[str, Any]) -> dict[str, Any]:
        if params["type"] == "mouseReleased" and leads:
            urls.append(leads.pop())
        return {}

    def evaluate(params: dict[str, Any]) -> dict[str, Any]:
        return page_text("Shop", urls[-1])(params)

    verdicts: dict[int, dict[str, Any]] = {}
    chrome.answers.update(
        {
            "Runtime.evaluate": evaluate,
            "Accessibility.getFullAXTree": lambda params: {"nodes": nodes},
            "DOM.resolveNode": lambda params: {"object": {"objectId": f"obj-{params['backendNodeId']}"}},
            "Runtime.callFunctionOn": lambda params: {"result": {"value": verdicts.get(int(params["objectId"].split("-")[1]), {})}},
            "Input.dispatchMouseEvent": mouse,
        }
    )
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-act")
    await use(sessions, "browser_read")

    # The click opened a menu: its items come back with the result, marked new.
    nodes.append(control(7, "menuitem", "Settings"))
    clicked = await use(sessions, "browser_click", ref=2, target="the menu")
    assert clicked["new_elements"] == [{"ref": 7, "role": "menuitem", "name": "Settings", "new": True}] and "navigated" not in clicked

    # A click that leads elsewhere says so (read the new page).
    leads.append("http://shop.test/settings")
    assert (await use(sessions, "browser_click", ref=7, target="Settings"))["navigated"] is True

    # Disabled, covered or gone: the agent hears why, and nothing is clicked.
    clicks = len(chrome.params("Input.dispatchMouseEvent"))
    verdicts[7] = {"problem": "that element is covered by another one (\"Accept cookies\")"}
    assert "covered" in (await use(sessions, "browser_click", ref=7, target="Settings"))["error"]
    assert len(chrome.params("Input.dispatchMouseEvent")) == clicks
    assert chrome.params("Runtime.callFunctionOn")[-1]["arguments"] == [{"value": False}]
    await use(sessions, "browser_click", ref=7, target="Settings", force=True)
    assert chrome.params("Runtime.callFunctionOn")[-1]["arguments"] == [{"value": True}]

    await sessions.close_all()


async def test_a_stale_ref_is_explained(chrome: FakeChrome, monkeypatch: pytest.MonkeyPatch) -> None:
    from symphony_server.browser.cdp import CdpError
    from symphony_server.browser.session import BrowserSession

    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-stale")
    await use(sessions, "browser_open", url=PAGE)
    session = sessions.sessions["thread-stale"]
    real = BrowserSession.page

    async def page(self: BrowserSession, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        if method == "DOM.scrollIntoViewIfNeeded":
            raise CdpError("No node with given id found")
        return await real(self, method, params)

    monkeypatch.setattr(BrowserSession, "page", page)
    refused = await use(sessions, "browser_click", ref=42, target="old button")
    assert refused == {"error": "element 42 is no longer on the page (it changed): browser_read again for fresh refs"}
    assert session.usable
    await sessions.close_all()


async def test_tabs_follow_popups_and_the_agent_can_open_switch_and_close_them(chrome: FakeChrome) -> None:
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-tabs")
    await use(sessions, "browser_open", url=PAGE)
    targets = iter(["T2", "T3"])
    chrome.answers.update(
        {
            "Target.createTarget": lambda params: {"targetId": next(targets)},
            "Target.attachToTarget": lambda params: {"sessionId": params["targetId"].replace("T", "S")},
        }
    )
    assert chrome.params("Target.setDiscoverTargets") == [{"discover": True}]

    # A link with target=_blank opened a page: the agent is moved to it and told with its next result.
    chrome.push("Target.targetCreated", {"targetInfo": {"targetId": "T9", "type": "page", "url": "http://shop.test/help", "openerId": "T1"}}, None)
    # Chrome's own tabs (no opener among ours) and other kinds of target are left alone.
    chrome.push("Target.targetCreated", {"targetInfo": {"targetId": "W1", "type": "service_worker", "url": "", "openerId": "T1"}}, None)
    await settle(shown, "tabs", 1)
    session = sessions.sessions["thread-tabs"]
    assert session.target == "S9" and [tab.number for tab in session.tabs] == [1, 2]
    assert chrome.params("Target.activateTarget") == [{"targetId": "T9"}]
    read = await use(sessions, "browser_scroll", direction="down")
    assert read["notices"] == ["the page opened a new tab (tab 2, http://shop.test/help): you are on it now"]

    listed = await use(sessions, "browser_tabs", action="list")
    assert listed["tabs"] == [{"tab": 1, "url": PAGE, "title": ""}, {"tab": 2, "url": "http://shop.test/help", "title": "", "current": True}]

    opened = await use(sessions, "browser_tabs", action="open", url="http://shop.test/compare")
    assert opened["opened"] == PAGE and [tab["tab"] for tab in opened["tabs"]] == [1, 2, 3]
    assert session.target == "S2" and chrome.params("Page.navigate")[-1] == {"url": "http://shop.test/compare"}
    assert "only http" in (await use(sessions, "browser_tabs", action="open", url="file:///etc/passwd"))["error"]

    switched = await use(sessions, "browser_tabs", action="switch", tab=1)
    assert switched["url"] == PAGE and session.target == "S1"
    # Frames of the tab left behind are no longer shown; the shown tab's are acked on its own session.
    strip = [patch["tabs"] for patch in shown.updates() if patch.get("tabs")][-1]
    assert [(tab["id"], tab["active"]) for tab in strip] == [(1, True), (2, False), (3, False)]

    closed = await use(sessions, "browser_tabs", action="close", tab=3)
    assert [tab["tab"] for tab in closed["tabs"]] == [1, 2] and chrome.params("Target.closeTarget") == [{"targetId": "T2"}]
    assert "no tab 7" in (await use(sessions, "browser_tabs", action="switch", tab=7))["error"]
    await use(sessions, "browser_tabs", action="close", tab=2)
    assert "only tab" in (await use(sessions, "browser_tabs", action="close", tab=1))["error"]
    # Back to one tab: the strip goes away.
    assert shown.updates()[-1]["tabs"] is None
    await sessions.close_all()


async def test_alerts_are_closed_and_a_confirm_waits_for_browser_dialog(chrome: FakeChrome, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(browser_session, "DIALOG_SETTLE_SECONDS", 0.1)
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-dialog")
    await use(sessions, "browser_open", url=PAGE)

    chrome.push("Page.javascriptDialogOpening", {"type": "alert", "message": "Saved!", "url": PAGE})
    for _ in range(100):
        if chrome.params("Page.handleJavaScriptDialog"):
            break
        await asyncio.sleep(0.01)
    assert chrome.params("Page.handleJavaScriptDialog") == [{"accept": True}]
    assert (await use(sessions, "browser_scroll"))["notices"] == ["the page showed an alert (Saved!); Osmo closed it"]

    # The click opens a confirm: Chrome does not finish the click until it is answered.
    chrome.stall.add("Input.dispatchMouseEvent")
    click = asyncio.create_task(use(sessions, "browser_click", ref=3, target="Remove item"))
    for _ in range(100):
        if chrome.params("Input.dispatchMouseEvent"):
            break
        await asyncio.sleep(0.01)
    chrome.push("Page.javascriptDialogOpening", {"type": "confirm", "message": "Remove this item?", "url": PAGE})
    clicked = await asyncio.wait_for(click, 5)
    assert clicked["dialog"] == {"kind": "confirm", "message": "Remove this item?"} and "browser_dialog" in clicked["next"]
    await settle(shown, "dialog", 1)
    assert {"dialog": {"kind": "confirm", "message": "Remove this item?"}} in shown.updates()

    # Nothing else can run on a page stuck on a dialog.
    refused = await use(sessions, "browser_read")
    assert refused["error"] == "a dialog is open on the page" and refused["dialog"]["kind"] == "confirm"

    answered = await use(sessions, "browser_dialog", accept=False, target="keep the item")
    assert answered["answered"] == "dismissed" and answered["url"] == PAGE
    assert chrome.params("Page.handleJavaScriptDialog")[-1] == {"accept": False}
    assert {"dialog": None} in shown.updates()
    assert "no dialog is open" in (await use(sessions, "browser_dialog", accept=True, target="again"))["error"]
    await sessions.close_all()


async def test_a_marked_screenshot_is_an_image_with_its_controls_labelled(chrome: FakeChrome) -> None:
    chrome.answers.update(
        {
            "Page.captureScreenshot": {"data": "/9j/SHOT"},
            "Page.getLayoutMetrics": {"cssLayoutViewport": {"clientWidth": 800, "clientHeight": 600}},
        }
    )
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-shot")
    await use(sessions, "browser_open", url=PAGE)
    tool = next(tool for tool in browser_tools(sessions) if tool.name == "browser_screenshot")
    text, image = await tool.execute(sink=EventSink(), args={})
    assert image == {"type": "image", "media_type": "image/jpeg", "data": "/9j/SHOT"}
    about = json.loads(text["text"])
    assert about["url"] == PAGE and [element["ref"] for element in about["marked"]] == [2, 3]
    marks, unmark = [params["expression"] for params in chrome.params("Runtime.evaluate") if "__osmo_marks" in params["expression"]]
    assert '"ref": 2' in marks and '"x": 10' in marks and ".remove()" in unmark
    assert chrome.params("Page.captureScreenshot") == [{"format": "jpeg", "quality": 70}]

    plain_text, _ = await tool.execute(sink=EventSink(), args={"marks": False})
    assert "marked" not in json.loads(plain_text["text"])
    await sessions.close_all()


async def test_hover_scroll_to_text_and_the_loop_warning(chrome: FakeChrome) -> None:
    chrome.answers["Runtime.evaluate"] = page_text("Shop\nReturns policy")
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-misc")
    await use(sessions, "browser_open", url=PAGE)

    hovered = await use(sessions, "browser_hover", ref=3, target="the account menu")
    assert hovered["hovered"] == "the account menu"
    assert chrome.params("Input.dispatchMouseEvent")[-1] == {"type": "mouseMoved", "x": 60, "y": 40}
    await settle(shown, "agent", 2)
    assert [patch["agent"]["kind"] for patch in shown.updates() if "agent" in patch][-1] == "hover"

    assert await use(sessions, "browser_scroll", to_text="Returns") == {"scrolled_to": "Returns", "found": True}
    assert any('"Returns"' in call["expression"] for call in chrome.params("Runtime.evaluate"))

    # The same click on a page that does not change, three times: the agent is told it is going round in circles.
    results = [await use(sessions, "browser_click", ref=3, target="Buy now") for _ in range(3)]
    assert "warning" not in results[0] and "warning" not in results[1] and "same step 3 times" in results[2]["warning"]
    assert "warning" not in await use(sessions, "browser_click", ref=2, target="Search")
    await sessions.close_all()


def test_the_new_tools_say_what_they_do() -> None:
    assert activity_label("browser_find", {"query": "checkout"}) == "Looking for “checkout”"
    assert activity_label("browser_tabs", {"action": "open", "url": "https://a.test"}) == "Opening https://a.test in a new tab"
    assert activity_label("browser_tabs", {"action": "switch", "tab": 2}) == "Switching to tab 2"
    assert activity_label("browser_dialog", {"accept": True, "target": "confirm"}) == "Accepting the page's dialog · confirm"
    assert activity_label("browser_scroll", {"to_text": "FAQ"}) == "Scrolling to “FAQ”"
    assert activity_label("browser_screenshot", {}) == "Looking at the page"
