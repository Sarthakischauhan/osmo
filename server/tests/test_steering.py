"""Steering a run while it works: a note joins it at its next step, waits for it to finish, or is never silently lost."""

from __future__ import annotations

import json
from typing import Any

from conftest import FakeGrok
from core_harness import ControlPlaneEvent
from starlette.testclient import WebSocketTestSession
from test_agent_collab import PLAN, RecordingAgent
from test_agent_phases import watched_runs
from test_agents import Step, agent_client, start_agent, told
from test_session import answer, call, next_event, say, tool_output

from osmo_server.agent.collab import SteerableRunBackend, steer_note
from osmo_server.agent.runs import AgentRuns
from osmo_server.protocol import AgentSteer, AgentUpdate
from osmo_server.threads.storage import AgentRunRecord


def until_status(ws: WebSocketTestSession, run_id: str, status: str) -> dict[str, Any]:
    while (update := next_event(ws, "agent.update"))["runId"] != run_id or update["status"] != status:
        pass
    return update


def test_a_note_typed_in_the_chat_joins_the_run_and_is_marked_when_it_has_it(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(tool="update_plan", arguments=json.dumps(PLAN)), Step(text="Found one with a pool.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find a hotel")
        sent = client.post(f"/api/runs/{run_id}/message", json={"text": " with a pool "})
        assert sent.status_code == 201
        steer = sent.json()
        assert (steer["text"], steer["via"], steer["delivery"], steer["state"]) == ("with a pool", "typed", "steer", "queued")
        assert next_event(ws, "agent.steer")["state"] == "queued"
        agent.gate.set()
        assert next_event(ws, "agent.steer") == {key: value for key, value in steer.items() if value is not None} | {"state": "delivered"}
        assert until_status(ws, run_id, "completed")["result"] == "Found one with a pool."
        assert steer_note("with a pool") in agent.seen
        assert client.post(f"/api/runs/{run_id}/message", json={"text": "late"}).status_code == 409
        assert client.post("/api/runs/nope/message", json={"text": "x"}).status_code == 404
        assert client.post(f"/api/runs/{run_id}/message", json={"text": "x", "delivery": "later"}).status_code == 422


def test_a_note_for_afterwards_becomes_the_next_run(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Booked."), Step(text="Emailed Sam.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "book a table")
        answer(grok, "On it.", "ack")
        say(grok, "And when that's done, email Sam.")
        call(grok, "message_agent", {"run_id": run_id, "text": "email Sam about it", "after": True}, "m1", "r2")
        assert tool_output(grok)["sent"] is True
        answer(grok, "Sure.", "r3")
        queued = next_event(ws, "agent.steer")
        assert (queued["delivery"], queued["state"]) == ("queue", "queued")
        say(grok, "How far is it?")
        call(grok, "agent_status", {"run_id": run_id}, "s1", "r4")
        assert tool_output(grok)["notes_not_read_yet"] == ["email Sam about it"]
        answer(grok, "Still booking.", "r5")
        agent.gate.set()
        carried = next_event(ws, "agent.steer")
        assert carried["state"] == "carried" and carried["steerId"] == queued["steerId"]
        assert until_status(ws, carried["nextRunId"], "completed")["result"] == "Emailed Sam."
        assert not any("email Sam" in text for text in agent.seen if text.startswith("A note from the user"))
        assert told(grok, f"[agent {run_id}] done").endswith("done: Booked.")
        answer(grok, "It's booked.", "r6")
        assert told(grok, f"[agent {carried['nextRunId']}]").endswith("done: Emailed Sam.")


def test_a_note_to_a_run_the_user_stops_is_dropped_and_the_chat_says_so(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Never said.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find a hotel")
        client.post(f"/api/runs/{run_id}/message", json={"text": "then a car", "delivery": "queue"})
        assert next_event(ws, "agent.steer")["state"] == "queued"
        client.post(f"/api/runs/{run_id}/stop")
        assert next_event(ws, "agent.steer")["state"] == "dropped"
        until_status(ws, run_id, "cancelled")
        agent.gate.set()
        assert len(client.get("/api/runs").json()["runs"]) == 1


class NoteTaking(SteerableRunBackend):

    def __init__(self, ready: bool) -> None:
        self.ready = ready
        self.sent: list[str] = []

    async def steer(self, run_id: str, text: str) -> bool:
        if self.ready:
            self.sent.append(text)
        return self.ready


def working(backend: NoteTaking) -> tuple[AgentRuns, Any]:
    runs, watcher = watched_runs(backend)
    thread = runs.storage.create_thread().id
    runs.runs["r1"] = AgentRunRecord(runId="r1", threadId=thread, task="x", status="running", createdAt=1, updatedAt=1)
    return runs, watcher


async def test_a_note_sent_before_the_run_can_read_one_waits_and_is_passed_on_once() -> None:
    backend = NoteTaking(ready=False)
    runs, watcher = working(backend)
    assert await runs.steer("r1", "cheaper", via="typed") is not None
    assert backend.sent == [] and [steer.text for steer in runs.board.queued("r1")] == ["cheaper"]
    backend.ready = True
    await runs.on_event("r1", ControlPlaneEvent.typed("run_started"))
    await runs.on_event("r1", ControlPlaneEvent.typed("run_started"))
    assert backend.sent == ["cheaper"]
    await runs.on_event("r1", ControlPlaneEvent.typed("message_injected", {"content": steer_note("cheaper"), "kind": "user_input"}))
    assert [event.state for event in watcher.shown if isinstance(event, AgentSteer)] == ["queued", "delivered"]
    assert runs.board.queued("r1") == []


async def test_two_notes_with_the_same_words_are_each_marked() -> None:
    backend = NoteTaking(ready=True)
    runs, watcher = working(backend)
    first, second = await runs.steer("r1", "faster"), await runs.steer("r1", "faster")
    assert first is not None and second is not None
    for _ in range(2):
        await runs.on_event("r1", ControlPlaneEvent.typed("message_injected", {"content": steer_note("faster"), "kind": "user_input"}))
    delivered = [event.steerId for event in watcher.shown if isinstance(event, AgentSteer) and event.state == "delivered"]
    assert delivered == [first.steerId, second.steerId]


async def test_notes_left_when_a_run_fails_are_dropped_before_its_last_word() -> None:
    runs, watcher = working(NoteTaking(ready=True))
    await runs.steer("r1", "then a car", delivery="queue")
    await runs.on_event("r1", ControlPlaneEvent.typed("run_failed", {"message": "boom"}))
    assert [(event.type, event.state if isinstance(event, AgentSteer) else event.status) for event in watcher.shown if isinstance(event, (AgentSteer, AgentUpdate))] == [
        ("agent.steer", "queued"), ("agent.steer", "dropped"), ("agent.update", "failed"),
    ]
