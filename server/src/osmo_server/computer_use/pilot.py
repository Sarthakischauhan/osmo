"""The loop that drives the screen toward a goal: look, decide, act, let the screen settle, look again.

- A look is the desktop app's `observe`: the front app's controls from Accessibility, about 0.1 s, no pixels.
- When the desktop app streams the screen (`Desktop.stream`, computer_use.stream), the pilot watches it the whole
  time, as Skydive does: after a step it waits for the pixels to go still instead of polling the controls, it tells
  the drivers whether that step changed anything and whether the screen is still moving, and a driver that wants to
  see the screen gets the newest frame and a short clip of the step at once. Without a stream it polls the controls
  and takes a screenshot only for a driver that asks (`wants_image`).
- Each step is decided on the latest look and aimed at the app that was in front in it; the desktop app refuses
  input once another app is in front, and the pilot then looks again instead of acting on a screen that is gone.
- The user comes first: once they move the pointer (the stream reports it), the pilot stops (`paused_by_user`) and
  says what it was about to do, so the agent can pick up from there.
- A step that would send, buy, delete or post stops the run (`needs_confirmation`) unless the agent says the user
  confirmed it. A confirmed one still waits a short review window, with a countdown on the screen; moving the
  pointer in that window cancels it.
- `run_plan` runs several goals in a row (the background agent's plan for the screen), each as its own run, and stops
  at the first that is not done, so the plan goes at the pilot's speed with no model round trip between goals.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

from osmo_server.computer_use.actions import Decision, Goal, requests_for
from osmo_server.computer_use.drivers.base import Driver, Unsure
from osmo_server.computer_use.screen import Observation
from osmo_server.computer_use.stream import ScreenStream

Status = Literal["done", "blocked", "unsure", "needs_confirmation", "paused_by_user", "stuck", "limit", "error"]

POLL_S = 0.15
SETTLE_S: dict[str, float] = {"open": 5.0, "open_url": 2.5, "click": 1.5, "key": 1.5, "type": 1.0, "scroll": 0.8}
WAIT_S = 1.0
REVIEW_S = 3.0
SCREEN_CHANGED = "The screen changed"


class Desktop(Protocol):

    async def request(self, action: dict[str, Any]) -> dict[str, Any]: ...


@dataclass
class Limits:

    decisions: int = 60
    actions: int = 40
    seconds: float = 300.0
    repeats: int = 3


@dataclass
class StepReport:
    did: str
    driver: str
    ms: int
    ok: bool = True
    error: str = ""
    via: str = ""


@dataclass
class Outcome:
    status: Status
    summary: str
    app: str = ""
    window: str = ""
    seconds: float = 0.0
    steps: list[StepReport] = field(default_factory=list)
    streamed: bool = False

    def report(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "summary": self.summary,
            "app_in_front": self.app,
            "window": self.window,
            "seconds": round(self.seconds, 1),
            "streamed": self.streamed,
            "steps": [
                {"did": step.did, "by": step.driver, "ms": step.ms}
                | ({"via": step.via} if step.via else {})
                | ({"error": step.error} if step.error else {})
                for step in self.steps
            ],
        }


@dataclass
class PlanOutcome:

    goals: list[tuple[Goal, Outcome]]
    left: list[Goal]

    @property
    def status(self) -> Status:
        return self.goals[-1][1].status if self.goals else "done"

    def report(self) -> dict[str, Any]:
        last = self.goals[-1][1] if self.goals else None
        done = sum(1 for _, outcome in self.goals if outcome.status == "done")
        total = len(self.goals) + len(self.left)
        summary = f"{done} of {total} goals done"
        if last is not None and last.status != "done":
            summary += f"; stopped at goal {len(self.goals)}: {last.summary}"
        return {
            "status": self.status,
            "summary": summary,
            "app_in_front": last.app if last else "",
            "window": last.window if last else "",
            "seconds": round(sum(outcome.seconds for _, outcome in self.goals), 1),
            "streamed": any(outcome.streamed for _, outcome in self.goals),
            "goals": [
                {"goal": goal.goal, "status": outcome.status, "summary": outcome.summary, "steps": outcome.report()["steps"]}
                for goal, outcome in self.goals
            ],
            "left": [goal.goal for goal in self.left],
        }


class Pilot:
    def __init__(
        self,
        drivers: Sequence[Driver],
        limits: Limits | None = None,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
        review_s: float = REVIEW_S,
    ) -> None:
        if not drivers:
            raise ValueError("computer use needs at least one driver")
        self.drivers, self.limits, self.clock, self.sleep = list(drivers), limits or Limits(), clock, sleep
        self.review_s = review_s

    @property
    def fast(self) -> bool:
        return any(driver.name == "jev" for driver in self.drivers)

    async def run_plan(self, desktop: Desktop, goals: Sequence[Goal], *, confirmed: bool = False) -> PlanOutcome:
        results: list[tuple[Goal, Outcome]] = []
        for index, goal in enumerate(goals):
            outcome = await self.run(desktop, goal, confirmed=confirmed, earlier=[done.goal for done, _ in results])
            results.append((goal, outcome))
            if outcome.status != "done":
                return PlanOutcome(results, list(goals[index + 1 :]))
        return PlanOutcome(results, [])

    async def run(self, desktop: Desktop, goal: Goal, *, confirmed: bool = False, earlier: Sequence[str] = ()) -> Outcome:
        started = self.clock()
        stream = watching(desktop)
        steps: list[StepReport] = []
        history: list[str] = [f"earlier goal done: {text}" for text in list(earlier)[-3:]]
        decisions = actions = 0
        last_move: tuple[Any, ...] | None = None
        repeats = 0
        acted_at = started
        screen = await look(desktop)
        before = screen
        opening = first_step(goal, screen)
        if opening is not None:
            did = opening.describe(screen)
            acted_at = self.clock()
            try:
                for request in requests_for(opening, screen):
                    await desktop.request(request)
            except (ValueError, RuntimeError) as exc:
                steps.append(StepReport(did, opening.driver, 0, ok=False, error=str(exc)))
                history.append(f"could not {did}: {exc}")
            else:
                steps.append(StepReport(did, opening.driver, 0))
                history.append(did)
                actions += 1
                before = screen
                screen = await self.settle(desktop, screen, opening, stream, acted_at)

        def outcome(status: Status, summary: str) -> Outcome:
            return Outcome(status, summary, screen.app.name, screen.window, self.clock() - started, steps, stream is not None)

        while True:
            if stream is not None and stream.user_since(started):
                return outcome("paused_by_user", "The user moved the pointer, so the screen is theirs now; nothing more was done")
            if decisions >= self.limits.decisions or actions >= self.limits.actions or self.clock() - started >= self.limits.seconds:
                return outcome("limit", "Stopped at the step or time limit before the goal was reached")
            decisions += 1
            began = self.clock()
            self.watch(stream, screen, before, acted_at, steps)
            try:
                decision = await self.decide(desktop, goal, screen, history, stream, acted_at)
            except Unsure as exc:
                return outcome("unsure", f"Could not tell what to do next: {exc}")
            ms = round((self.clock() - began) * 1000)
            if decision.op == "done":
                steps.append(StepReport("checked the goal is done", decision.driver, ms))
                return outcome("done", decision.note or "The goal is done on screen")
            if decision.op == "blocked":
                steps.append(StepReport("found no way forward", decision.driver, ms))
                return outcome("blocked", decision.note or "The goal cannot be reached from this screen")
            did = decision.describe(screen)
            if stream is not None and stream.user_since(started):
                return outcome("paused_by_user", f"The user moved the pointer, so the screen is theirs now; this was not done: {did}")
            if decision.consequential:
                if not confirmed:
                    return outcome("needs_confirmation", f"The next step would {did}; ask the user, then run again with confirmed")
                if not await self.review(desktop, stream, screen, decision, did):
                    return outcome("paused_by_user", f"The user moved the pointer during the review, so this was not done: {did}")
            move = (decision.op, decision.target and (element.name() if (element := screen.element(decision.target)) else None), decision.at, tuple(decision.keys), decision.app, decision.amount)
            repeats = repeats + 1 if move == last_move else 1
            last_move = move
            if repeats > self.limits.repeats:
                return outcome("stuck", f"Repeated the same step ({did}) without getting anywhere")
            before = screen
            acted_at = self.clock()
            via = ""
            if decision.op == "wait":
                if stream is not None:
                    await stream.still(WAIT_S, acted_at, self.sleep)
                else:
                    await self.sleep(WAIT_S)
            else:
                actions += 1
                try:
                    via = await carry_out(desktop, decision, screen)
                except ValueError as exc:
                    steps.append(StepReport(did, decision.driver, ms, ok=False, error=str(exc)))
                    history.append(f"could not {decision.op}: {exc}")
                    screen = await look(desktop)
                    continue
                except RuntimeError as exc:
                    if not str(exc).startswith(SCREEN_CHANGED):
                        steps.append(StepReport(did, decision.driver, ms, ok=False, error=str(exc)))
                        return outcome("error", str(exc))
                    steps.append(StepReport(did, decision.driver, ms, ok=False, error="the screen changed first"))
                    history.append(f"did not {did}: another app came forward")
                    screen = await look(desktop)
                    continue
            steps.append(StepReport(did, decision.driver, ms, via=via))
            history.append(did)
            screen = await self.settle(desktop, screen, decision, stream, acted_at)

    @staticmethod
    def watch(stream: ScreenStream | None, screen: Observation, before: Observation, acted_at: float, steps: Sequence[StepReport]) -> None:
        if stream is None:
            return
        screen.moving = stream.moving()
        if steps:
            pixels = stream.moved_since(acted_at)
            controls = screen.signature() != before.signature()
            screen.step_changed = pixels or controls
            screen.pixels_only = pixels and not controls

    async def decide(
        self, desktop: Desktop, goal: Goal, screen: Observation, history: Sequence[str], stream: ScreenStream | None = None, since: float = 0.0
    ) -> Decision:
        reasons = []
        for driver in self.drivers:
            if screen.image is None and driver.wants_image(screen):
                frame = stream.now() if stream is not None else None
                if stream is not None and frame is not None:
                    screen.image = frame.image
                    screen.clip = [item.image for item in stream.clip(since)]
                else:
                    screen.image = await screenshot(desktop)
            try:
                return await driver.decide(goal, screen, history)
            except Unsure as exc:
                reasons.append(f"{driver.name}: {exc}")
        raise Unsure("; ".join(reasons))

    async def review(self, desktop: Desktop, stream: ScreenStream | None, screen: Observation, decision: Decision, did: str) -> bool:
        if self.review_s <= 0:
            return True
        element = screen.element(decision.target) if decision.target else None
        x, y = element.center() if element is not None else decision.at or (0.5, 0.5)
        opened = self.clock()
        label = f"In {round(self.review_s)} s: {did[:120]}. Move the mouse to stop."
        try:
            await desktop.request({"action": "annotate", "annotation": {"kind": "point", "x": x, "y": y, "label": label, "holdMs": int(self.review_s * 1000)}})
        except RuntimeError:
            pass
        while (left := self.review_s - (self.clock() - opened)) > 1e-6:
            if stream is not None and stream.user_since(opened):
                return False
            await self.sleep(min(0.1, left))
        return not (stream is not None and stream.user_since(opened))

    async def settle(self, desktop: Desktop, before: Observation, decision: Decision, stream: ScreenStream | None = None, acted_at: float = 0.0) -> Observation:
        cap = SETTLE_S.get("open_url" if decision.op == "open" and decision.url else decision.op, 0.0)
        if stream is not None and stream.live:
            await stream.still(cap, acted_at, self.sleep)
            return await look(desktop)
        deadline = self.clock() + cap
        await self.sleep(POLL_S)
        screen = await look(desktop)
        changed = screen.signature() != before.signature()
        while self.clock() < deadline:
            await self.sleep(POLL_S)
            again = await look(desktop)
            if changed and again.signature() == screen.signature():
                return again
            changed = changed or again.signature() != before.signature()
            screen = again
        return screen


async def carry_out(desktop: Desktop, decision: Decision, screen: Observation) -> str:
    via = ""
    for request in requests_for(decision, screen):
        result = await desktop.request(request)
        via = str(result.get("via", ""))
    return via


def first_step(goal: Goal, screen: Observation) -> Decision | None:
    if goal.url:
        return Decision(op="open", driver="pilot", url=goal.url)
    if goal.app and goal.app.strip().casefold() != screen.app.name.strip().casefold():
        return Decision(op="open", driver="pilot", app=goal.app.strip())
    return None


@runtime_checkable
class _StreamDesktop(Protocol):
    stream: ScreenStream | None


def watching(desktop: Desktop) -> ScreenStream | None:
    if not isinstance(desktop, _StreamDesktop):
        return None
    stream = desktop.stream
    return stream if isinstance(stream, ScreenStream) and stream.live else None


async def look(desktop: Desktop) -> Observation:
    return Observation.parse(await desktop.request({"action": "observe"}))


async def screenshot(desktop: Desktop) -> str | None:
    shot = await desktop.request({"action": "screenshot"})
    image = shot.get("image")
    return image if isinstance(image, str) and image else None
