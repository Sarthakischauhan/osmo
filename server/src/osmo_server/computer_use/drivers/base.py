"""What a driver is: something that looks at the screen and the goal and decides the next step."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

import httpx
from core_ai import ModelRegistry

from osmo_server.computer_use.actions import Decision, Goal
from osmo_server.computer_use.screen import Observation


class Unsure(RuntimeError):
    pass


class Driver(Protocol):
    name: str

    def wants_image(self, screen: Observation) -> bool:
        ...

    async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        ...


@dataclass
class DriverContext:

    http: httpx.AsyncClient
    registry: ModelRegistry
    prepare: Callable[[str], Awaitable[bool]]
    model: Callable[[], str | None]
    jev_key: str | None = None
    jev_model: str = "jev-1.16.0"
    jev_url: str = "https://api.typesafe.ai/v1/systemone"
