"""The loop that drives the screen toward a goal: look, decide, act, let the screen settle, look again.

- A look is the desktop app's `observe`: the front app's controls from Accessibility, about 0.1 s, no pixels. A
  screenshot is taken only for a driver that asks (`wants_image`).
- Each step is decided on the latest look and aimed at the app that was in front in it; the desktop app refuses
  input once another app is in front, and the pilot then looks again instead of acting on a screen that is gone.
- After an action the pilot polls the screen until it stops changing (capped), instead of a fixed pause.
- A step that would send, buy, delete or post stops the run (`needs_confirmation`) unless the agent says the user
  confirmed it.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from symphony_server.computer_use.actions import Decision, Goal, requests_for
from symphony_server.computer_use.drivers.base import Driver, Unsure
from symphony_server.computer_use.screen import Observation

Status = Literal["done", "blocked", "unsure", "needs_confirmation", "stuck", "limit", "error"]

# How often the screen is read while it settles, and for how long at most after each kind of step.
POLL_S = 0.15
SETTLE_S: dict[str, float] = {"open": 5.0, "click": 1.5, "key": 1.5, "type": 1.0, "scroll": 0.8}
# What a `wait` step waits.
WAIT_S = 1.0
# The desktop app's refusal when the front app changed (apps/desktop/src/input.py).
SCREEN_CHANGED = "The screen changed"


class Desktop(Protocol):
    """Where actions run: the desktop app's socket (agent.computer.DesktopSession), or a fake in tests."""

    async def request(self, action: dict[str, Any]) -> dict[str, Any]: ...


@dataclass
class Limits:
    """Bounds on one run: decisions, actions, seconds, and the same step in a row."""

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


@dataclass
class Outcome:
    status: Status
    summary: str
    app: str = ""
    window: str = ""
    seconds: float = 0.0
    steps: list[StepReport] = field(default_factory=list)

    def report(self) -> dict[str, Any]:
        """What the agent gets back."""
        return {
            "status": self.status,
            "summary": self.summary,
            "app_in_front": self.app,
            "window": self.window,
            "seconds": round(self.seconds, 1),
            "steps": [
                {"did": step.did, "by": step.driver, "ms": step.ms} | ({"error": step.error} if step.error else {})
                for step in self.steps
            ],
        }


class Pilot:
    def __init__(
        self,
        drivers: Sequence[Driver],
        limits: Limits | None = None,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
    ) -> None:
        if not drivers:
            raise ValueError("computer use needs at least one driver")
        self.drivers, self.limits, self.clock, self.sleep = list(drivers), limits or Limits(), clock, sleep

    async def run(self, desktop: Desktop, goal: Goal, *, confirmed: bool = False) -> Outcome:
        started = self.clock()
        steps: list[StepReport] = []
        history: list[str] = []
        decisions = actions = 0
        last_move: tuple[Any, ...] | None = None
        repeats = 0
        screen = await look(desktop)

        def outcome(status: Status, summary: str) -> Outcome:
            return Outcome(status, summary, screen.app.name, screen.window, self.clock() - started, steps)

        while True:
            if decisions >= self.limits.decisions or actions >= self.limits.actions or self.clock() - started >= self.limits.seconds:
                return outcome("limit", "Stopped at the step or time limit before the goal was reached")
            decisions += 1
            began = self.clock()
            try:
                decision = await self.decide(desktop, goal, screen, history)
            except Unsure as exc:
                return outcome("unsure", f"Could not tell what to do next: {exc}")
            ms = round((self.clock() - began) * 1000)
            if decision.op == "done":
                steps.append(StepReport("checked the goal is done", decision.driver, ms))
                return outcome("done", decision.note or "The goal is done on screen")
            if decision.op == "blocked":
                steps.append(StepReport("found no way forward", decision.driver, ms))
                return outcome("blocked", decision.note or "The goal cannot be reached from this screen")
            if decision.consequential and not confirmed:
                return outcome("needs_confirmation", f"The next step would {decision.describe(screen)}; ask the user, then run again with confirmed")
            move = (decision.op, decision.target and (element.name() if (element := screen.element(decision.target)) else None), decision.at, tuple(decision.keys), decision.app, decision.amount)
            repeats = repeats + 1 if move == last_move else 1
            last_move = move
            if repeats > self.limits.repeats:
                return outcome("stuck", f"Repeated the same step ({decision.describe(screen)}) without getting anywhere")
            did = decision.describe(screen)
            if decision.op == "wait":
                await self.sleep(WAIT_S)
            else:
                actions += 1
                try:
                    for request in requests_for(decision, screen):
                        await desktop.request(request)
                except ValueError as exc:
                    steps.append(StepReport(did, decision.driver, ms, ok=False, error=str(exc)))
                    history.append(f"could not {decision.op}: {exc}")
                    screen = await look(desktop)
                    continue
                except RuntimeError as exc:
                    if not str(exc).startswith(SCREEN_CHANGED):
                        steps.append(StepReport(did, decision.driver, ms, ok=False, error=str(exc)))
                        return outcome("error", str(exc))
                    # The user (or the system) brought another app forward: nothing was done; look again.
                    steps.append(StepReport(did, decision.driver, ms, ok=False, error="the screen changed first"))
                    history.append(f"did not {did}: another app came forward")
                    screen = await look(desktop)
                    continue
            steps.append(StepReport(did, decision.driver, ms))
            history.append(did)
            screen = await self.settle(desktop, screen, decision)

    async def decide(self, desktop: Desktop, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        """The first driver's decision that is sure; each unsure driver hands over to the next."""
        reasons = []
        for driver in self.drivers:
            if screen.image is None and driver.wants_image(screen):
                screen.image = await screenshot(desktop)
            try:
                return await driver.decide(goal, screen, history)
            except Unsure as exc:
                reasons.append(f"{driver.name}: {exc}")
        raise Unsure("; ".join(reasons))

    async def settle(self, desktop: Desktop, before: Observation, decision: Decision) -> Observation:
        """The screen once it stops changing after `decision`, or as it is when the cap runs out."""
        cap = SETTLE_S.get(decision.op, 0.0)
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


async def look(desktop: Desktop) -> Observation:
    return Observation.parse(await desktop.request({"action": "observe"}))


async def screenshot(desktop: Desktop) -> str | None:
    shot = await desktop.request({"action": "screenshot"})
    image = shot.get("image")
    return image if isinstance(image, str) and image else None
