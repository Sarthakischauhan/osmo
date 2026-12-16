"""OSMO_TOOLS categories, the voice/agent tool split and web_search over Exa."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from core_ai import ModelRegistry
from core_harness import EventSink

from symphony_server.app import osmo_tools
from symphony_server.browser.sessions import BrowserSessions
from symphony_server.browser.tools import BROWSER_TOOL_NAMES
from symphony_server.calendar.scheduler import Scheduler
from symphony_server.calendar.store import CalendarStore
from symphony_server.credentials import FileSecretStore
from symphony_server.music.library import LocalLibrary
from symphony_server.music.spotify import SpotifyAccount
from symphony_server.music.tools import MUSIC_TOOL_NAMES, MusicNow, music_tools
from symphony_server.notes.index import VaultIndex
from symphony_server.providers import CredentialStore, ModelAccess
from symphony_server.settings import Settings, tool_categories
from symphony_server.web_search import EXA_MCP_URL, WebSearchTool
from symphony_server.widgets import WidgetBoard


def tool_names(categories: str | None) -> set[str]:
    access = ModelAccess(ModelRegistry(), CredentialStore(FileSecretStore(None)))
    settings = Settings(tool_categories=tool_categories(categories))
    board = WidgetBoard()
    calendar = CalendarStore(None)
    client = httpx.AsyncClient()
    music = music_tools(LocalLibrary(()), SpotifyAccount(None, access.credentials, client), MusicNow())
    tools = osmo_tools(settings, client, access, board, BrowserSessions(None, board), VaultIndex(()), calendar, Scheduler(calendar, VaultIndex(()), "UTC"), music)
    return {tool.name for tool in tools}


def test_osmo_tools_follows_the_enabled_categories() -> None:
    osmo = {"render_widget", "update_widget", "set_voice"}
    assert tool_names(None) == osmo | {"web_search", "vault_search", "vault_read", "vault_write", "calendar_events", "calendar_add_event", "automation_create"} | MUSIC_TOOL_NAMES
    assert tool_names("music") == MUSIC_TOOL_NAMES == {"music_play", "music_control", "music_status"}
    assert tool_names("calendar") == {"calendar_events", "calendar_add_event", "automation_create"}
    assert tool_names("vault") == {"vault_search", "vault_read", "vault_write"}
    assert tool_names("desktop") == {"computer"}
    assert tool_names("browser") == BROWSER_TOOL_NAMES
    assert {"browser_back", "browser_forward", "browser_press", "browser_select", "browser_wait", "browser_click"} <= BROWSER_TOOL_NAMES
    assert tool_names("osmo") == osmo
    assert tool_names("search, osmo") == {"web_search"} | osmo



def test_the_voice_model_does_quick_things_and_the_agent_long_ones() -> None:
    from symphony_server.app import AGENT_TOOLS, VOICE_TOOLS

    notes_and_calendar = {"vault_search", "vault_read", "vault_write", "calendar_events", "calendar_add_event", "automation_create"}
    # Notes and the calendar are on both sides; search, music and the voice are the voice model's;
    # the computer, widgets and the browser are the agent's.
    assert VOICE_TOOLS & AGENT_TOOLS == notes_and_calendar
    assert AGENT_TOOLS == {"computer", "render_widget", "update_widget"} | BROWSER_TOOL_NAMES | notes_and_calendar
    assert {"web_search", "set_voice"} | MUSIC_TOOL_NAMES | notes_and_calendar <= VOICE_TOOLS
    assert not ({"web_search", "set_voice"} | MUSIC_TOOL_NAMES) & AGENT_TOOLS


def test_the_agent_asks_before_writing_notes_or_scheduling() -> None:
    from symphony_server.app import AGENT_INSTRUCTIONS
    from symphony_server.settings import DEFAULT_APPROVAL_TOOLS
    from symphony_server.turn_events import activity_label

    # A run's ApprovalAddon holds the same tools a voice turn does, so the agent's writes still wait for the user.
    assert {"vault_write", "automation_create"} <= set(DEFAULT_APPROVAL_TOOLS)
    assert "cannot use web search" in AGENT_INSTRUCTIONS and "notes or their calendar" not in AGENT_INSTRUCTIONS
    assert "vault_write" in AGENT_INSTRUCTIONS and "calendar_add_event" in AGENT_INSTRUCTIONS
    assert activity_label("calendar_events", {}) == "Checking your calendar"
    assert activity_label("calendar_add_event", {"title": "Dentist"}) == "Adding Dentist to your calendar"
    assert activity_label("automation_create", {"title": "Weekly notes"}) == "Scheduling Weekly notes"


def test_unknown_categories_are_refused() -> None:
    with pytest.raises(ValueError, match="unknown category 'maps'"):
        tool_categories("maps")


def test_web_search_calls_exa_and_returns_its_text() -> None:
    def exa(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == EXA_MCP_URL and request.headers["x-api-key"] == "exa-key"
        assert request.headers["content-type"] == "application/json"
        call = json.loads(request.content)
        assert call["params"]["arguments"]["query"] == "osmo"
        reply = {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "Title: Osmo\nURL: https://x"}]}}
        return httpx.Response(200, text=f"event: message\ndata: {json.dumps(reply)}\n\n")

    tool = WebSearchTool(httpx.AsyncClient(transport=httpx.MockTransport(exa)), "exa-key")
    assert asyncio.run(tool.execute(sink=EventSink(), args={"query": "osmo"})) == "Title: Osmo\nURL: https://x"
