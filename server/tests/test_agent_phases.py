"""An agent run's phase goes to the widget and to agent_status, never to the voice model."""

from __future__ import annotations

import queue
from typing import Any, cast

from conftest import FakeGrok
from core_harness import ControlPlaneEvent
from core_server import RunContext
from core_server.runs.manager import RunRecord
from test_agents import Step, agent_client, start_agent
from test_browser import HoldingAgent
from test_session import answer, call, next_event, say, tool_output

from osmo_server.agent.inputs import InputDesk
from osmo_server.agent.runs import AgentRuns
from osmo_server.browser.sessions import BrowserSessions
from osmo_server.protocol import AgentUpdate, StreamEvent, StreamItem
from osmo_server.stream.hub import EventStream
from osmo_server.stream.transcript import Notice, notice_for
from osmo_server.threads.storage import AgentRunRecord, SQLiteStorage
from osmo_server.widgets import WidgetBoard


class Watcher:

    def __init__(self) -> None:
        self.shown: list[StreamEvent] = []

    def __call__(self, item: StreamItem) -> None:
        self.shown.append(item.event)

    @property
    def told(self) -> list[Notice]:
        return [notice for event in self.shown if (notice := notice_for(event)) is not None]


def watched_runs(backend: Any = None, access: Any = None, model: str = "grok:test", **options: Any) -> tuple[AgentRuns, Watcher]:
    storage, watcher = SQLiteStorage(None), Watcher()
    stream = EventStream(storage)
    stream.listen(watcher)
    return AgentRuns(backend, storage, stream, InputDesk(), access, model, BrowserSessions(None, WidgetBoard()), **options), watcher


def a_run() -> tuple[AgentRuns, Watcher]:
    runs, watcher = watched_runs()
    thread = runs.storage.create_thread().id
    record = AgentRunRecord(runId="r1", threadId=thread, task="x", status="running", createdAt=1, updatedAt=1)
    runs.runs["r1"] = record
    runs.storage.save_run(record)
    return runs, watcher


async def test_unexpected_agent_stream_end_marks_run_failed() -> None:
    class EmptyBackend:
        async def events(self, run_id: str):  # type: ignore[no-untyped-def]
            if False:
                yield run_id

        async def get(self, run_id: str) -> RunRecord:
            return RunRecord(run_id=run_id, context=RunContext(session_id="s"), status="completed")

    runs, watcher = a_run()
    runs.backend = cast(Any, EmptyBackend())
    await runs.follow("r1")
    assert runs.runs["r1"].status == "failed"
    assert watcher.told and "stopped unexpectedly" in watcher.told[0].text


async def test_a_tool_start_updates_the_widget_and_tells_the_voice_model_nothing() -> None:
    runs, watcher = a_run()
    for query in ("a cat", "a dog"):
        await runs.on_event("r1", ControlPlaneEvent.typed("tool_execution_started", {"tool_name": "web_search", "arguments": {"query": query}}))
    assert watcher.told == []
    assert [(e.status, e.phase) for e in watcher.shown if isinstance(e, AgentUpdate)] == [
        ("running", "Searching the web · a cat"),
        ("running", "Searching the web · a dog"),
    ]
    assert runs.board.of("r1").phase == "Searching the web · a dog"


async def test_done_and_failed_still_interrupt_and_cancelled_and_approvals_stay_silent() -> None:
    runs, watcher = a_run()
    await runs.on_event("r1", ControlPlaneEvent.typed("tool_execution_started", {"tool_name": "web_search", "arguments": {"query": "x"}}))
    await runs.on_event("r1", ControlPlaneEvent.typed("run_completed", {"output_text": "The answer."}))
    assert [(n.tag, n.text) for n in watcher.told] == [("interrupt", "[agent r1] done: The answer.")]
    assert runs.board.of("r1").phase is None

    runs, watcher = a_run()
    await runs.on_event("r1", ControlPlaneEvent.typed("run_failed", {"message": "boom"}))
    assert [(n.tag, n.text) for n in watcher.told] == [("interrupt", "[agent r1] failed: boom")]

    runs, watcher = a_run()
    await runs.on_event("r1", ControlPlaneEvent.typed("run_cancelled"))
    assert [(n.tag, n.text) for n in watcher.told] == [("silent", "[agent r1] was cancelled")]


def items_until(grok: FakeGrok, prefix: str) -> list[str]:
    texts: list[str] = []
    while True:
        item = grok.next_of("conversation.item.create")["item"]
        text = item["content"][0]["text"] if item["type"] == "message" else item["type"]
        texts.append(text)
        if text.startswith(prefix):
            return texts


def test_phases_never_reach_the_voice_model_and_agent_status_has_the_latest(grok: FakeGrok) -> None:
    agent = HoldingAgent([Step(tool="alpha"), Step(tool="beta"), Step(text="All done.")])
    agent.release.set()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "do two things")
        phases: list[str | None] = []
        while True:
            update = next_event(ws, "agent.update")
            phases.append(update.get("phase"))
            if update["status"] == "completed":
                break
        assert phases == ["Running alpha", "Running beta", None]
        answer(grok, "Working on it.", "ack1")
        assert items_until(grok, f"[agent {run_id}]") == [f"[agent {run_id}] done: All done."]
        grok.next_of("response.create")
        extra: list[str] = []
        try:
            while True:
                extra.append(grok.next_json(timeout=0.3)["type"])
        except queue.Empty:
            pass
        assert "conversation.item.create" not in extra


def test_agent_status_reports_the_phase_the_run_is_in(grok: FakeGrok) -> None:
    agent = HoldingAgent([Step(tool="alpha"), Step(text="All done.")])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "do one thing")
        assert next_event(ws, "agent.update")["phase"] == "Running alpha"
        say(grok, "How is it going?")
        call(grok, "agent_status", {"run_id": run_id}, "s1", "r2")
        status = tool_output(grok)
        assert (status["status"], status["phase"]) == ("running", "Running alpha")
        answer(grok, "Checking status.", "ack2")
        agent.release.set()
        while next_event(ws, "agent.update")["status"] != "completed":
            pass
        assert items_until(grok, f"[agent {run_id}]") == [f"[agent {run_id}] done: All done."]
        grok.next_of("response.create")
        call(grok, "agent_status", {"run_id": run_id}, "s2", "r3")
        finished = tool_output(grok)
        assert (finished["status"], finished["phase"], finished["result"]) == ("completed", None, "All done.")


def test_a_failed_run_interrupts_the_voice_model(grok: FakeGrok) -> None:
    agent = HoldingAgent([Step(tool="alpha")])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "do one thing")
        answer(grok, "Working on it.", "ack1")
        agent.release.set()
        texts = items_until(grok, f"[agent {run_id}] failed")
        assert len(texts) == 1
        grok.next_of("response.create")
