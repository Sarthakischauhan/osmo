"""A driver's decision for the next step, and the desktop requests that carry it out."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlsplit

from symphony_server.computer_use.screen import Observation

Operation = Literal["click", "type", "key", "scroll", "open", "wait", "done", "blocked"]

# The desktop app types ASCII only, at most this much per request (apps/desktop/src/policy.js).
TYPE_CHUNK = 2000
# Keys the desktop app accepts (policy.js); a chord is 1 to 4 of them.
KEYS = frozenset(
    ["ctrl", "alt", "shift", "command", "enter", "tab", "escape", "backspace", "delete", "space", "up", "down", "left",
     "right", "home", "end", "pageup", "pagedown", *"abcdefghijklmnopqrstuvwxyz0123456789"]
)
LABEL_MAX = 200


@dataclass
class Goal:
    """What the agent hands over: the goal in words, the exact `text` to type when there is some (drivers that cannot
    write, such as Jev, type only this), the `app` to use when the goal names one, and the `url` of a web page to open
    (in the default browser) when the goal is on one."""

    goal: str
    text: str = ""
    app: str = ""
    url: str = ""


@dataclass
class Decision:
    """The next step. `target` is an element id of the look it was decided on; `at` is a point (0..1) for drivers that
    work from a screenshot. `consequential`: it would send, buy, delete or post something."""

    op: Operation
    driver: str = ""
    target: str | None = None
    at: tuple[float, float] | None = None
    text: str = ""
    keys: list[str] = field(default_factory=list)
    amount: int = 0
    app: str = ""
    # `open` with a url opens that web page in the default browser instead of an app.
    url: str = ""
    confidence: float = 1.0
    consequential: bool = False
    note: str = ""

    def describe(self, screen: Observation | None = None) -> str:
        """In words, for the history drivers see and the summary the agent gets."""
        element = screen.element(self.target) if screen is not None and self.target else None
        if self.op == "click":
            return f"clicked {element.name()}" if element else f"clicked at {self.at}" if self.at else "clicked"
        if self.op == "type":
            return f"typed {len(self.text)} characters"
        if self.op == "key":
            return "pressed " + "+".join(self.keys)
        if self.op == "scroll":
            return f"scrolled {'up' if self.amount > 0 else 'down'}"
        if self.op == "open":
            return f"opened {self.url}" if self.url else f"opened {self.app}"
        if self.op == "wait":
            return "waited"
        return f"{self.op}: {self.note}" if self.note else self.op


URL_MAX = 2048


def web_address(url: str) -> bool:
    """Whether the desktop app opens `url`: an http or https page with a host and no credentials (policy.js)."""
    if not url or len(url) > URL_MAX:
        return False
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return parts.scheme in ("http", "https") and bool(parts.hostname) and parts.username is None and parts.password is None


def ascii_text(text: str) -> str:
    """`text` as the desktop app can type it: common typography made ASCII, anything else dropped."""
    swaps = {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " "}
    plain = "".join(swaps.get(char, char) for char in text.replace("\r\n", "\n"))
    return "".join(char for char in plain if char in "\n\t" or 0x20 <= ord(char) <= 0x7E)


def requests_for(decision: Decision, screen: Observation) -> list[dict[str, Any]]:
    """The desktop requests for `decision`, each aimed at the app in front in `screen` (`expect`), so none lands on
    an app that came forward since. Raises ValueError for a decision that cannot be carried out."""
    expect = {"pid": screen.app.pid}
    if decision.op == "click":
        element = screen.element(decision.target) if decision.target else None
        if element is not None:
            x, y = element.center()
            label = element.name()
        elif decision.at is not None:
            x, y = decision.at
            label = decision.note or "the target"
        else:
            raise ValueError(f"no control {decision.target!r} on this screen")
        return [{"action": "click", "x": min(1.0, max(0.0, x)), "y": min(1.0, max(0.0, y)), "label": label[:LABEL_MAX], "expect": expect}]
    if decision.op == "type":
        text = ascii_text(decision.text)
        if not text:
            raise ValueError("nothing to type (the desktop app types ASCII text only)")
        chunks = [text[i : i + TYPE_CHUNK] for i in range(0, len(text), TYPE_CHUNK)]
        return [{"action": "type", "text": chunk, "expect": expect} for chunk in chunks]
    if decision.op == "key":
        keys = [key.lower() for key in decision.keys]
        if not 1 <= len(keys) <= 4 or any(key not in KEYS for key in keys):
            raise ValueError(f"unsupported keys {decision.keys}")
        return [{"action": "key", "keys": keys, "label": "+".join(keys), "expect": expect}]
    if decision.op == "scroll":
        amount = max(-10, min(10, decision.amount or -5))
        return [{"action": "scroll", "amount": amount, "expect": expect}]
    if decision.op == "open" and decision.url:
        if not web_address(decision.url):
            raise ValueError("only http and https pages can be opened")
        return [{"action": "open_url", "url": decision.url, "label": decision.url[:LABEL_MAX]}]
    if decision.op == "open":
        if not decision.app:
            raise ValueError("no app to open")
        return [{"action": "open", "app": decision.app, "label": decision.app}]
    raise ValueError(f"{decision.op} needs no desktop request")
