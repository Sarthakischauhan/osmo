"""How a harness run's events and a widget tap read on the voice side: typed run event
payloads, the user turn a tap stands for, and the activity label shown while a tool runs."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit

from pydantic import BaseModel

from osmo_server.protocol import WidgetAction
from osmo_server.widgets import HtmlWidget, OptionsWidget, Widget


class ToolStartedPayload(BaseModel):
    tool_name: str
    arguments: dict[str, Any] = {}


class RunFailedPayload(BaseModel):
    message: str = "run failed"


def picked_label(action: WidgetAction, widget: Widget) -> str:
    if isinstance(widget, OptionsWidget):
        return next((choice.label for choice in widget.props.choices if choice.id == action.value), action.value or action.action)
    if isinstance(widget, HtmlWidget):
        declared = next((button.label for button in widget.props.actions or [] if button.id == action.action), action.action)
        return f"{declared}: {action.value}" if action.value else declared
    return action.value or action.action


def action_text(action: WidgetAction, widget: Widget) -> str | None:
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
        if args.get("to_text"):
            return f"Scrolling to “{args.get('to_text', '')}”"
        return f"Scrolling {args.get('direction', 'down')}"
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
    if name == "ask_user":
        return f"Asking you: {args.get('question', '')}"
    if name == "request_secret":
        return f"Asking you for {args.get('what', 'a secret')}"
    if name == "browser_fill_secret":
        return f"Filling in what you gave · {args.get('target', '')}"
    if name == "update_plan":
        return "Planning the steps"
    if name == "browser_do":
        return f"Working on the page · {args.get('goal', '')}"
    if name == "browser_find":
        return f"Looking for “{args.get('query', '')}”"
    if name == "browser_hover":
        return f"Pointing at {args.get('target', '')}"
    if name == "browser_tabs":
        tab_action = str(args.get("action", "list"))
        if tab_action == "open":
            return f"Opening {args.get('url', '')} in a new tab"
        return {"switch": f"Switching to tab {args.get('tab', '')}", "close": f"Closing tab {args.get('tab', '')}"}.get(tab_action, "Checking the tabs")
    if name == "browser_dialog":
        return f"{'Accepting' if args.get('accept') else 'Dismissing'} the page's dialog · {args.get('target', '')}"
    if name == "browser_screenshot":
        return "Looking at the page"
    if name == "browser_handoff":
        return {"bot_check": "Waiting for you to get past the site's check", "sign_in": "Waiting for you to sign in"}.get(
            str(args.get("reason", "")), "Waiting for you in the browser"
        )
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
    if name == "github_read":
        return f"Checking GitHub · {args.get('repo', '')}".rstrip(" ·")
    if name == "github_write":
        verb = {"create_pull": "Opening a pull request", "create_issue": "Opening an issue", "comment": "Commenting"}.get(str(args.get("action")), "Writing on GitHub")
        return f"{verb} · {args.get('repo', '')}".rstrip(" ·")
    if name == "run_agent":
        return "Sketching it" if args.get("mode") == "draw" else "Getting started"
    if name == "open_on_screen":
        url = str(args.get("url") or "")
        return f"Opening {urlsplit(url).hostname or url}" if url else f"Opening {args.get('app', '')}"
    if name in ("message_agent", "answer_agent"):
        return "Passing that on"
    if name == "agent_status":
        return "Checking how it is going"
    if name == "cancel_agent":
        return "Stopping that"
    return f"Running {name}"
