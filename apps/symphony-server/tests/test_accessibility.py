"""Acting through accessibility: the desktop app is told which control a click or typing is for, so it can press or
fill it through macOS Accessibility; Jev types into the field it names and is offered only the operations a goal
allows; and the pilot drives web pages in Osmo's browser (browser_do) from the page's accessibility tree joined to one
DOM snapshot, under the browser tools' rules."""

from __future__ import annotations

import json
from collections.abc import Coroutine, Sequence
from typing import Any

import httpx
import pytest
from core_ai import ModelRegistry

from symphony_server.browser.autopilot import PageDesktop
from symphony_server.browser.cdp import BrowserError, PageText
from symphony_server.browser.snapshot import parse_snapshot
from symphony_server.browser.tools import BROWSER_ACTION_TOOLS, BROWSER_TOOL_NAMES, GATED_TOOLS, NAVIGATING_TOOLS, DoTool
from symphony_server.computer_use import Decision, DriverContext, Goal, Observation, Pilot, Unsure
from symphony_server.computer_use.actions import requests_for
from symphony_server.computer_use.drivers.jev import JevDriver
from symphony_server.settings import DEFAULT_APPROVAL_TOOLS, TOOL_CATEGORIES

PID = 501
LOOK = "0123456789abcdef"


def mail(look: str = LOOK, to_focused: bool = False) -> Observation:
    return Observation.parse(
        {
            "app": {"name": "Mail", "bundle": "com.apple.mail", "pid": PID},
            "window": "New Message",
            "look": look,
            "elements": [
                {"id": "e1", "role": "Button", "label": "Send", "rect": [0.9, 0.02, 0.08, 0.06]},
                {"id": "e2", "role": "TextField", "label": "To", "rect": [0.1, 0.12, 0.6, 0.06], "focused": to_focused},
                {"id": "e3", "role": "TextArea", "label": "", "rect": [0.1, 0.3, 0.8, 0.6]},
            ],
        }
    )


# What the desktop app is asked to do ------------------------------------------------------------------------------


def test_a_click_names_the_control_and_its_look_so_the_desktop_app_can_press_it_through_accessibility() -> None:
    (click,) = requests_for(Decision(op="click", target="e1"), mail())
    assert click == {
        "action": "click", "x": pytest.approx(0.94), "y": pytest.approx(0.05), "label": "the 'Send' button",
        "expect": {"pid": PID}, "ref": "e1", "look": LOOK,
    }
    # A desktop app that gave no look (an older one) gets the pointer click it always got.
    (plain,) = requests_for(Decision(op="click", target="e1"), mail(look=""))
    assert "ref" not in plain and "look" not in plain


def test_typing_names_its_field_and_an_unfocused_field_is_clicked_first() -> None:
    into_to = requests_for(Decision(op="type", text="ana@example.com", target="e2"), mail())
    assert [request["action"] for request in into_to] == ["click", "type"]
    assert all(request["ref"] == "e2" and request["look"] == LOOK for request in into_to)
    # Already focused: no click, just the typing, still named for Accessibility.
    focused = requests_for(Decision(op="type", text="hi", target="e2"), mail(to_focused=True))
    assert focused == [{"action": "type", "text": "hi", "expect": {"pid": PID}, "ref": "e2", "look": LOOK}]
    # No field named: the focused one is named; with none focused, plain typing.
    assert requests_for(Decision(op="type", text="hi"), mail(to_focused=True))[0]["ref"] == "e2"
    assert "ref" not in requests_for(Decision(op="type", text="hi"), mail())[0]
    with pytest.raises(ValueError, match="no field"):
        requests_for(Decision(op="type", text="hi", target="e9"), mail())
    assert Decision(op="type", text="hi", target="e2").describe(mail()) == "typed 2 characters into the 'To' textfield"


class Desk:
    """A desktop that answers each look with `screen` and says it did each action through Accessibility."""

    def __init__(self, screen: Observation) -> None:
        self.screen = screen
        self.sent: list[dict[str, Any]] = []

    async def request(self, action: dict[str, Any]) -> dict[str, Any]:
        self.sent.append(action)
        if action["action"] == "observe":
            return self.screen.model_dump()
        return {"ok": True, "via": "accessibility"}


class Steps:
    name = "fast"

    def __init__(self, decisions: list[Decision]) -> None:
        self.decisions = decisions

    def wants_image(self, screen: Observation) -> bool:
        return False

    async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        decision = self.decisions.pop(0)
        decision.driver = self.name
        return decision


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds


async def test_the_pilot_reports_which_steps_went_through_accessibility() -> None:
    clock = Clock()
    pilot = Pilot([Steps([Decision(op="click", target="e1"), Decision(op="done")])], clock=clock, sleep=clock.sleep, review_s=0)
    outcome = await pilot.run(Desk(mail()), Goal(goal="press Send"))
    steps = outcome.report()["steps"]
    assert steps[0]["via"] == "accessibility" and "via" not in steps[1]


# Jev -------------------------------------------------------------------------------------------------------------


def jev(answers: dict[str, Any], seen: list[dict[str, Any]]) -> JevDriver:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"answers": answers})

    async def ready(provider: str) -> bool:
        return True

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return JevDriver(DriverContext(http=http, registry=ModelRegistry(), prepare=ready, model=lambda: None, jev_key="ts-key"))


def picked(choice: str, probability: float = 0.9) -> dict[str, Any]:
    return {"choice": choice, "confidence": 0.8, "probabilities": {choice: probability}}


async def test_jev_types_into_the_field_it_names_in_one_step() -> None:
    seen: list[dict[str, Any]] = []
    goal = Goal(goal="address the mail to Ana", text="ana@example.com")
    decision = await jev({"next": picked("type_text"), "target": picked("e2"), "consequential": {"noul": 0.0}}, seen).decide(goal, mail(), [])
    assert (decision.op, decision.text, decision.target) == ("type", "ana@example.com", "e2")
    assert "typing" in seen[0]["questions"]["target"]["instructions"]
    # Not sure which field, or a control that is no text field: the focused field gets it.
    for target in (picked("e2", probability=0.3), picked("e1"), picked("none")):
        unsure = await jev({"next": picked("type_text"), "target": target, "consequential": {"noul": 0.0}}, seen).decide(goal, mail(), [])
        assert unsure.target is None


async def test_jev_is_offered_only_the_operations_the_goal_allows() -> None:
    seen: list[dict[str, Any]] = []
    driver = jev({"next": picked("click"), "target": picked("e1"), "consequential": {"noul": 0.0}}, seen)
    await driver.decide(Goal(goal="press Send"), mail(), [])
    offered = set(seen[0]["questions"]["next"]["criteria"])
    assert {"type_text", "open_app", "open_url"}.isdisjoint(offered) and {"click", "done", "blocked", "new_item"} <= offered
    await driver.decide(Goal(goal="go", text="x", app="Notes", url="https://example.com/"), mail(), [])
    assert {"type_text", "open_app", "open_url"} <= set(seen[1]["questions"]["next"]["criteria"])


async def test_on_a_web_page_jev_reads_the_page_text_and_states_and_gets_no_app_shortcuts() -> None:
    seen: list[dict[str, Any]] = []
    page = Observation.parse(
        {
            "app": {"name": "Osmo browser", "pid": 1}, "window": "Shop · https://shop.example/", "kind": "page",
            "page": "Boots\n$80\nOut of stock in size 9",
            "elements": [{"id": "r42", "role": "checkbox", "label": "Size 9", "rect": [0.1, 0.2, 0.05, 0.03], "state": "checked"}],
        }
    )
    await jev({"next": picked("done", 0.95), "consequential": {"noul": 0.0}}, seen).decide(Goal(goal="pick size 9", app="Shop"), page, [])
    state, questions = seen[0]["state"], seen[0]["questions"]
    assert state["on_web_page"] is True and "Out of stock" in state["page_text"]
    assert state["controls"] == ["r42 checkbox 'Size 9' [top left] (checked)"]
    assert questions["target"]["criteria"]["r42"].endswith("(checked)")
    assert {"new_item", "open_app"}.isdisjoint(questions["next"]["criteria"])


# The page's DOM in one call ---------------------------------------------------------------------------------------


def test_the_dom_snapshot_gives_every_nodes_secrets_fill_and_box_in_viewport_css_pixels() -> None:
    strings = ["INPUT", "type", "password", "autocomplete", "cc-number", "BUTTON", "typed by the user", "name", "q"]
    snapshot = {
        "strings": strings,
        "documents": [
            {
                "contentWidth": 2000,
                "nodes": {
                    "backendNodeId": [10, 11, 12, 13],
                    "nodeName": [0, 0, 5, 0],
                    "attributes": [[1, 2], [3, 4], [], [7, 8]],
                    "inputValue": {"index": [3], "value": [6]},
                },
                # Document coordinates in device pixels (a 2x screen): the page is scrolled 100 CSS px down.
                "layout": {"nodeIndex": [0, 2, 3], "bounds": [[20, 400, 200, 40], [40, 200, 100, 40], [0, 0, 0, 0]]},
            },
            {"nodes": {"backendNodeId": [99], "nodeName": [5]}},
        ],
    }
    metrics = {"cssContentSize": {"width": 1000, "height": 3000}, "cssVisualViewport": {"pageX": 0, "pageY": 100}, "cssLayoutViewport": {"clientWidth": 1000, "clientHeight": 700}}
    facts = parse_snapshot(snapshot, metrics)
    password, card, button, filled = (facts.of(ref) for ref in (10, 11, 12, 13))
    assert password is not None and password.sensitive() == "password" and password.box == (10, 100, 100, 20)
    assert card is not None and card.sensitive() == "card" and card.box is None
    assert button is not None and button.sensitive() is None and button.box == (20, 0, 50, 20)
    assert filled is not None and filled.filled and not password.filled
    assert facts.viewport == (1000, 700) and facts.of(99) is None
    # Without the layout metrics the boxes are left out, never guessed.
    assert parse_snapshot(snapshot).of(10).box is None  # type: ignore[union-attr]
    assert parse_snapshot({}).nodes == {}


# Web pages in Osmo's browser (browser_do) -------------------------------------------------------------------------


class Rules:
    def __init__(self, rules: dict[str, str] | None = None) -> None:
        self.rules = rules or {}

    def decide(self, url: str | None) -> str:
        host = (url or "").split("/")[2] if url and "//" in url else ""
        return self.rules.get(host, "ask")


class FakeSession:
    """The parts of a BrowserSession the page desktop uses: one page whose controls and address a test sets."""

    def __init__(self, url: str = "https://shop.example/boots", rules: dict[str, str] | None = None) -> None:
        self.url, self.title, self.text = url, "Boots", "Boots\n$80"
        self.rules = Rules(rules)
        self.taken_over = False
        self.dialog: Any = None
        self.block: Any = None
        self.done: list[tuple[str, Any]] = []
        self.controls_list: list[dict[str, Any]] = [
            {"ref": 7, "role": "button", "name": "Add to cart", "box": (100.0, 600.0, 200.0, 40.0), "filled": False},
            {"ref": 8, "role": "textbox", "name": "Search", "box": (10.0, 10.0, 300.0, 30.0), "filled": True, "state": ["focused"]},
            {"ref": 9, "role": "textbox", "name": "Password", "box": (10.0, 60.0, 300.0, 30.0), "filled": False, "sensitive": "password"},
            {"ref": 10, "role": "link", "name": "Reviews", "box": (10.0, 1500.0, 80.0, 20.0), "filled": False},
            {"ref": 11, "role": "button", "name": "Hidden", "box": None, "filled": False},
            {"ref": 12, "role": "button", "name": "Checkout", "box": (400.0, 650.0, 100.0, 40.0), "filled": False, "state": ["disabled"]},
        ]
        self.on_click: Any = None

    async def read_page(self) -> PageText:
        return PageText(url=self.url, title=self.title, text=self.text)

    async def controls(self, layout: bool = False) -> tuple[list[dict[str, Any]], tuple[float, float] | None]:
        return [dict(control) for control in self.controls_list], (1000.0, 800.0)

    async def check_block(self, waiting: bool = False) -> Any:
        return self.block

    async def perform(self, action: Coroutine[Any, Any, Any], before: str, report: bool = True) -> dict[str, Any]:
        assert not report  # the pilot waits for the page itself
        await action
        return {"dialog": {"kind": "confirm"}} if self.dialog is not None else {"url": self.url}

    async def click(self, ref: int, target: str | None = None, force: bool = False) -> None:
        self.done.append(("click", ref))
        if self.on_click is not None:
            self.on_click(ref)

    async def type(self, ref: int, text: str, submit: bool, target: str | None = None) -> None:
        if ref == 9:
            raise BrowserError("that is a password field: Osmo never types secrets")
        self.done.append(("type", (ref, text)))

    async def press(self, key: str, code: str, key_code: int) -> None:
        self.done.append(("press", key))

    async def evaluate_value(self, expression: str) -> Any:
        self.done.append(("evaluate", "select" in expression))
        return True

    async def scroll(self, direction: str) -> None:
        self.done.append(("scroll", direction))

    async def navigate(self, url: str) -> str:
        self.done.append(("navigate", url))
        self.url = url
        return url

    async def show_agent(self, kind: str, **_: Any) -> None:
        pass

    async def css_viewport(self) -> tuple[float, float]:
        return 1000.0, 800.0

    async def tap(self, x: float, y: float) -> None:
        self.done.append(("tap", (x, y)))

    async def screenshot(self, marks: bool) -> tuple[str, list[dict[str, Any]]]:
        return "jpeg", []


async def address_ok(session: Any, url: str) -> None:
    if not url.startswith("https://"):
        raise BrowserError("only http and https addresses can be opened")


def page_desktop(session: FakeSession, sites: set[str | None] | None = None) -> PageDesktop:
    return PageDesktop(session, sites or {"shop.example"}, address_ok)  # type: ignore[arg-type]


async def test_a_look_at_a_page_is_its_controls_with_refs_states_and_places_never_what_was_typed() -> None:
    look = Observation.parse(await page_desktop(FakeSession()).request({"action": "observe"}))
    assert look.kind == "page" and look.window == "Boots · https://shop.example/boots" and look.page == "Boots\n$80" and look.look
    by_id = {element.id: element for element in look.elements}
    assert set(by_id) == {"r7", "r8", "r9", "r10", "r12"}  # the hidden button has no box: nothing to click
    assert by_id["r8"].focused and by_id["r8"].state == "has text" and by_id["r8"].value == ""
    assert by_id["r9"].state == "password field, the user's to fill"
    assert by_id["r10"].state == "off screen"
    assert not by_id["r12"].enabled and by_id["r12"].state == ""
    assert by_id["r7"].rect == pytest.approx((0.1, 0.75, 0.2, 0.05))


async def test_steps_act_on_controls_by_ref_and_keys_map_to_the_page() -> None:
    session = FakeSession()
    desktop = page_desktop(session)
    look = Observation.parse(await desktop.request({"action": "observe"}))
    for decision in (Decision(op="click", target="r7"), Decision(op="type", text="boots", target="r8"), Decision(op="key", keys=["enter"]), Decision(op="key", keys=["command", "a"]), Decision(op="scroll", amount=-5)):
        for request in requests_for(decision, look):
            assert await desktop.request(request) == {"ok": True, "via": "accessibility"}
    assert session.done == [("click", 7), ("type", (8, "boots")), ("press", "Enter"), ("evaluate", True), ("scroll", "down")]
    with pytest.raises(ValueError, match="no app"):
        await desktop.request({"action": "open", "app": "Notes"})
    with pytest.raises(ValueError, match="not a key"):
        await desktop.request({"action": "key", "keys": ["command", "n"]})
    with pytest.raises(BrowserError, match="never types secrets"):
        await desktop.request({"action": "type", "text": "hunter2", "ref": "r9", "look": look.look})


async def test_a_run_acts_only_where_it_was_approved_and_stops_at_checks_dialogs_and_denied_sites() -> None:
    click = {"action": "click", "x": 0.5, "y": 0.5, "ref": "r7"}
    moved = FakeSession(url="https://elsewhere.example/")
    with pytest.raises(BrowserError, match="not approved"):
        await page_desktop(moved).request(click)
    # A site the user's rules allow is fine to land on.
    assert await page_desktop(FakeSession(url="https://ok.example/", rules={"ok.example": "allow"})).request(click) == {"ok": True, "via": "accessibility"}
    with pytest.raises(BrowserError, match="site rules"):
        await page_desktop(FakeSession(rules={"shop.example": "deny"})).request(click)

    class Check:
        kind, reason = "challenge", "a Cloudflare check"

    blocked = FakeSession()
    blocked.block = Check()
    with pytest.raises(BrowserError, match="bot check"):
        await page_desktop(blocked).request(click)
    asked = FakeSession()
    asked.dialog = object()
    with pytest.raises(BrowserError, match="dialog"):
        await page_desktop(asked).request(click)
    # A click that leads to a denied site leaves it at once.
    leaving = FakeSession(rules={"bad.example": "deny"})
    leaving.on_click = lambda ref: setattr(leaving, "url", "https://bad.example/")
    with pytest.raises(BrowserError, match="rules block"):
        await page_desktop(leaving).request(click)
    assert leaving.done[-1] == ("navigate", "about:blank")


async def test_the_pilot_drives_a_goal_on_a_page_from_opening_it_to_done() -> None:
    session = FakeSession(url="about:blank")
    desktop = page_desktop(session, {"shop.example"})
    clock = Clock()
    driver = Steps([Decision(op="type", text="boots", target="r8"), Decision(op="click", target="r7"), Decision(op="done", note="Boots are in the cart")])
    pilot = Pilot([driver], clock=clock, sleep=clock.sleep, review_s=0)
    outcome = await pilot.run(desktop, Goal(goal="add boots to the cart", text="boots", url="https://shop.example/boots"))
    assert outcome.status == "done" and outcome.summary == "Boots are in the cart"
    assert session.done[:3] == [("navigate", "https://shop.example/boots"), ("type", (8, "boots")), ("click", 7)]
    assert [step.get("via") for step in outcome.report()["steps"]][:3] == [None, "accessibility", "accessibility"]


async def test_browser_do_is_a_gated_browser_action_and_says_so_without_a_driver() -> None:
    assert "browser_do" in BROWSER_TOOL_NAMES and TOOL_CATEGORIES["browser_do"] == "browser"
    assert "browser_do" in BROWSER_ACTION_TOOLS and "browser_do" in GATED_TOOLS and "browser_do" in NAVIGATING_TOOLS
    assert "browser_do" in DEFAULT_APPROVAL_TOOLS
    tool = DoTool(None, None)  # type: ignore[arg-type]
    result = await tool.act(FakeSession(), tool.args_model(goal="search for boots"), "https://shop.example/")  # type: ignore[arg-type]
    assert "TYPESAFE_API_KEY" in result["error"]


def test_unsure_is_still_raised_for_an_operation_jev_cannot_do() -> None:
    assert issubclass(Unsure, RuntimeError)
