"""The voice hand-off: natural words, a quick way onto the screen, only the current ask, and what each call costs.

- The voice model is never told to announce an agent, a task or background work.
- `open_on_screen` opens a page or an app with one desktop request, with no run and no model call.
- A computer run starts on the pilot (no run model call before or after) and hands over to a harness run only when the
  pilot stops short; a goal with a page opens it first, with no decision.
- A new voice session hears only the thread's recent turns, and a new run only recent runs (a computer run none).
- Model calls computer use makes on its own are priced, logged and tallied with their run; a run's total is logged.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, cast

import pytest
from core_ai.types import StreamEvent
from core_ai.voice import ToolCall
from test_agent_phases import Observer
from test_computer_use import NOTES, Clock, FakeDesktop, Scripted, screen

from osmo_server import observability
from osmo_server.agent.computer import Desktops
from osmo_server.agent.link import RUN_ID, RUN_THREAD
from osmo_server.agent.runs import SAY_STARTED, AgentDesk, AgentRuns, OpenOnScreenTool, RunAgentTool
from osmo_server.browser.sessions import BrowserSessions
from osmo_server.computer_use import Decision, Goal, Limits, Pilot
from osmo_server.computer_use.actions import requests_for, web_address
from osmo_server.computer_use.screen import Observation
from osmo_server.observability import CallUsage
from osmo_server.settings import DEFAULT_INSTRUCTIONS
from osmo_server.storage import AgentRunRecord, MessageRecord, SQLiteStorage, UsageRecord
from osmo_server.turn_events import activity_label
from osmo_server.voice.bridge import REPLAY_MAX, REPLAY_WINDOW_S, recent_messages
from osmo_server.voice.turns import announced
from osmo_server.widgets import WidgetBoard

# ------------------------------------------------------------------ wording


def test_the_voice_model_is_never_told_to_announce_an_agent() -> None:
    lowered = DEFAULT_INSTRUCTIONS.lower()
    assert "background agent" not in lowered
    assert "never mention agents" in lowered
    assert "the agent" not in lowered.split("# notes")[0]
    assert "agent" not in SAY_STARTED.replace("agents", "").lower() or "Do not mention agents" in SAY_STARTED
    assert "background" not in RunAgentTool(AgentDesk(cast(Any, None))).description.replace("in the background", "").lower()


def test_hand_offs_read_as_osmo_getting_on_with_it() -> None:
    assert activity_label("run_agent", {"task": "x"}) == "Getting started"
    assert activity_label("run_agent", {"task": "x", "mode": "draw"}) == "Sketching it"
    assert activity_label("open_on_screen", {"url": "https://www.youtube.com/results?search_query=doomsday"}) == "Opening www.youtube.com"
    assert activity_label("open_on_screen", {"app": "Spotify"}) == "Opening Spotify"
    assert activity_label("message_agent", {}) == "Passing that on"


def test_the_voice_model_decides_by_itself_when_to_draw_and_when_not_to() -> None:
    showing = DEFAULT_INSTRUCTIONS.split("# Showing, not only telling")[1].split("# Notes")[0]
    assert "do not wait to be asked" in showing and "mode draw" in showing
    assert "whether or not they said" in showing and "explain true" in showing
    assert "Do not draw for a plain fact" in showing and "stop drawing for the rest of the conversation" in showing
    assert not announced(ToolCall(call_id="c", name="run_agent", arguments=json.dumps({"task": "x", "mode": "draw"})))
    assert announced(ToolCall(call_id="c", name="run_agent", arguments=json.dumps({"task": "x"})))


# ------------------------------------------------------------------ open_on_screen


class Desk:
    """A thread's desktop with computer support on: records what it was asked."""

    def __init__(self) -> None:
        self.enabled = True
        self.sent: list[dict[str, Any]] = []

    async def request(self, action: dict[str, Any]) -> dict[str, Any]:
        self.sent.append(action)
        return {"ok": True}


def runs_on(desktop: Any | None, pilot: Pilot | None = None) -> AgentRuns:
    desktops = Desktops()
    if desktop is not None:
        desktops.attach("t1", desktop)
    return AgentRuns(cast(Any, None), SQLiteStorage(None), cast(Any, None), cast(Any, None), "grok:test", BrowserSessions(None, WidgetBoard()), desktops=desktops, pilot=pilot)


async def test_open_on_screen_opens_a_page_with_one_desktop_request() -> None:
    desktop = Desk()
    tool = OpenOnScreenTool(AgentDesk(runs_on(desktop), "t1"))
    url = "https://www.youtube.com/results?search_query=doomsday+trailer"
    answer = json.loads(await tool.execute(sink=cast(Any, None), args={"url": url}))
    assert answer["opened"] == url
    assert desktop.sent == [{"action": "open_url", "url": url, "label": url}]
    json.loads(await tool.execute(sink=cast(Any, None), args={"app": "Spotify"}))
    assert desktop.sent[-1] == {"action": "open", "app": "Spotify", "label": "Spotify"}


@pytest.mark.parametrize("args", [{"url": "file:///etc/passwd"}, {"url": "javascript:alert(1)"}, {"app": "../../bin/sh"}, {}])
async def test_open_on_screen_refuses_what_is_not_a_page_or_an_app(args: dict[str, Any]) -> None:
    desktop = Desk()
    answer = json.loads(await OpenOnScreenTool(AgentDesk(runs_on(desktop), "t1")).execute(sink=cast(Any, None), args=args))
    assert "error" in answer
    assert desktop.sent == []


async def test_open_on_screen_needs_computer_support_and_a_free_screen() -> None:
    off = json.loads(await OpenOnScreenTool(AgentDesk(runs_on(None), "t1")).execute(sink=cast(Any, None), args={"app": "Notes"}))
    assert "Computer support is off" in off["error"]
    desktop = Desk()
    runs = runs_on(desktop)
    runs.runs["r1"] = AgentRunRecord(runId="r1", threadId="t1", task="x", status="running", createdAt=1, updatedAt=1)
    runs.desktops.claim("r1")
    busy = json.loads(await OpenOnScreenTool(AgentDesk(runs, "t1")).execute(sink=cast(Any, None), args={"app": "Notes"}))
    assert "using the screen" in busy["error"]
    assert desktop.sent == []


def test_only_plain_web_pages_open() -> None:
    assert web_address("https://example.com/a?b=c")
    assert web_address("http://example.com")
    for url in ("", "file:///x", "https://user:pw@example.com", "ftp://example.com", "https://", "x" * 3000):
        assert not web_address(url)
    with pytest.raises(ValueError):
        requests_for(Decision(op="open", url="file:///etc/passwd"), Observation.parse(NOTES))


# ------------------------------------------------------------------ the pilot


async def test_a_goal_with_a_page_opens_it_first_without_a_decision() -> None:
    clock = Clock()
    desktop = FakeDesktop(screen("Finder", 5))
    url = "https://www.youtube.com/results?search_query=doomsday+trailer"

    def react(action: dict[str, Any], desk: FakeDesktop) -> None:
        if action["action"] == "open_url":
            desk.current = screen("Safari", 777, window="doomsday trailer - YouTube")

    desktop.react = react
    driver = Scripted("jev", [Decision(op="done", driver="jev")])
    pilot = Pilot([driver], Limits(), clock=clock, sleep=clock.sleep, review_s=0)
    outcome = await pilot.run(desktop, Goal(goal="take me to the doomsday trailer", url=url))
    assert outcome.status == "done"
    assert desktop.acts() == [{"action": "open_url", "url": url, "label": url}]
    # One decision, made on the page once it was open.
    assert len(driver.seen) == 1 and driver.seen[0][0].app.name == "Safari"
    assert outcome.steps[0].did == f"opened {url}"


async def test_a_goal_with_an_app_brings_it_forward_first_unless_it_is_in_front() -> None:
    clock = Clock()
    desktop = FakeDesktop(screen("Finder", 5))
    pilot = Pilot([Scripted("jev", [Decision(op="done", driver="jev")])], Limits(), clock=clock, sleep=clock.sleep, review_s=0)
    await pilot.run(desktop, Goal(goal="open notes", app="Notes"))
    assert desktop.acts() == [{"action": "open", "app": "Notes", "label": "Notes"}]
    in_front = FakeDesktop(NOTES)
    pilot = Pilot([Scripted("jev", [Decision(op="done", driver="jev")])], Limits(), clock=clock, sleep=clock.sleep, review_s=0)
    await pilot.run(in_front, Goal(goal="open notes", app="notes"))
    assert in_front.acts() == []


class Desktop(FakeDesktop):
    enabled = True


def fast_pilot(decisions: list[Decision]) -> Pilot:
    clock = Clock()
    return Pilot([Scripted("jev", list(decisions))], Limits(), clock=clock, sleep=clock.sleep, review_s=0)


class Backend:
    """A harness run backend that records what it was given and ends each run at once."""

    def __init__(self) -> None:
        self.submitted: list[Any] = []

    async def submit(self, submission: Any) -> Any:
        self.submitted.append(submission)
        return type("State", (), {"run_id": f"h{len(self.submitted)}"})()

    async def events(self, run_id: str, after: int = 0) -> Any:
        from core_harness import ControlPlaneEvent

        yield 1, ControlPlaneEvent(event_type="run_completed", run_id=run_id, payload={"output_text": "Opened it with a closer look."})


class Access:
    tokens: dict[str, str] = {}
    signed_out: set[str] = set()

    async def prepare(self, provider: str, *, voice: bool = False) -> bool:
        return True


def runs_with(pilot: Pilot, desktop: Any) -> tuple[AgentRuns, Observer, Backend]:
    runs = runs_on(desktop, pilot)
    backend = Backend()
    runs.backend = cast(Any, backend)
    runs.access = cast(Any, Access())
    observer = Observer()
    runs.observe("t1", observer)
    return runs, observer, backend


async def settle(runs: AgentRuns, run_id: str) -> AgentRunRecord:
    for _ in range(200):
        if runs.runs[run_id].status not in ("running", "waiting_approval"):
            return runs.runs[run_id]
        await asyncio.sleep(0.01)
    raise AssertionError("the run did not end")


async def test_a_computer_run_on_the_pilot_needs_no_run_model() -> None:
    desktop = Desktop(NOTES)
    runs, observer, backend = runs_with(fast_pilot([Decision(op="done", driver="jev", note="Notes is open")]), desktop)
    started = await runs.start("t1", "open Notes", "computer", Goal(goal="open Notes", app="Notes"))
    assert isinstance(started, AgentRunRecord)
    done = await settle(runs, started.runId)
    assert done.status == "completed"
    assert backend.submitted == []
    assert "Notes is open" in (done.result or "")
    assert observer.told[-1].tag == "interrupt" and observer.told[-1].text.startswith(f"[agent {started.runId}] done:")
    # The screen is free again.
    assert runs.desktops.holder is None


async def test_a_pilot_that_stops_short_hands_over_to_a_computer_run_told_what_it_did() -> None:
    desktop = Desktop(NOTES)
    runs, _, backend = runs_with(fast_pilot([Decision(op="blocked", driver="jev", note="no such button")]), desktop)
    started = await runs.start("t1", "press the purple button", "computer", Goal(goal="press the purple button"))
    assert isinstance(started, AgentRunRecord)
    done = await settle(runs, started.runId)
    assert done.status == "completed" and done.result == "Opened it with a closer look."
    assert len(backend.submitted) == 1
    message = backend.submitted[0].request.message
    assert message.startswith("press the purple button")
    assert "A quick first try on the screen stopped" in message and '"blocked"' in message
    assert backend.submitted[0].context.metadata["mode"] == "computer"


async def test_cancelling_a_run_on_the_pilot_stops_it() -> None:
    gate = asyncio.Event()

    class Waiting(Desktop):
        async def request(self, action: dict[str, Any]) -> dict[str, Any]:
            await gate.wait()
            return await super().request(action)

    runs, observer, backend = runs_with(fast_pilot([Decision(op="done", driver="jev")]), Waiting(NOTES))
    started = await runs.start("t1", "open Notes", "computer", Goal(goal="open Notes"))
    assert isinstance(started, AgentRunRecord)
    await asyncio.sleep(0.01)
    cancelled = await runs.cancel(started.runId)
    assert cancelled is not None and cancelled.status == "cancelled"
    assert backend.submitted == []
    assert runs.desktops.holder is None


# ------------------------------------------------------------------ only the current ask


def message(id: int, at: float, text: str, role: str = "user") -> MessageRecord:
    return MessageRecord(id=id, threadId="t1", role=cast(Any, role), text=text, createdAt=at)


def test_a_new_voice_session_hears_only_the_recent_turns() -> None:
    now = 10_000_000.0
    week_ago = now - 7 * 86_400
    old = [message(1, week_ago, "take me to the doomsday trailer"), message(2, week_ago + 5, "[agent a] done: The trailer is on screen.", "agent")]
    new = [message(3, now - 60, "can you check my calendar"), message(4, now - 55, "Sure.", "assistant")]
    assert [m.id for m in recent_messages(old + new, now)] == [3, 4]
    many = [message(i, now - REPLAY_WINDOW_S + i, f"m{i}") for i in range(1, REPLAY_MAX + 20)]
    kept = recent_messages(many, now)
    assert len(kept) == REPLAY_MAX and kept[-1].id == many[-1].id


def test_a_new_run_is_told_only_recent_runs_and_a_computer_run_none() -> None:
    runs = runs_on(None)
    now = time.time()
    thread = runs.storage.create_thread().id
    runs.storage.save_run(AgentRunRecord(runId="old", threadId=thread, task="take me to the doomsday trailer", status="completed", result="The trailer is on screen.", createdAt=now - 7 * 86_400, updatedAt=now - 7 * 86_400))
    runs.storage.save_run(AgentRunRecord(runId="new", threadId=thread, task="find hotels in Lisbon", status="completed", result="Alder and Birch.", createdAt=now - 60, updatedAt=now - 60))
    told = runs.with_context(thread, "book the second one")
    assert "find hotels in Lisbon" in told
    assert "doomsday" not in told
    assert told.endswith("The task now, the only one to do:\nbook the second one")
    assert runs.with_context(thread, "click Send", "computer") == "click Send"
    assert runs.with_context(thread, "a heat pump, cut open", "draw") == "a heat pump, cut open"


# ------------------------------------------------------------------ cost


async def test_a_model_call_made_by_computer_use_is_priced_logged_and_tallied(caplog: pytest.LogCaptureFixture) -> None:
    runs = runs_on(None)
    runs.runs["r1"] = AgentRunRecord(runId="r1", threadId="t1", task="x", status="running", createdAt=1, updatedAt=1)
    runs.started_at["r1"] = time.monotonic()
    observability.set_usage_hook(runs.record_call)
    thread, run = RUN_THREAD.set("t1"), RUN_ID.set("r1")
    caplog.set_level(logging.INFO, logger="symphony.usage")
    try:
        call = CallUsage("openai:gpt-5.4-mini", "screen look")
        call.add(StreamEvent(type="usage", prompt_tokens=1000, completion_tokens=100, cache_read_tokens=200))
        usage = call.finish()
    finally:
        RUN_THREAD.reset(thread)
        RUN_ID.reset(run)
        observability.set_usage_hook(None)
    assert usage is not None and usage.runId == "r1" and usage.costUsd is not None and usage.costUsd > 0
    assert [row.model for row in runs.storage.usage_since(0)] == ["openai:gpt-5.4-mini"]
    assert "screen look model=openai:gpt-5.4-mini in=1000 cached=200 out=100" in caplog.text
    await runs.update(runs.runs["r1"], "completed", result="ok")
    assert "task r1 completed in" in caplog.text and "1 model calls" in caplog.text and "openai:gpt-5.4-mini" in caplog.text


def test_a_call_with_no_usage_reported_records_nothing() -> None:
    call = CallUsage("openai:gpt-5.4-mini", "computer step")
    call.add(StreamEvent(type="text_delta", delta="{}"))
    assert call.finish() is None


def test_an_unpriced_model_is_logged_as_unpriced(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="symphony.usage")
    observability.log_usage(UsageRecord(threadId="t", source="voice", model="grok:voice", inputTokens=5, outputTokens=6, createdAt=1), "voice response")
    assert "voice response model=grok:voice in=5 out=6 reasoning=0 cost=unpriced" in caplog.text


def test_the_settings_show_what_models_and_tasks_cost() -> None:
    from osmo_server.agent.runs import ModelOption, priced, spend

    storage = SQLiteStorage(None)
    thread = storage.create_thread().id
    now = time.time()
    storage.save_run(AgentRunRecord(runId="r1", threadId=thread, task="open a PR on osmo", status="completed", createdAt=now - 30, updatedAt=now - 18))
    storage.add_usage(UsageRecord(threadId=thread, runId="r1", source="agent", model="openai:gpt-5.4-mini", inputTokens=1000, outputTokens=100, costUsd=0.0012, createdAt=now - 20))
    storage.add_usage(UsageRecord(threadId=thread, runId="r1", source="agent", model="openai:gpt-5.4-mini", inputTokens=500, outputTokens=50, costUsd=0.0006, createdAt=now - 19))
    storage.add_usage(UsageRecord(threadId=thread, source="voice", model="grok:grok-voice", inputTokens=10, outputTokens=10, createdAt=now - 10))
    # Older than the window: not counted.
    storage.add_usage(UsageRecord(threadId=thread, source="agent", model="grok:grok-4.7", inputTokens=1, outputTokens=1, costUsd=5.0, createdAt=now - 40 * 86_400))
    summary = spend(storage, now=now)
    assert summary.totalUsd == pytest.approx(0.0018) and summary.agentUsd == pytest.approx(0.0018) and summary.voiceUsd == 0
    assert summary.unpricedCalls == 1 and summary.tasks == 1 and summary.perTaskUsd == pytest.approx(0.0018)
    assert [(row.model, row.calls) for row in summary.models] == [("openai:gpt-5.4-mini", 2), ("grok:grok-voice", 1)]
    task = summary.recentTasks[0]
    assert (task.task, task.calls, task.seconds) == ("open a PR on osmo", 2, 12.0)
    option = priced(ModelOption(id="openai:gpt-5.4-mini", label="gpt-5.4-mini", provider="openai", providerLabel="OpenAI", via="api_key"))
    assert (option.inputPerM, option.outputPerM, option.cachedPerM) == (0.75, 4.5, 0.075)
