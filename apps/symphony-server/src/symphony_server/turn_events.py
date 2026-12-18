"""How a harness run's events and a widget tap read on the voice side: typed run event
payloads, the user turn a tap stands for, and the activity label shown while a tool runs."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel

from symphony_server.protocol import WidgetAction
from symphony_server.widgets import HtmlWidget, OptionsWidget, Widget


class TextDeltaPayload(BaseModel):
    delta: str


class ToolStartedPayload(BaseModel):
    tool_name: str
    arguments: dict[str, Any] = {}


class RunFailedPayload(BaseModel):
    message: str = "run failed"


def action_text(action: WidgetAction, widget: Widget) -> str | None:
    """A widget tap, phrased as the user turn it stands in for; None for an html action the widget
    did not declare (the frame's script is model-written, so only declared ids count)."""
    if isinstance(widget, HtmlWidget):
        declared = next((button for button in widget.props.actions or [] if button.id == action.action), None)
        if declared is None:
            return None
        detail = f" -> {action.value}" if action.value else ""
        return f"[Tapped on screen] html widget {action.id}: {declared.label}{detail}"
    picked = action.value or ""
    if isinstance(widget, OptionsWidget):
        for index, choice in enumerate(widget.props.choices):
            if choice.id == picked:
                picked = f"option {index + 1}, {choice.label}"
    detail = f" -> {picked}" if picked else ""
    return (
        f"[Tapped on screen] {widget.type} widget {action.id}: {action.action}{detail}"
    )


def activity_label(name: str, args: Mapping[str, Any]) -> str:
    if name == "computer":
        action = str(args.get("action"))
        target = str(args.get("target") or "").strip()
        if action == "key":
            target = target or "+".join(str(key) for key in args.get("keys") or [])
        elif action == "type" and not target:
            target = f"“{str(args.get('text') or '')[:40]}”"
        label = {"observe": "Looking at your screen", "click": "Clicking", "type": "Typing", "key": "Pressing", "scroll": "Scrolling", "wait": "Waiting for the screen"}.get(action, "Using your computer")
        return f"{label} · {target}" if target and action != "observe" else label
    if name == "screen_draw":
        shown = str(args.get("label") or args.get("title") or "").strip()[:60]
        label = "Pointing" if args.get("kind") == "point" else "Drawing on your screen"
        return f"{label} · {shown}" if shown else label
    if name == "web_search":
        return f"Searching the web · {args.get('query', '')}"
    if name == "browser_open":
        return f"Opening {args.get('url', '')}"
    if name == "browser_read":
        return "Reading the page"
    if name == "browser_click":
        return f"Clicking · {args.get('target', '')}"
    if name == "browser_type":
        return f"Typing · {args.get('target', '')}"
    if name == "browser_scroll":
        return f"Scrolling {args.get('direction', '')}"
    if name == "browser_back":
        return "Going back"
    if name == "browser_forward":
        return "Going forward"
    if name == "browser_press":
        return f"Pressing {args.get('key', '')} · {args.get('target', '')}"
    if name == "browser_select":
        return f"Choosing {args.get('option', '')}"
    if name == "browser_wait":
        return f"Waiting for “{args.get('text', '')}”"
    if name == "vault_search":
        return f"Searching your notes · {args.get('query', '')}"
    if name == "vault_read":
        return f"Reading {args.get('path', '')}"
    if name == "vault_write":
        verb = {"create": "Creating", "replace": "Rewriting", "append": "Adding to"}.get(str(args.get("mode") or "append"), "Writing")
        return f"{verb} {args.get('path', '')}"
    if name == "calendar_events":
        return "Checking your calendar"
    if name == "calendar_add_event":
        return f"Adding {args.get('title', '')} to your calendar"
    if name == "automation_create":
        return f"Scheduling {args.get('title', '')}"
    return f"Running {name}"
