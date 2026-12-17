"""What a driver is: something that looks at the screen and the goal and decides the next step."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

import httpx
from core_ai import ModelRegistry

from symphony_server.computer_use.actions import Decision, Goal
from symphony_server.computer_use.screen import Observation


class Unsure(RuntimeError):
    """The driver cannot decide this step with confidence: the pilot asks the next driver."""


class Driver(Protocol):
    name: str

    def wants_image(self, screen: Observation) -> bool:
        """Whether this step needs a screenshot (the pilot takes one and sets `screen.image`)."""
        ...

    async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        """The next step toward `goal` on `screen`; `history` is what was done so far, in words. Raises `Unsure`."""
        ...


@dataclass
class DriverContext:
    """What drivers may use. `model` names the model the `model` driver asks (provider:model), resolved per run;
    `prepare` connects a provider before a call (ModelAccess.prepare)."""

    http: httpx.AsyncClient
    registry: ModelRegistry
    prepare: Callable[[str], Awaitable[bool]]
    model: Callable[[], str | None]
    jev_key: str | None = None
    jev_model: str = "jev-1.16.0"
    jev_url: str = "https://api.typesafe.ai/v1/systemone"
