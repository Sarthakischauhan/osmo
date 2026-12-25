"""The screen stream (computer_use.stream) and what the pilot does with it, as Skydive does: it waits for the pixels to
go still instead of polling, tells its drivers whether a step changed anything, hands a vision driver the newest frame
and a clip instead of a screenshot, gives the screen back when the user moves the pointer, and gives a confirmed
step that sends or deletes a review window. The background agent's plans run goal after goal; runs wait their turn
for the screen."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import pytest
from test_computer_use import GOAL, NOTES, Clock, FakeDesktop, Scripted, element, screen

from symphony_server.agent.computer import ComputerTool, Desktops, DesktopSession
from symphony_server.agent.link import RUN_ID, RUN_THREAD
from symphony_server.computer_use import Decision, Goal, Observation, Pilot, ScreenStream
from symphony_server.computer_use.drivers.jev import video
from symphony_server.computer_use.drivers.model import ModelDriver
from symphony_server.computer_use.stream import FRESH_S, KEEP_S, QUIET_S
from symphony_server.protocol import DesktopFrame, DesktopUser, client_event_adapter


def stream_on(clock: Clock) -> ScreenStream:
    return ScreenStream(clock=clock)


class StreamingDesktop(FakeDesktop):
    """A desktop app that streams: each input it carries out shows on the screen as moving frames for `busy` seconds."""

    def __init__(self, current: dict[str, Any], clock: Clock, busy: float = 0.4, react: Any = None) -> None:
        super().__init__(current, react)
        self.clock = clock
        self.stream = ScreenStream(clock=clock)
        self.busy = busy
        self.stream.add("still", 1440, 900, 0.0, keyframe=True)

    async def request(self, action: dict[str, Any]) -> dict[str, Any]:
        answer = await super().request(action)
        if action["action"] in ("click", "type", "key", "scroll", "open"):
            # The screen moves while the app reacts: frames arrive in the following tenths of a second.
            self.moving_until = self.clock.now + self.busy
        return answer


async def sleeping_stream(desktop: StreamingDesktop, clock: Clock, seconds: float) -> None:
    """The fake clock's sleep, with the stream sending a frame every 0.05 s while the screen is moving."""
    end = clock.now + seconds
    while end - clock.now > 1e-9:
        step = min(0.05, end - clock.now)
        clock.now += step
        moving = clock.now <= getattr(desktop, "moving_until", -1.0)
        desktop.stream.add("moving" if moving else "still", 1440, 900, 0.2 if moving else 0.0)


def streaming_pilot(desktop: StreamingDesktop, clock: Clock, *drivers: Any, review_s: float = 3.0) -> Pilot:
    async def sleep(seconds: float) -> None:
        await sleeping_stream(desktop, clock, seconds)

    return Pilot(list(drivers), clock=clock, sleep=sleep, review_s=review_s)


def test_the_stream_keeps_a_few_seconds_and_knows_motion_and_the_user() -> None:
    clock = Clock()
    stream = stream_on(clock)
    assert not stream.live and stream.now() is None
    stream.add("a", 100, 50, 0.0, keyframe=True)
    clock.now = 0.5
    stream.add("b", 100, 50, 0.3)
    assert stream.live and stream.now() is not None and stream.now().image == "b"  # type: ignore[union-attr]
    assert stream.moving() and stream.moved_since(0.2) and not stream.moved_since(0.6)
    clock.now = 0.5 + QUIET_S
    assert not stream.moving()
    clock.now = 0.5 + FRESH_S + 0.1
    assert stream.now() is None and stream.live
    # Unusable frames are not kept.
    assert stream.add("", 100, 50, 0.1) is None and stream.add("x", 0, 50, 0.1) is None
    # Old frames go.
    clock.now = KEEP_S + 1
    stream.add("c", 100, 50, 0.0)
    assert [frame.image for frame in stream.frames] == ["c"]
    assert not stream.user_since(0)
    stream.user_input()
    assert stream.user_since(clock.now - 0.1) and not stream.user_since(clock.now)
    stream.clear()
    assert stream.newest() is None and stream.user_at is None


def test_a_clip_shows_the_frame_before_a_step_what_moved_and_the_screen_now() -> None:
    clock = Clock()
    stream = stream_on(clock)
    for at, image, motion in [(0.0, "before", 0.0), (0.2, "m1", 0.1), (0.3, "m2", 0.1), (0.4, "m3", 0.1), (0.5, "still", 0.0), (0.6, "now", 0.0)]:
        clock.now = at
        stream.add(image, 10, 10, motion)
    clip = [frame.image for frame in stream.clip(since=0.1)]
    assert clip[0] == "before" and clip[-1] == "now" and len(clip) == 3 and clip[1] in ("m1", "m2", "m3")
    assert [frame.image for frame in stream.clip(since=0.1, most=2)] == ["before", "now"] or len(stream.clip(since=0.1, most=2)) == 2


async def test_with_a_stream_the_pilot_waits_for_the_pixels_to_go_still_and_reads_the_controls_once() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock, busy=0.4)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done")])
    outcome = await streaming_pilot(desktop, clock, driver).run(desktop, GOAL)
    assert outcome.status == "done" and outcome.streamed and outcome.report()["streamed"] is True
    # One look to start, one after the step: no polling of the controls while the screen settled.
    assert [action["action"] for action in desktop.sent].count("observe") == 2
    # It waited for the screen to stop moving (0.4 s) and then for it to stay still, not the 1.5 s cap.
    assert 0.4 + QUIET_S - 0.01 <= clock.now < 1.5
    # The second decision knew the click changed the screen.
    second = driver.seen[1][0]
    assert second.step_changed is True and second.moving is False


async def test_without_a_stream_the_pilot_polls_as_before() -> None:
    clock = Clock()
    desktop = FakeDesktop(NOTES)
    run = Pilot([Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done")])], clock=clock, sleep=clock.sleep)
    outcome = await run.run(desktop, GOAL)
    assert outcome.status == "done" and not outcome.streamed
    assert [action["action"] for action in desktop.sent].count("observe") > 2


async def test_a_step_that_changed_nothing_is_told_to_the_next_decision() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock, busy=0.0)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done")])
    await streaming_pilot(desktop, clock, driver).run(desktop, GOAL)
    assert driver.seen[1][0].step_changed is False


async def test_a_vision_driver_gets_the_streamed_frame_and_a_clip_instead_of_a_screenshot() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock, busy=0.3)
    seen: list[Observation] = []

    class Looking(Scripted):
        async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
            seen.append(screen.model_copy())
            return await super().decide(goal, screen, history)

    driver = Looking("eyes", [Decision(op="click", target="e1"), Decision(op="done")], image=True)
    await streaming_pilot(desktop, clock, driver).run(desktop, GOAL)
    assert not any(action["action"] == "screenshot" for action in desktop.sent)
    assert seen[0].image == "still"
    # After the click: the frame before it, frames of it moving, and the screen now.
    assert seen[1].clip[0] == "still" and "moving" in seen[1].clip and seen[1].clip[-1] == "still"


async def test_when_the_user_moves_the_pointer_the_pilot_stops_and_gives_the_screen_back() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock)

    class UserTakesOver(Scripted):
        async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
            if len(self.seen) == 1:
                desktop.stream.user_input()
            return await super().decide(goal, screen, history)

    driver = UserTakesOver("fast", [Decision(op="click", target="e1"), Decision(op="click", target="e1"), Decision(op="done")])
    clock.now = 1.0
    outcome = await streaming_pilot(desktop, clock, driver).run(desktop, GOAL)
    assert outcome.status == "paused_by_user"
    # The first click went ahead; the one being decided when the user moved was dropped.
    assert len(desktop.acts()) == 1 and "this was not done: clicked the 'New Note' button" in outcome.summary


async def test_a_confirmed_consequential_step_waits_a_review_window_with_a_countdown() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock)
    send = Scripted("fast", [Decision(op="click", target="e1", consequential=True), Decision(op="done")])
    began = clock.now
    outcome = await streaming_pilot(desktop, clock, send, review_s=3.0).run(desktop, GOAL, confirmed=True)
    assert outcome.status == "done" and len(desktop.acts()) == 1
    countdown = [action for action in desktop.sent if action["action"] == "annotate"]
    assert len(countdown) == 1 and countdown[0]["annotation"]["kind"] == "point" and "Move the mouse to stop" in countdown[0]["annotation"]["label"]
    assert countdown[0]["annotation"]["holdMs"] == 3000
    assert clock.now - began >= 3.0


async def test_moving_the_pointer_during_the_review_window_cancels_the_step() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock)

    async def sleep(seconds: float) -> None:
        await sleeping_stream(desktop, clock, seconds)
        if any(action["action"] == "annotate" for action in desktop.sent):
            desktop.stream.user_input()

    run = Pilot([Scripted("fast", [Decision(op="click", target="e1", consequential=True)])], clock=clock, sleep=sleep, review_s=3.0)
    outcome = await run.run(desktop, GOAL, confirmed=True)
    assert outcome.status == "paused_by_user" and "was not done" in outcome.summary
    assert desktop.acts() == []


async def test_a_plan_runs_goal_after_goal_and_stops_at_the_first_not_done() -> None:
    clock = Clock()
    desktop = StreamingDesktop(NOTES, clock)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done"), Decision(op="type", text="hi"), Decision(op="done"), Decision(op="blocked", note="no Share button")])
    goals = [Goal(goal="new note"), Goal(goal="type hi", text="hi"), Goal(goal="share it"), Goal(goal="close it")]
    plan = await streaming_pilot(desktop, clock, driver).run_plan(desktop, goals)
    report = plan.report()
    assert plan.status == "blocked"
    assert [goal["status"] for goal in report["goals"]] == ["done", "done", "blocked"]
    assert report["left"] == ["close it"] and report["summary"].startswith("2 of 4 goals done; stopped at goal 3")
    # Each later goal's driver knew what the plan had already done.
    assert driver.seen[2][1][0] == "earlier goal done: new note"


def test_jev_and_the_model_driver_are_told_what_the_video_saw() -> None:
    look = Observation.parse(NOTES)
    assert video(look) == {}
    look.moving, look.step_changed, look.pixels_only = True, True, True
    assert video(look) == {"screen_still_changing": True, "last_step_changed_screen": True, "last_step_changed_only_pixels": True}
    prompt = ModelDriver.prompt(GOAL, look, [])
    assert "still changing" in prompt and "changed the picture but no listed control" in prompt
    look.step_changed, look.pixels_only = False, False
    assert "changed nothing" in ModelDriver.prompt(GOAL, look, [])


def test_frames_and_user_input_are_client_events() -> None:
    frame = client_event_adapter.validate_json(json.dumps({"type": "desktop.frame", "image": "abc", "width": 1280, "height": 800, "motion": 0.25}))
    assert isinstance(frame, DesktopFrame) and frame.keyframe is False
    assert isinstance(client_event_adapter.validate_json('{"type": "desktop.user", "kind": "pointer"}'), DesktopUser)
    with pytest.raises(Exception):
        client_event_adapter.validate_json(json.dumps({"type": "desktop.frame", "image": "abc", "width": 1280, "height": 800, "motion": 2}))


async def test_a_desktop_keeps_frames_only_while_computer_support_is_on() -> None:
    async def emit(_: Any) -> None:
        return None

    desktop = DesktopSession(emit)
    event = DesktopFrame(type="desktop.frame", image="abc", width=10, height=10, motion=0.5)
    desktop.frame(event)
    desktop.user()
    assert desktop.stream.newest() is None and desktop.stream.user_at is None
    desktop.configure(True)
    desktop.frame(event)
    desktop.user()
    assert desktop.stream.newest() is not None and desktop.stream.user_at is not None
    desktop.configure(False)
    assert desktop.stream.newest() is None


async def test_runs_wait_their_turn_for_the_screen() -> None:
    desktops = Desktops()
    assert desktops.claim("run-1") is None
    waited: list[float] = []

    async def sleep(seconds: float) -> None:
        waited.append(seconds)
        if len(waited) == 3:
            desktops.release("run-1")

    assert await desktops.acquire("run-2", wait=10, sleep=sleep) is None and desktops.holder == "run-2"
    assert len(waited) == 3
    assert await desktops.acquire("run-3", wait=0.5, sleep=sleep) == "run-2"


async def test_the_computer_tool_runs_a_plan_and_looks_with_the_streamed_frame() -> None:
    clock = Clock()
    session = DesktopSession(lambda _: None)  # type: ignore[arg-type, return-value]
    session.configure(True)
    fake = FakeDesktop(screen(elements=[element("e1", "Button", "New Note")]))

    async def request(action: dict[str, Any]) -> dict[str, Any]:
        return await fake.request(action)

    session.request = request  # type: ignore[method-assign]
    desktops = Desktops()
    desktops.attach("thread-1", session)
    driver = Scripted("fast", [Decision(op="click", target="e1"), Decision(op="done"), Decision(op="done")])
    tool = ComputerTool(access=None, desktops=desktops, pilot=Pilot([driver], clock=clock, sleep=clock.sleep), screen_wait=0)  # type: ignore[arg-type]
    thread, run = RUN_THREAD.set("thread-1"), RUN_ID.set("run-1")
    try:
        report = json.loads(await tool.execute(sink=None, args={"action": "do", "steps": [{"goal": "new note", "app": "Notes"}, {"goal": "check it"}]}))
        assert report["status"] == "done" and [goal["goal"] for goal in report["goals"]] == ["new note", "check it"]
        assert json.loads(await tool.execute(sink=None, args={"action": "do"}))["error"].startswith("do needs goal or steps")
    finally:
        RUN_THREAD.reset(thread)
        RUN_ID.reset(run)
