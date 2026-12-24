"""The fast driver: TypeSafe's Jev, a decision model ("System One"). One call a step (about 0.25 s, input tokens only):
it picks the next operation and the control to act on from the ones on screen, and says whether the step would be
hard to undo. With the screen stream on, its state also says what the video saw: whether the screen is still changing
and whether the last step changed it. On a web page (browser_do) its state carries the page's text too. It never
writes text: it types only the text the agent handed over (into the field it names, in one step, or the focused one),
and opens only the app or page the goal named; it is offered only the operations the goal allows.
Unsure answers go to the next driver.

API: POST https://api.typesafe.ai/v1/systemone, `Authorization: Bearer <TYPESAFE_API_KEY>`, body
{model, state, questions}; a `choice` question returns {choice, confidence, probabilities}, a `noul` one {noul}.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

import httpx

from symphony_server.computer_use.actions import Decision, Goal
from symphony_server.computer_use.drivers.base import DriverContext, Unsure
from symphony_server.computer_use.screen import Observation

log = logging.getLogger("symphony.computer_use.jev")

TIMEOUT_S = 10.0
# The choice question takes at most 255 options; one is "none".
TARGETS_MAX = 254
HISTORY_MAX = 8
# How much of a web page's text Jev's state carries.
PAGE_TEXT_MAX = 1500
# How sure an answer must be to act on it (the probability of the chosen option, and the answer's confidence).
ACT_PROBABILITY, ACT_CONFIDENCE = 0.55, 0.35
DONE_PROBABILITY = 0.9
TARGET_PROBABILITY = 0.5
CONSEQUENTIAL = 0.5

# The operations Jev chooses among, and what each does on the desktop.
OPERATIONS: dict[str, str] = {
    "click": "Click the control chosen in `target`.",
    "type_text": "Type `text_to_type` into a text field: the one chosen in `target`, or the focused one. Only when text_to_type is given and that text is not in the field yet.",
    "press_enter": "Press Return: submit, confirm, or start a new line.",
    "press_escape": "Press Escape: close a menu, dialog or search.",
    "press_tab": "Press Tab: move to the next field.",
    "new_item": "Press Command+N: a new note, document, message or window in the app in front.",
    "select_all": "Press Command+A: select everything in the focused field.",
    "scroll_down": "Scroll down to reveal more of the window.",
    "scroll_up": "Scroll up.",
    "open_app": "Open `app_to_open`. Only when it is given and is not already the app in front.",
    "open_url": "Open `url_to_open` in the browser. Only when it is given and that page is not on screen yet.",
    "wait": "Wait: the screen is still loading or changing (screen_still_changing says so when it is known).",
    "done": "The goal is fully achieved on the screen right now.",
    "blocked": "The goal cannot be reached from here (the needed control is missing, an error shows, or the user must act).",
}
# Roles of the fields typing can go into: the desktop app's (macOS Accessibility) and a web page's (ARIA).
TEXT_ROLES = frozenset({"textfield", "textarea", "searchfield", "combobox", "textbox", "searchbox", "spinbutton"})
KEY_OPERATIONS: dict[str, list[str]] = {
    "press_enter": ["enter"],
    "press_escape": ["escape"],
    "press_tab": ["tab"],
    "new_item": ["command", "n"],
    "select_all": ["command", "a"],
}


class JevDriver:
    name = "jev"

    def __init__(self, context: DriverContext) -> None:
        if not context.jev_key:
            raise ValueError("Jev needs TYPESAFE_API_KEY")
        self.context = context

    def wants_image(self, screen: Observation) -> bool:
        del screen
        return False

    async def decide(self, goal: Goal, screen: Observation, history: Sequence[str]) -> Decision:
        if not screen.elements:
            raise Unsure("no controls on screen to choose from")
        targets = [element for element in screen.elements if element.enabled][:TARGETS_MAX]
        answers = await self.ask(self.state(goal, screen, history), self.questions(targets, operations(goal, screen)))
        operation, probability, confidence = choice(answers, "next")
        threshold = DONE_PROBABILITY if operation == "done" else ACT_PROBABILITY
        if probability < threshold or confidence < ACT_CONFIDENCE:
            raise Unsure(f"Jev is not sure about {operation} ({probability:.2f})")
        consequential = noul(answers, "consequential") >= CONSEQUENTIAL
        decision = Decision(op="done", driver=self.name, confidence=probability, consequential=consequential)
        if operation == "click":
            target, target_probability, _ = choice(answers, "target")
            if target == "none" or target_probability < TARGET_PROBABILITY or screen.element(target) is None:
                raise Unsure("Jev is not sure which control to click")
            decision.op, decision.target = "click", target
        elif operation == "type_text":
            if not goal.text:
                raise Unsure("there is no text to type, and Jev does not write")
            decision.op, decision.text = "type", goal.text
            # Into the field Jev names, in one step (no click first), when it is sure which; else the focused one.
            decision.target = text_target(answers, screen)
        elif operation in KEY_OPERATIONS:
            decision.op, decision.keys = "key", KEY_OPERATIONS[operation]
        elif operation in ("scroll_down", "scroll_up"):
            decision.op, decision.amount = "scroll", -5 if operation == "scroll_down" else 5
        elif operation == "open_app":
            if not goal.app:
                raise Unsure("no app was named to open")
            decision.op, decision.app = "open", goal.app
        elif operation == "open_url":
            if not goal.url:
                raise Unsure("no page was named to open")
            decision.op, decision.url = "open", goal.url
        elif operation in ("wait", "done", "blocked"):
            decision.op = operation  # type: ignore[assignment]
            if operation == "blocked":
                decision.note = "Jev sees no way forward on this screen"
        else:
            raise Unsure(f"Jev chose an unknown operation {operation!r}")
        return decision

    def state(self, goal: Goal, screen: Observation, history: Sequence[str]) -> dict[str, Any]:
        focused = screen.focused()
        return {
            "goal": goal.goal,
            # Jev only needs to know there is text and what it starts with; it never sees all of it.
            "text_to_type": (goal.text[:200] + ("…" if len(goal.text) > 200 else "")) if goal.text else None,
            "app_to_open": goal.app or None,
            "url_to_open": goal.url or None,
            "app_in_front": screen.app.name,
            "window": screen.window,
            "focused_control": focused.id if focused else None,
            "controls": screen.lines(),
            "done_so_far": list(history)[-HISTORY_MAX:],
        } | video(screen) | page(screen)

    @staticmethod
    def questions(targets: Sequence[Any], allowed: dict[str, str] | None = None) -> dict[str, Any]:
        criteria: dict[str, str | None] = {}
        for element in targets:
            criteria[element.id] = f"{element.role} '{element.label or element.value}' at {element.place()}" + (f" ({element.state})" if element.state else "")
        criteria["none"] = "No control on screen fits."
        return {
            "next": {"type": "choice", "instructions": "Choose the single next operation that moves the goal forward on this screen.", "criteria": allowed or OPERATIONS},
            "target": {
                "type": "choice",
                "instructions": "If the next operation is a click, which control to click. If it is typing, which text field to type into.",
                "criteria": criteria,
            },
            "consequential": {
                "type": "noul",
                "instructions": "Would the next operation send, post, buy, pay, delete, or otherwise do something that cannot be undone?",
            },
        }

    async def ask(self, state: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        body = {"model": self.context.jev_model, "state": state, "questions": questions}
        headers = {"Authorization": f"Bearer {self.context.jev_key}"}
        try:
            response = await self.context.http.post(self.context.jev_url, json=body, headers=headers, timeout=TIMEOUT_S)
        except httpx.HTTPError as exc:
            raise Unsure(f"Jev could not be reached ({type(exc).__name__})") from None
        if response.status_code == 401:
            raise Unsure("TypeSafe rejected the API key (TYPESAFE_API_KEY)")
        if response.status_code != 200:
            log.warning("Jev answered HTTP %d: %s", response.status_code, response.text[:200])
            raise Unsure(f"Jev answered HTTP {response.status_code}")
        answers = response.json().get("answers")
        if not isinstance(answers, dict):
            raise Unsure("Jev's answer had no answers")
        return answers


def operations(goal: Goal, screen: Observation) -> dict[str, str]:
    """The operations that can be done for this goal on this screen: no typing without text to type, no opening an app
    or a page that was not named, and no new-item shortcut on a web page. Fewer options, fewer dead ends: an operation
    Jev picks that cannot be done would end the run."""
    left_out: set[str] = set()
    if not goal.text:
        left_out.add("type_text")
    if not goal.app or screen.kind == "page":
        left_out.add("open_app")
    if not goal.url:
        left_out.add("open_url")
    if screen.kind == "page":
        left_out.add("new_item")
    return {name: text for name, text in OPERATIONS.items() if name not in left_out}


def text_target(answers: dict[str, Any], screen: Observation) -> str | None:
    """The text field Jev chose to type into, when it is sure and the control is one; None means the focused field."""
    try:
        target, probability, _ = choice(answers, "target")
    except Unsure:
        return None
    element = screen.element(target) if target != "none" else None
    if element is None or probability < TARGET_PROBABILITY or element.role.lower() not in TEXT_ROLES or element.focused:
        return None
    return element.id


def page(screen: Observation) -> dict[str, Any]:
    """For a web page: that it is one, and its visible text (what the controls do not say: a result, an error)."""
    if screen.kind != "page":
        return {}
    return {"on_web_page": True, "page_text": screen.page[:PAGE_TEXT_MAX]}


def video(screen: Observation) -> dict[str, Any]:
    """What the screen stream saw, for Jev's state, when there is a stream: the screen is still moving (wait), the
    last step changed nothing (try something else), or it changed only pixels no control shows (a canvas)."""
    facts: dict[str, Any] = {}
    if screen.moving is not None:
        facts["screen_still_changing"] = screen.moving
    if screen.step_changed is not None:
        facts["last_step_changed_screen"] = screen.step_changed
        if screen.pixels_only:
            facts["last_step_changed_only_pixels"] = True
    return facts


def choice(answers: dict[str, Any], name: str) -> tuple[str, float, float]:
    """A choice answer: the chosen option, its probability and the answer's confidence."""
    answer = answers.get(name)
    if not isinstance(answer, dict) or not isinstance(answer.get("choice"), str):
        raise Unsure(f"Jev did not answer {name}")
    picked: str = answer["choice"]
    raw = answer.get("probabilities")
    probabilities: dict[str, Any] = raw if isinstance(raw, dict) else {}
    confidence = answer.get("confidence")
    confidence = float(confidence) if isinstance(confidence, (int, float)) else 0.0
    probability = probabilities.get(picked)
    return picked, float(probability) if isinstance(probability, (int, float)) else confidence, confidence


def noul(answers: dict[str, Any], name: str) -> float:
    answer = answers.get(name)
    value = answer.get("noul") if isinstance(answer, dict) else None
    # Unknown counts as consequential: asking the user once too often is the safe side.
    return float(value) if isinstance(value, (int, float)) else 1.0
