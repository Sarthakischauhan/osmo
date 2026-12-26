"""A driver's decision for the next step, and the desktop requests that carry it out."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlsplit

from osmo_server.computer_use.screen import Element, Observation

Operation = Literal["click", "type", "key", "scroll", "open", "wait", "done", "blocked"]

TYPE_CHUNK = 2000
KEYS = frozenset(
    ["ctrl", "alt", "shift", "command", "enter", "tab", "escape", "backspace", "delete", "space", "up", "down", "left",
     "right", "home", "end", "pageup", "pagedown", *"abcdefghijklmnopqrstuvwxyz0123456789"]
)
LABEL_MAX = 200


@dataclass
class Goal:

    goal: str
    text: str = ""
    app: str = ""
    url: str = ""


@dataclass
class Decision:

    op: Operation
    driver: str = ""
    target: str | None = None
    at: tuple[float, float] | None = None
    text: str = ""
    keys: list[str] = field(default_factory=list)
    amount: int = 0
    app: str = ""
    url: str = ""
    confidence: float = 1.0
    consequential: bool = False
    note: str = ""

    def describe(self, screen: Observation | None = None) -> str:
        element = screen.element(self.target) if screen is not None and self.target else None
        if self.op == "click":
            return f"clicked {element.name()}" if element else f"clicked at {self.at}" if self.at else "clicked"
        if self.op == "type":
            return f"typed {len(self.text)} characters into {element.name()}" if element else f"typed {len(self.text)} characters"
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
    if not url or len(url) > URL_MAX:
        return False
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return parts.scheme in ("http", "https") and bool(parts.hostname) and parts.username is None and parts.password is None


def ascii_text(text: str) -> str:
    swaps = {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " "}
    plain = "".join(swaps.get(char, char) for char in text.replace("\r\n", "\n"))
    return "".join(char for char in plain if char in "\n\t" or 0x20 <= ord(char) <= 0x7E)


def control(screen: Observation, element_id: str) -> dict[str, Any]:
    return {"ref": element_id, "look": screen.look} if screen.look else {}


def click_request(element: Element, screen: Observation, expect: dict[str, Any]) -> dict[str, Any]:
    x, y = element.center()
    return {"action": "click", "x": x, "y": y, "label": element.name()[:LABEL_MAX], "expect": expect} | control(screen, element.id)


def requests_for(decision: Decision, screen: Observation) -> list[dict[str, Any]]:
    expect = {"pid": screen.app.pid}
    if decision.op == "click":
        element = screen.element(decision.target) if decision.target else None
        if element is not None:
            return [click_request(element, screen, expect)]
        if decision.at is not None:
            x, y = decision.at
            label = decision.note or "the target"
            return [{"action": "click", "x": min(1.0, max(0.0, x)), "y": min(1.0, max(0.0, y)), "label": label[:LABEL_MAX], "expect": expect}]
        raise ValueError(f"no control {decision.target!r} on this screen")
    if decision.op == "type":
        text = ascii_text(decision.text)
        if not text:
            raise ValueError("nothing to type (the desktop app types ASCII text only)")
        chunks = [text[i : i + TYPE_CHUNK] for i in range(0, len(text), TYPE_CHUNK)]
        field = screen.element(decision.target) if decision.target else None
        if decision.target and field is None:
            raise ValueError(f"no field {decision.target!r} on this screen")
        into = field or screen.focused()
        named = control(screen, into.id) if into is not None else {}
        first = [click_request(field, screen, expect)] if field is not None and not field.focused else []
        return first + [{"action": "type", "text": chunk, "expect": expect} | named for chunk in chunks]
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
