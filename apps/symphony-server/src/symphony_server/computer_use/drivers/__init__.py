"""Who decides each step: drivers, by name. `build_drivers(["jev", "model"], context)` makes the chain the pilot
tries in order; a driver that cannot run here (Jev without a key) is left out. `register` adds another."""

from __future__ import annotations

import logging
from collections.abc import Callable, Sequence

from symphony_server.computer_use.drivers.base import Driver, DriverContext, Unsure
from symphony_server.computer_use.drivers.jev import JevDriver
from symphony_server.computer_use.drivers.model import ModelDriver

log = logging.getLogger("symphony.computer_use")

Factory = Callable[[DriverContext], Driver]

FACTORIES: dict[str, Factory] = {"jev": JevDriver, "model": ModelDriver}
DEFAULT_DRIVERS = ("jev", "model")


def register(name: str, factory: Factory) -> None:
    """Make a driver available by `name` (OSMO_COMPUTER_DRIVERS). The factory raises ValueError when it cannot run."""
    FACTORIES[name] = factory


def build_drivers(names: Sequence[str], context: DriverContext) -> list[Driver]:
    drivers: list[Driver] = []
    for name in names:
        factory = FACTORIES.get(name)
        if factory is None:
            raise ValueError(f"unknown computer-use driver {name!r}; one of {', '.join(sorted(FACTORIES))}")
        try:
            drivers.append(factory(context))
        except ValueError as exc:
            log.info("computer-use driver %s is off: %s", name, exc)
    return drivers


__all__ = ["DEFAULT_DRIVERS", "Driver", "DriverContext", "Unsure", "build_drivers", "register"]
