"""Computer use: operating the user's screen toward a goal, fast.

The third layer: voice takes the request, the background agent plans it and hands each on-screen goal here
("open Notes and paste this into a new note"), and this package drives the screen until the goal is done, blocked
or needs the user. It knows nothing of voice, agent runs or the server around it: it talks to a `Desktop` (anything
that answers `request(action)`, such as the desktop app's socket) and decides each step with pluggable `Driver`s.

- `screen`: what the desktop app reports is on screen (the front app's controls, from macOS Accessibility).
- `actions`: a driver's `Decision`, and the desktop request that carries it out.
- `drivers`: who decides the next step. `jev` (TypeSafe's Jev decision model, ~0.25 s a step) picks an action and a
  control from the ones on screen; `model` asks any connected model (core_ai), with a screenshot when the controls
  are not enough. Drivers are tried in order: one that is unsure hands the step to the next. More register with
  `drivers.register`.
- `pilot`: the loop. Look (about 0.1 s, no pixels), decide, act on the app that was in front (the desktop app refuses
  input once another app came forward), wait for the screen to settle, and look again; never act on an old look.
"""

from symphony_server.computer_use.actions import Decision, Goal
from symphony_server.computer_use.drivers import Driver, DriverContext, Unsure, build_drivers, register
from symphony_server.computer_use.pilot import Desktop, Limits, Outcome, Pilot
from symphony_server.computer_use.screen import Element, Observation

__all__ = [
    "Decision",
    "Desktop",
    "Driver",
    "DriverContext",
    "Element",
    "Goal",
    "Limits",
    "Observation",
    "Outcome",
    "Pilot",
    "Unsure",
    "build_drivers",
    "register",
]
