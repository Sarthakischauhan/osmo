"""Scripted sessions where the background agent works in the user's notes and calendar through the real app.

Each trajectory is a voice request handed to run_agent, then the agent model's turns in order. A turn's arguments can
depend on what earlier tools returned (an event id, a note path), the way a real model reads its tool results. Writes
wait for the user's approval in the web app, and the results are checked where the user would see them: the note on
disk, the calendar API and the run's answer.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from conftest import FakeGrok, make_client, xai_key_store
from core_ai import ModelRegistry
from core_ai.providers.base import BaseProvider
from core_ai.types import Message, StreamEvent
from fastapi.testclient import TestClient
from test_agents import start_agent
from test_session import answer

from symphony_server.notes.index import Vault
from symphony_server.settings import DEFAULT_APPROVAL_TOOLS, Settings

ZONE = "America/Los_Angeles"
Results = dict[str, list[dict[str, Any]]]


@dataclass(frozen=True)
class Turn:
    """One agent model turn: a tool call (arguments fixed, or built from earlier tool results) or the final answer."""

    tool: str = ""
    arguments: dict[str, Any] | Callable[[Results], dict[str, Any]] = field(default_factory=dict)
    text: str = ""


def text_of(message: Message) -> str:
    content = message.content
    if isinstance(content, str):
        return content
    return "".join(str(getattr(part, "text", "") or "") for part in content)


class TrajectoryAgent(BaseProvider):
    """The agent's model: plays the turns in order and keeps every tool result it was given, by tool name."""

    def __init__(self, turns: list[Turn]) -> None:
        self.turns = list(turns)
        self.results: Results = {}
        self.offered: set[str] = set()
        self.lock = threading.Lock()

    def read_results(self, messages: list[Message]) -> None:
        names: dict[str, str] = {}
        for message in messages:
            for call in message.tool_calls or []:
                names[str(call.get("id"))] = str(call.get("name") or call.get("function", {}).get("name"))
        results: Results = {}
        for message in messages:
            if message.role == "tool" and message.tool_call_id in names:
                try:
                    parsed = json.loads(text_of(message))
                except json.JSONDecodeError:
                    parsed = {"text": text_of(message)}
                results.setdefault(names[message.tool_call_id], []).append(parsed if isinstance(parsed, dict) else {"value": parsed})
        with self.lock:
            self.results = results

    async def stream(
        self,
        model_name: str,
        messages: list[Message],
        tools: list[dict[str, Any]] = [],  # noqa: B006 - BaseProvider's signature
        max_output_tokens: int | None = None,
        reasoning_effort: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        self.offered = {str(tool.get("name") or tool.get("function", {}).get("name")) for tool in tools}
        self.read_results(messages)
        turn = self.turns.pop(0)
        if turn.tool:
            arguments = turn.arguments(self.results) if callable(turn.arguments) else turn.arguments
            yield StreamEvent(type="toolcall_start", tool_call_id=f"t-{len(self.turns)}", tool_name=turn.tool)
            yield StreamEvent(type="toolcall_delta", delta=json.dumps(arguments))
        else:
            yield StreamEvent(type="text_delta", delta=turn.text)
        yield StreamEvent(type="done")
        await asyncio.sleep(0)


@dataclass
class World:
    client: TestClient
    agent: TrajectoryAgent
    notes: Path


def world(tmp_path: Path, agent: TrajectoryAgent, approval_tools: tuple[str, ...] = DEFAULT_APPROVAL_TOOLS) -> World:
    notes = tmp_path / "notes"
    (notes / "Clients").mkdir(parents=True)
    (notes / "Clients" / "Acme.md").write_text("# Acme\n\nRenewal is due in January. Maya runs procurement.\n\n- [ ] send the new pricing\n")
    registry = ModelRegistry()
    settings = Settings(
        approval_tools=approval_tools, vaults=(Vault("notes", notes),), database_file=tmp_path / "osmo.db", timezone=ZONE,
    )
    client = make_client(settings, secret_store=xai_key_store(), registry=registry)
    registry.register("grok", agent)
    return World(client, agent, notes)


def settle(client: TestClient, run_id: str, approve: Callable[[dict[str, Any]], bool] = lambda _: True, timeout: float = 10) -> tuple[dict[str, Any], list[str]]:
    """Answer the run's approvals as they come and wait for it to end: its final state and the tools it asked about."""
    asked: list[str] = []
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        listed = client.get("/api/runs").json()
        for approval in listed["approvals"]:
            if approval["runId"] == run_id:
                asked.append(approval["tool"])
                ok = client.post(f"/api/approvals/{approval['approvalId']}", json={"approved": approve(approval)})
                assert ok.status_code == 204
        run = next(r for r in listed["runs"] if r["runId"] == run_id)
        if run["status"] in {"completed", "failed", "cancelled"}:
            return run, asked
        time.sleep(0.02)
    raise AssertionError(f"run {run_id} did not finish")


def events_between(client: TestClient, start: str, end: str) -> list[dict[str, Any]]:
    listed: list[dict[str, Any]] = client.get("/api/calendar/events", params={"start": start, "end": end}).json()["occurrences"]
    return listed


PREP = """# Acme renewal prep

**When:** Tuesday 10:00 to 10:45

## Open items
- [ ] Send the new pricing to Maya
- [x] Pull last year's usage

> Renewal is due in January.
"""


def test_the_agent_reads_the_calendar_and_notes_then_writes_a_prep_note(tmp_path: Path, grok: FakeGrok) -> None:
    agent = TrajectoryAgent([
        Turn("calendar_events", {"day": "2030-01-08", "days": 1}),
        Turn("vault_search", {"query": "Acme"}),
        Turn("vault_read", lambda r: {"path": r["vault_search"][0]["results"][0]["path"]}),
        Turn("vault_write", {"path": "Meetings/Acme renewal prep.md", "text": PREP, "mode": "create"}),
        Turn(text="Saved Meetings/Acme renewal prep.md."),
    ])
    w = world(tmp_path, agent)
    with w.client as client, client.websocket_connect("/ws") as ws:
        meeting = client.post("/api/calendar/events", json={"title": "Acme renewal", "start": "2030-01-08T10:00:00-08:00", "end": "2030-01-08T10:45:00-08:00", "timezone": ZONE})
        assert meeting.status_code == 201
        run_id = start_agent(ws, grok, "Write a prep note for my Acme meeting on Tuesday")
        answer(grok, "On it.", "r1-ack")
        run, asked = settle(client, run_id)

    assert {"web_search", "vault_search", "vault_read", "vault_write", "calendar_events", "calendar_add_event", "automation_create"} <= agent.offered
    assert not {"set_voice", "music_play"} & agent.offered
    # It saw the meeting in the calendar and the client note's text.
    [day] = agent.results["calendar_events"]
    assert [(e["title"], e["start"]) for e in day["events"]] == [("Acme renewal", "2030-01-08T10:00:00-08:00")]
    assert agent.results["vault_read"][0]["path"] == "Clients/Acme.md" and "Maya runs procurement" in agent.results["vault_read"][0]["text"]
    # Only the write asked the user, and once approved the note is on disk exactly as the agent wrote it.
    assert asked == ["vault_write"]
    assert agent.results["vault_write"] == [{"written": "Meetings/Acme renewal prep.md", "vault": "notes", "mode": "create"}]
    assert (w.notes / "Meetings" / "Acme renewal prep.md").read_text() == PREP
    assert (run["status"], run["result"]) == ("completed", "Saved Meetings/Acme renewal prep.md.")


def test_the_agent_schedules_an_event_and_a_reminder_on_it(tmp_path: Path, grok: FakeGrok) -> None:
    agent = TrajectoryAgent([
        Turn("calendar_events", {"day": "2030-01-10", "days": 1}),
        Turn("calendar_add_event", {"title": "Dentist", "start": "2030-01-10T15:30", "minutes": 45, "location": "Elm St"}),
        Turn("automation_create", lambda r: {
            "title": "Leave for the dentist", "trigger": "event_start", "eventId": r["calendar_add_event"][0]["added"],
            "offsetMinutes": -20, "action": "notify", "prompt": "Leave for the dentist now",
        }),
        Turn(text="Booked the dentist at 3:30 and a reminder 20 minutes before."),
    ])
    w = world(tmp_path, agent)
    with w.client as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "Put the dentist on Thursday at 3:30 and remind me to leave")
        answer(grok, "On it.", "r1-ack")
        run, asked = settle(client, run_id)
        listed = events_between(client, "2030-01-10T00:00:00-08:00", "2030-01-11T00:00:00-08:00")
        [reminder] = client.get("/api/automations").json()["automations"]

    assert agent.results["calendar_events"][0]["events"] == []
    # Adding an event goes straight in; scheduling the reminder waited for the user.
    assert asked == ["automation_create"]
    assert [(o["title"], o["start"], o["end"]) for o in listed] == [("Dentist", "2030-01-10T15:30:00-08:00", "2030-01-10T16:15:00-08:00")]
    assert (reminder["title"], reminder["trigger"], reminder["offsetMinutes"], reminder["eventId"]) == (
        "Leave for the dentist", "event_start", -20, agent.results["calendar_add_event"][0]["added"],
    )
    assert agent.results["automation_create"][0]["next"] == "2030-01-10T15:10:00-08:00"
    assert run["status"] == "completed"


def test_a_denied_note_write_leaves_the_vault_alone_and_the_agent_says_so(tmp_path: Path, grok: FakeGrok) -> None:
    agent = TrajectoryAgent([
        Turn("vault_write", {"path": "Clients/Acme.md", "text": "Wiped.", "mode": "replace"}),
        Turn(text="You declined, so Acme.md is unchanged."),
    ])
    w = world(tmp_path, agent)
    before = (w.notes / "Clients" / "Acme.md").read_text()
    with w.client as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "Clean up my Acme note")
        answer(grok, "On it.", "r1-ack")
        run, asked = settle(client, run_id, approve=lambda _: False)

    # The agent is told the user declined, and nothing reached the note.
    assert asked == ["vault_write"]
    [declined] = agent.results["vault_write"]
    assert "did not approve vault_write" in declined["text"]
    assert (w.notes / "Clients" / "Acme.md").read_text() == before
    assert run["status"] == "completed"


def test_bad_arguments_come_back_as_errors_the_agent_can_read(tmp_path: Path, grok: FakeGrok) -> None:
    agent = TrajectoryAgent([
        Turn("vault_read", {"path": "../outside.md"}),
        Turn("calendar_add_event", {"title": "Lunch", "start": "not a time"}),
        Turn("automation_create", {"title": "x", "trigger": "event_end", "eventId": "ev-nope", "action": "notify", "prompt": "p"}),
        Turn(text="Could not do it."),
    ])
    w = world(tmp_path, agent, approval_tools=())
    with w.client as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "Try some things")
        answer(grok, "On it.", "r1-ack")
        run, _ = settle(client, run_id)
        assert client.get("/api/automations").json()["automations"] == []

    assert all("error" in agent.results[name][0] for name in ("vault_read", "calendar_add_event", "automation_create"))
    assert not (tmp_path / "outside.md").exists()
    assert run["status"] == "completed"


def test_a_scheduled_agent_task_runs_in_the_background_and_appends_to_a_note(tmp_path: Path, grok: FakeGrok) -> None:
    agent = TrajectoryAgent([
        Turn("calendar_events", {"day": "2030-01-08", "days": 7}),
        Turn("vault_write", lambda r: {
            "path": "Weekly/2030-01-08.md", "mode": "append",
            "text": "## This week\n" + "".join(f"- {e['title']}\n" for e in r["calendar_events"][0]["events"]),
        }),
        Turn(text="Wrote Weekly/2030-01-08.md."),
    ])
    w = world(tmp_path, agent)
    with w.client as client:
        for title, day in (("Acme renewal", "08"), ("Dentist", "10")):
            client.post("/api/calendar/events", json={"title": title, "start": f"2030-01-{day}T10:00:00-08:00", "end": f"2030-01-{day}T11:00:00-08:00", "timezone": ZONE})
        made = client.post("/api/automations", json={
            "title": "Weekly plan", "trigger": "time", "at": "2030-01-08T07:00:00-08:00", "timezone": ZONE,
            "action": "agent_task", "prompt": "List this week's events in my weekly note.",
        }).json()
        ran = client.post(f"/api/automations/{made['id']}/run").json()
        assert ran["status"] == "started"
        run, asked = settle(client, ran["runId"])
        for _ in range(200):
            links = client.get("/api/automations/tasks").json()["links"]
            if links and links[0]["status"] != "started":
                break
            time.sleep(0.02)

    assert asked == ["vault_write"]
    assert (w.notes / "Weekly" / "2030-01-08.md").read_text() == "## This week\n- Acme renewal\n- Dentist\n"
    assert run["status"] == "completed" and links[0]["status"] == "ok"


@pytest.mark.parametrize("tool", ["vault_write", "automation_create"])
def test_writes_need_approval_by_default(tool: str) -> None:
    assert tool in DEFAULT_APPROVAL_TOOLS
