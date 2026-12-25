"""What is on the screen: the desktop app's `observe` answer (apps/desktop/src/screen.py), parsed and checked."""

from __future__ import annotations

import hashlib
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

# The longest list of controls a driver is shown; the desktop app already caps its read at 250.
ELEMENTS_MAX = 250


class Element(BaseModel):
    """One control or piece of text on screen. `rect` is (x, y, width, height) as 0..1 of the primary display."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=16)
    role: str = Field(default="", max_length=40)
    label: str = Field(default="", max_length=200)
    value: str = Field(default="", max_length=200)
    rect: tuple[float, float, float, float]
    enabled: bool = True
    focused: bool = False
    # What else matters about it, in words ("checked", "expanded", "has text", "off screen"): a web page's controls
    # carry their accessibility states here; the desktop app's carry none.
    state: str = Field(default="", max_length=200)

    def center(self) -> tuple[float, float]:
        x, y, w, h = self.rect
        return min(1.0, max(0.0, x + w / 2)), min(1.0, max(0.0, y + h / 2))

    def name(self) -> str:
        """How the user would call it: "the 'New Note' button"."""
        text = self.label or self.value
        kind = self.role.lower() or "control"
        return f"the '{text}' {kind}" if text else f"the {kind}"

    def place(self) -> str:
        """Where it is, in words: "top left", "middle center"."""
        x, y = self.center()
        row = "top" if y < 1 / 3 else "middle" if y < 2 / 3 else "bottom"
        column = "left" if x < 1 / 3 else "center" if x < 2 / 3 else "right"
        return f"{row} {column}"


class App(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = ""
    bundle: str = ""
    pid: int = Field(gt=0)


class Observation(BaseModel):
    """One look at the screen. Element ids are only good for this look."""

    model_config = ConfigDict(extra="ignore")

    app: App
    window: str = ""
    # "app": the desktop app's look at the app in front. "page": a web page in Osmo's own browser (browser/autopilot.py),
    # whose controls come from the page's accessibility tree.
    kind: Literal["app", "page"] = "app"
    # The look these element ids belong to: the desktop app (or the browser) acts on a control by id only within it,
    # through Accessibility, and falls back to the pointer at its rect otherwise.
    look: str = Field(default="", max_length=32)
    # A web page's visible text, cut short (only for `kind="page"`): what the controls alone do not say.
    page: str = Field(default="", max_length=4000)
    elements: list[Element] = Field(default_factory=list, max_length=ELEMENTS_MAX)
    truncated: bool = False
    ms: int = 0
    # A screenshot (base64 JPEG), only when a driver asked for one; never kept past the step.
    image: str | None = None
    # What the screen stream adds (computer_use.stream), when the desktop app streams the screen; None without it.
    # `clip`: up to 3 frames (base64 JPEG), oldest first, showing the last step happen: before, during, now.
    # `moving`: the screen is still changing (loading, animating). `step_changed`: the last step changed the pixels.
    # `pixels_only`: it changed the pixels but no control the desktop app can read (a canvas, a game, a video).
    clip: list[str] = Field(default_factory=list, max_length=3)
    moving: bool | None = None
    step_changed: bool | None = None
    pixels_only: bool = False

    @classmethod
    def parse(cls, value: dict[str, Any]) -> Observation:
        try:
            return cls.model_validate(value)
        except ValidationError as exc:
            raise RuntimeError(f"The desktop app sent an unreadable screen ({exc.error_count()} problems)") from None

    def element(self, element_id: str) -> Element | None:
        return next((element for element in self.elements if element.id == element_id), None)

    def focused(self) -> Element | None:
        return next((element for element in self.elements if element.focused), None)

    def signature(self) -> str:
        """Changes when what is on screen changes: the app, the window, a control or its value."""
        parts = [str(self.app.pid), self.window, self.page] + [f"{e.role}|{e.label}|{e.value}|{e.focused}|{e.state}|{e.rect}" for e in self.elements]
        return hashlib.sha256("\n".join(parts).encode()).hexdigest()

    def lines(self) -> list[str]:
        """The controls as short lines for a model: `e12 Button 'New Note' [top left]`."""
        out = []
        for element in self.elements:
            text = f"'{element.label}'" if element.label else ""
            if element.value:
                text += f" = '{element.value}'"
            flags = "".join([" (focused)" if element.focused else "", " (disabled)" if not element.enabled else ""])
            if element.state:
                flags += f" ({element.state})"
            out.append(f"{element.id} {element.role} {text} [{element.place()}]{flags}".replace("  ", " "))
        return out
