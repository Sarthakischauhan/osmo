"""Computer use (the computer_use package): the pilot drives the screen from the front app's controls, acts only on
the app it saw in front, waits for the screen to settle instead of a fixed pause, stops before consequential steps,
and asks each driver in turn; Jev and the model driver turn their answers into steps."""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator, Callable, Sequence
from typing import Any

import httpx
import pytest
from core_ai import ModelRegistry
from core_ai.types import Message, StreamEvent

from symphony_server.agent.computer import ComputerTool, Desktops, DesktopSession, computer_pilot
from symphony_server.agent.link import RUN_MODEL, RUN_THREAD
from symphony_server.computer_use import (
    Decision,
    DriverContext,
    Goal,
    Limits,
    Observation,
    Pilot,
    Unsure,
    build_drivers,
    register,
)
from symphony_server.computer_use.actions import ascii_text, requests_for
from symphony_server.computer_use.drivers import FACTORIES
from symphony_server.computer_use.drivers.jev import JevDriver
from symphony_server.computer_use.drivers.model import ModelDriver, parse
from symphony_server.settings import Settings

NOTES_PID = 501
SAFARI_PID = 777


def screen(app: str = "Notes", pid: int = NOTES_PID, elements: Sequence[dict[str, Any]] = (), window: str = "") -> dict[str, Any]:
    return {"app": {"name": app, "bundle": f"com.apple.{app}", "pid": pid}, "window": window, "elements": list(elements), "truncated": False, "ms": 40}


def element(id: str, role: str, label: str = "", rect: Sequence[float] = (0.1, 0.1, 0.1, 0.05), **extra: Any) -> dict[str, Any]:
    return {"id": id, "role": role, "label": label, "rect": list(rect), **extra}


NOTES = screen(elements=[element("e1", "Button", "New Note"), element("e2", "TextArea", "", (0.3, 0.2, 0.6, 0.7)), element("e3", "StaticText", "All iCloud")])


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds


class FakeDesktop:
    """The desktop app: answers observe with the current screen; actions are recorded and may change the screen."""

    def __init__(self, current: dict[str, Any], react: Callable[[dict[str, Any], FakeDesktop], None] | None = None) -> None:
        self.current = current
        self.react = react
        self.sent: list[dict[str, Any]] = []

    async def request(self, action: dict[str, Any]) -> dict[str, Any]:
        if action["action"] == "observe":
            self.sent.append(action)
            return self.current
        if action["action"] == "screenshot":
            self.sent.append(action)
            return {"image": "jpeg", "width": 1440, "height": 900}
        expect = action.get("expect")
        if expect is not None and expect["pid"] != self.current["app"]["pid"]:
            raise RuntimeError(f"The screen changed: {self.current['app']['name']} is in front now. Look again before acting.")
        # Only input that was carried out is recorded.
        self.sent.append(action)
        if self.react:
            self.react(action, self)
        return {"ok": True}

    def acts(self) -> list[dict[str, Any]]:
        return [action for action in self.sent if action["action"] not in ("observe", "screenshot", "annotate")]


class Scripted:
    """A driver that returns its decisions in order (a decision may be an Unsure to raise)."""

    def __init__(self, name: str, decisions: list[Decision | Unsure], image: bool = False) -> None:
        self.name, self.decisions, self.image = name, decisions, image
        self.seen: list[tuple[Observation, list[str]]] = []
        # Whether a screenshot was attached when each decision was asked for.
        self.images: list[bool] = []

    def wants_image(self, screen: Observation) -> bool:
        return self.image

    async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        self.seen.append((screen, list(history)))
        self.images.append(screen.image is not None)
        decision = self.decisions.pop(0)
        if isinstance(decision, Unsure):
            raise decision
        decision.driver = self.name
        return decision


def pilot(*drivers: Any, limits: Limits | None = None) -> tuple[Pilot, Clock]:
    clock = Clock()
    return Pilot(list(drivers), limits, clock=clock, sleep=clock.sleep), clock


GOAL = Goal(goal="Make a new note with this text", text="Buy milk", app="Notes")


async def test_a_goal_is_driven_from_the_controls_and_every_input_names_the_app_it_was_aimed_at() -> None:
    def react(action: dict[str, Any], desktop: FakeDesktop) -> None:
        if action["action"] == "click":
            desktop.current = screen(elements=[*NOTES["elements"][:1], element("e2", "TextArea", "", (0.3, 0.2, 0.6, 0.7), focused=True)])

    desktop = FakeDesktop(NOTES, react)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="type", text="Buy milk"), Decision(op="done", note="The note says Buy milk")])
    run, _ = pilot(driver)
    outcome = await run.run(desktop, GOAL)
    assert outcome.status == "done" and outcome.summary == "The note says Buy milk"
    assert desktop.acts() == [
        {"action": "click", "x": pytest.approx(0.15), "y": pytest.approx(0.125), "label": "the 'New Note' button", "expect": {"pid": NOTES_PID}},
        {"action": "type", "text": "Buy milk", "expect": {"pid": NOTES_PID}},
    ]
    # Never a screenshot: the controls were enough.
    assert not any(action["action"] == "screenshot" for action in desktop.sent)
    # Each decision saw the screen as it was after the last step, and what was done so far.
    assert driver.seen[1][0].focused() is not None and driver.seen[1][1] == ["clicked the 'New Note' button"]
    report = outcome.report()
    assert report["app_in_front"] == "Notes" and [step["did"] for step in report["steps"]] == ["clicked the 'New Note' button", "typed 8 characters", "checked the goal is done"]


async def test_when_the_user_switches_apps_nothing_lands_on_the_new_one_and_the_pilot_looks_again() -> None:
    desktop = FakeDesktop(NOTES)
    seen: list[str] = []

    class Switching(Scripted):
        async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
            seen.append(screen.app.name)
            if len(seen) == 1:
                desktop.current = screen_safari  # the user brings Safari forward while the step is decided
                return Decision(op="click", target="e1", driver=self.name)
            return Decision(op="blocked", note="Safari is in front", driver=self.name)

    screen_safari = screen("Safari", SAFARI_PID, [element("e1", "Button", "Reload")])
    run, _ = pilot(Switching("fast", []))
    outcome = await run.run(desktop, GOAL)
    assert desktop.acts() == []
    assert seen == ["Notes", "Safari"]
    assert outcome.status == "blocked" and outcome.steps[0].error == "the screen changed first"


async def test_an_unsure_driver_hands_the_step_to_the_next_and_only_a_driver_that_asks_gets_a_screenshot() -> None:
    desktop = FakeDesktop(NOTES)
    fast = Scripted("fast", [Unsure("not sure"), Decision(op="done")])
    careful = Scripted("careful", [Decision(op="key", keys=["command", "n"])], image=True)
    run, _ = pilot(fast, careful)
    outcome = await run.run(desktop, GOAL)
    assert outcome.status == "done"
    assert [step.driver for step in outcome.steps] == ["careful", "fast"]
    assert [action["action"] for action in desktop.sent].count("screenshot") == 1
    assert careful.images == [True] and fast.images == [False, False]


async def test_when_every_driver_is_unsure_the_run_says_why() -> None:
    run, _ = pilot(Scripted("a", [Unsure("no idea")]), Scripted("b", [Unsure("no model")]))
    outcome = await run.run(FakeDesktop(NOTES), GOAL)
    assert outcome.status == "unsure" and "a: no idea" in outcome.summary and "b: no model" in outcome.summary


async def test_a_consequential_step_stops_for_the_user_unless_they_confirmed_it() -> None:
    send = Decision(op="click", target="e1", consequential=True)
    desktop = FakeDesktop(NOTES)
    run, _ = pilot(Scripted("fast", [send]))
    outcome = await run.run(desktop, GOAL)
    assert outcome.status == "needs_confirmation" and "the 'New Note' button" in outcome.summary
    assert desktop.acts() == []
    run, _ = pilot(Scripted("fast", [Decision(op="click", target="e1", consequential=True), Decision(op="done")]))
    assert (await run.run(desktop, GOAL, confirmed=True)).status == "done"
    assert len(desktop.acts()) == 1


async def test_the_same_step_over_and_over_is_stuck_and_runs_are_bounded() -> None:
    run, _ = pilot(Scripted("fast", [Decision(op="click", target="e1") for _ in range(10)]), limits=Limits(repeats=3))
    outcome = await run.run(FakeDesktop(NOTES), GOAL)
    assert outcome.status == "stuck" and len(outcome.steps) == 3
    run, _ = pilot(Scripted("fast", [Decision(op="scroll", amount=-5 if i % 2 else 5) for i in range(10)]), limits=Limits(actions=4))
    assert (await run.run(FakeDesktop(NOTES), GOAL)).status == "limit"


async def test_after_an_action_the_pilot_waits_only_until_the_screen_stops_changing() -> None:
    changes = iter([screen(elements=[element("e1", "Button", "Loading")]), screen(elements=[element("e1", "Button", "Ready")])])

    class Settling(FakeDesktop):
        async def request(self, action: dict[str, Any]) -> dict[str, Any]:
            if action["action"] == "observe" and len([a for a in self.sent if a["action"] == "observe"]) in (1, 2):
                self.current = next(changes)
            return await super().request(action)

    run, clock = pilot(Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done")]))
    desktop = Settling(NOTES)
    await run.run(desktop, GOAL)
    # Two polls see it change, the third sees it steady: well under the 1.5 s cap.
    assert clock.now < 1.0
    unchanged, clock2 = pilot(Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done")]))
    await unchanged.run(FakeDesktop(NOTES), GOAL)
    assert clock2.now == pytest.approx(1.5, abs=0.2)


async def test_a_desktop_error_ends_the_run_and_a_decision_that_cannot_be_done_is_told_to_the_next_step() -> None:
    def broken(action: dict[str, Any], desktop: FakeDesktop) -> None:
        raise RuntimeError("Desktop input stopped")

    run, _ = pilot(Scripted("fast", [Decision(op="click", target="e1")]))
    outcome = await run.run(FakeDesktop(NOTES, broken), GOAL)
    assert outcome.status == "error" and outcome.summary == "Desktop input stopped"
    driver = Scripted("fast", [Decision(op="click", target="e99"), Decision(op="done")])
    run, _ = pilot(driver)
    assert (await run.run(FakeDesktop(NOTES), GOAL)).status == "done"
    assert driver.seen[1][1] == ["could not click: no control 'e99' on this screen"]


def test_requests_carry_out_decisions_within_what_the_desktop_app_accepts() -> None:
    notes = Observation.parse(NOTES)
    long_text = "x" * 4500
    assert [len(r["text"]) for r in requests_for(Decision(op="type", text=long_text), notes)] == [2000, 2000, 500]
    assert requests_for(Decision(op="key", keys=["Command", "N"]), notes) == [{"action": "key", "keys": ["command", "n"], "label": "command+n", "expect": {"pid": NOTES_PID}}]
    assert requests_for(Decision(op="open", app="Notes"), notes) == [{"action": "open", "app": "Notes", "label": "Notes"}]
    assert requests_for(Decision(op="click", at=(1.4, 0.5), note="the plus"), notes)[0]["x"] == 1.0
    for bad in (Decision(op="key", keys=["hyper"]), Decision(op="type", text="✓"), Decision(op="open"), Decision(op="click", target="e9")):
        with pytest.raises(ValueError):
            requests_for(bad, notes)
    assert ascii_text("“Hi” — it’s café…") == '"Hi" - it\'s caf...'


def test_an_observation_the_desktop_app_could_not_have_sent_is_refused() -> None:
    with pytest.raises(RuntimeError, match="unreadable screen"):
        Observation.parse({"app": {"name": "x", "pid": 0}, "elements": []})
    with pytest.raises(RuntimeError, match="unreadable screen"):
        Observation.parse(screen(elements=[{"id": "e1", "role": "Button", "rect": [0, 0]}]))


# Jev ---------------------------------------------------------------------------------------------------------------


def jev(answers: dict[str, Any], status: int = 200, seen: list[httpx.Request] | None = None, key: str | None = "ts-key") -> JevDriver:
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(status, json={"model": "jev-1.16.0", "answers": answers, "usage": {"input_tokens": 900, "output_tokens": 0}})

    context = DriverContext(http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), registry=ModelRegistry(), prepare=_ready, model=lambda: None, jev_key=key)
    return JevDriver(context)


async def _ready(provider: str) -> bool:
    return True


def picked(choice: str, probability: float = 0.9, confidence: float = 0.8) -> dict[str, Any]:
    return {"type": "choice", "choice": choice, "confidence": confidence, "probabilities": {choice: probability}}


async def test_jev_asks_one_question_set_over_the_controls_and_answers_with_a_step() -> None:
    seen: list[httpx.Request] = []
    driver = jev({"next": picked("click"), "target": picked("e1"), "consequential": {"type": "noul", "noul": 0.1}}, seen=seen)
    decision = await driver.decide(GOAL, Observation.parse(NOTES), ["opened Notes"])
    assert (decision.op, decision.target, decision.consequential, decision.driver) == ("click", "e1", False, "jev")
    request = seen[0]
    assert str(request.url) == "https://api.typesafe.ai/v1/systemone" and request.headers["authorization"] == "Bearer ts-key"
    body = json.loads(request.content)
    assert body["model"] == "jev-1.16.0"
    assert body["state"]["controls"][0] == "e1 Button 'New Note' [top left]" and body["state"]["done_so_far"] == ["opened Notes"]
    assert set(body["questions"]) == {"next", "target", "consequential"}
    assert body["questions"]["next"]["type"] == "choice" and "type_text" in body["questions"]["next"]["criteria"]
    assert set(body["questions"]["target"]["criteria"]) == {"e1", "e2", "e3", "none"}
    assert body["questions"]["consequential"]["type"] == "noul"


async def test_jev_types_only_the_text_it_was_given_and_maps_its_keys() -> None:
    notes = Observation.parse(NOTES)
    typing = await jev({"next": picked("type_text"), "target": picked("none"), "consequential": {"noul": 0.0}}).decide(GOAL, notes, [])
    assert (typing.op, typing.text) == ("type", "Buy milk")
    with pytest.raises(Unsure, match="does not write"):
        await jev({"next": picked("type_text"), "consequential": {"noul": 0.0}}).decide(Goal(goal="write a poem"), notes, [])
    new = await jev({"next": picked("new_item"), "consequential": {"noul": 0.0}}).decide(GOAL, notes, [])
    assert (new.op, new.keys) == ("key", ["command", "n"])
    opened = await jev({"next": picked("open_app"), "consequential": {"noul": 0.0}}).decide(GOAL, notes, [])
    assert (opened.op, opened.app) == ("open", "Notes")


async def test_jev_is_unsure_below_its_thresholds_and_on_errors_and_unknown_is_consequential() -> None:
    notes = Observation.parse(NOTES)
    for answers in (
        {"next": picked("click", probability=0.4), "target": picked("e1")},
        {"next": picked("click"), "target": picked("none")},
        {"next": picked("click"), "target": picked("e1", probability=0.3)},
        {"next": picked("done", probability=0.8)},
        {"next": picked("dance")},
    ):
        with pytest.raises(Unsure):
            await jev(answers).decide(GOAL, notes, [])
    for status in (401, 429, 529):
        with pytest.raises(Unsure, match="TYPESAFE|HTTP"):
            await jev({}, status=status).decide(GOAL, notes, [])
    risky = await jev({"next": picked("press_enter"), "target": picked("none")}).decide(GOAL, notes, [])
    assert risky.consequential
    with pytest.raises(ValueError, match="TYPESAFE_API_KEY"):
        jev({}, key=None)


# The model driver --------------------------------------------------------------------------------------------------


class Deciding:
    """A provider whose model answers each step with `reply` and records what it was shown."""

    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.calls: list[tuple[list[Message], dict[str, Any]]] = []

    async def stream(self, model_name: str, messages: list[Message], *args: Any, **kwargs: Any) -> AsyncGenerator[StreamEvent, None]:
        self.calls.append((messages, kwargs))
        yield StreamEvent(type="text_delta", delta=self.reply)
        yield StreamEvent(type="done")


def model_driver(reply: str, model: str | None = "gemini:gemini-3.8-flash", ready: bool = True) -> tuple[ModelDriver, Deciding]:
    registry = ModelRegistry()
    provider = Deciding(reply)
    registry.register("gemini", provider)  # type: ignore[arg-type]

    async def prepare(name: str) -> bool:
        return ready

    return ModelDriver(DriverContext(http=httpx.AsyncClient(), registry=registry, prepare=prepare, model=lambda: model)), provider


async def test_the_model_driver_reads_the_controls_and_answers_with_one_json_step() -> None:
    driver, provider = model_driver('Sure:\n```json\n{"op": "type", "text": "$TEXT", "note": "field is focused"}\n```')
    decision = await driver.decide(GOAL, Observation.parse(NOTES), ["clicked the 'New Note' button"])
    assert (decision.op, decision.text, decision.driver) == ("type", "Buy milk", "model")
    messages, options = provider.calls[0]
    prompt = messages[1].content[0]["text"]  # type: ignore[index]
    assert "e1 Button 'New Note' [top left]" in prompt and "Text to type" in prompt and "- clicked the 'New Note' button" in prompt
    assert options["reasoning_effort"] == "low" and options["max_output_tokens"] == 500
    assert not driver.wants_image(Observation.parse(screen(elements=[element(f"e{i}", "Button", str(i)) for i in range(1, 9)])))
    assert driver.wants_image(Observation.parse(NOTES))


async def test_the_model_driver_sends_the_screenshot_and_may_click_a_point_on_it() -> None:
    driver, provider = model_driver('{"op": "click", "x": 0.4, "y": 0.6, "note": "the canvas"}')
    look = Observation.parse(screen(elements=[]))
    look.image = "jpeg"
    decision = await driver.decide(GOAL, look, [])
    assert decision.at == (0.4, 0.6)
    assert any(part.get("type") == "image" for part in provider.calls[0][0][1].content)  # type: ignore[union-attr]


async def test_the_model_driver_is_unsure_without_a_model_a_connection_or_a_readable_step() -> None:
    notes = Observation.parse(NOTES)
    for driver in (model_driver("{}", model=None)[0], model_driver("{}", ready=False)[0], model_driver("no idea")[0],
                   model_driver('{"op": "fly"}')[0], model_driver('{"op": "click", "target": "e42"}')[0]):
        with pytest.raises(Unsure):
            await driver.decide(GOAL, notes, [])
    assert parse('{"op": "done", "note": "ok"}').note == "ok"


# Wiring ------------------------------------------------------------------------------------------------------------


def test_drivers_are_built_by_name_and_jev_is_off_without_a_key() -> None:
    context = DriverContext(http=httpx.AsyncClient(), registry=ModelRegistry(), prepare=_ready, model=lambda: None)
    assert [d.name for d in build_drivers(["jev", "model"], context)] == ["model"]
    context.jev_key = "ts-key"
    assert [d.name for d in build_drivers(["jev", "model"], context)] == ["jev", "model"]
    with pytest.raises(ValueError, match="unknown computer-use driver"):
        build_drivers(["nope"], context)
    register("scripted", lambda ctx: Scripted("scripted", []))
    try:
        assert [d.name for d in build_drivers(["scripted"], context)] == ["scripted"]
    finally:
        FACTORIES.pop("scripted")


def test_settings_name_the_drivers_the_model_and_the_jev_key(monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings().computer_drivers == ("jev", "model")
    monkeypatch.setenv("OSMO_COMPUTER_DRIVERS", " model , jev ")
    monkeypatch.setenv("OSMO_COMPUTER_MODEL", "gemini:gemini-3.8-flash")
    monkeypatch.setenv("TYPESAFE_API_KEY", "ts-key")
    settings = Settings.from_env()
    assert settings.computer_drivers == ("model", "jev") and settings.computer_model == "gemini:gemini-3.8-flash"
    assert settings.typesafe_api_key == "ts-key" and "ts-key" not in repr(settings)


class Access:
    def __init__(self) -> None:
        self.registry = ModelRegistry()

    async def prepare(self, provider: str, *, voice: bool = False) -> bool:
        return True


async def test_the_computer_tool_hands_a_goal_to_the_pilot_and_returns_its_report() -> None:
    sent: list[dict[str, Any]] = []
    session = DesktopSession(emit=_never)
    session.enabled = True

    async def request(action: dict[str, Any]) -> dict[str, Any]:
        sent.append(action)
        return NOTES if action["action"] == "observe" else {"ok": True}

    session.request = request  # type: ignore[method-assign]
    desktops = Desktops()
    desktops.attach("thread-1", session)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done", note="New note open")])
    clock = Clock()
    tool = ComputerTool(Access(), desktops, pilot=Pilot([driver], clock=clock, sleep=clock.sleep))  # type: ignore[arg-type]
    token = RUN_THREAD.set("thread-1")
    try:
        result = json.loads(await tool.execute(sink=None, args={"action": "do", "goal": "open a new note", "app": "Notes"}))
        assert result["status"] == "done" and result["summary"] == "New note open" and result["app_in_front"] == "Notes"
        assert json.loads(await tool.execute(sink=None, args={"action": "do"}))["error"] == "do needs goal or steps"
        bare = ComputerTool(Access(), desktops)  # type: ignore[arg-type]
        assert "no driver" in json.loads(await bare.execute(sink=None, args={"action": "do", "goal": "x"}))["error"]
        assert "2000" in json.loads(await tool.execute(sink=None, args={"action": "type", "text": "x" * 2001}))["error"]
    finally:
        RUN_THREAD.reset(token)
    assert sent[1]["expect"] == {"pid": NOTES_PID}


async def test_the_computer_tool_reports_a_screen_it_cannot_read_and_suggests_the_single_steps() -> None:
    session = DesktopSession(emit=_never)
    session.enabled = True

    async def request(action: dict[str, Any]) -> dict[str, Any]:
        raise RuntimeError("Allow Osmo in System Settings → Privacy & Security → Accessibility, then try again.")

    session.request = request  # type: ignore[method-assign]
    desktops = Desktops()
    desktops.attach("t", session)
    tool = ComputerTool(Access(), desktops, pilot=Pilot([Scripted("fast", [])]))  # type: ignore[arg-type]
    token = RUN_THREAD.set("t")
    try:
        result = json.loads(await tool.execute(sink=None, args={"action": "do", "goal": "open Notes"}))
    finally:
        RUN_THREAD.reset(token)
    assert "Accessibility" in result["error"] and "single steps" in result["hint"]


def test_the_pilot_resolves_its_model_per_run() -> None:
    settings = Settings(computer_drivers=("model",))
    pilot_ = computer_pilot(settings, httpx.AsyncClient(), Access())  # type: ignore[arg-type]
    assert pilot_ is not None
    driver = pilot_.drivers[0]
    assert isinstance(driver, ModelDriver)
    token = RUN_MODEL.set("grok:grok-4.7")
    try:
        assert driver.context.model() == "grok:grok-4.7"
    finally:
        RUN_MODEL.reset(token)
    assert computer_pilot(Settings(computer_drivers=("jev",)), httpx.AsyncClient(), Access()) is None  # type: ignore[arg-type]


async def _never(request: Any) -> None:
    raise AssertionError("not sent")
