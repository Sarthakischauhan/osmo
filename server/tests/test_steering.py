"""Steering a run while it works: a note joins it at its next step, waits for it to finish, or is never silently lost."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from conftest import FakeGrok
from core_ai import ModelRegistry
from core_harness import ControlPlaneEvent
from core_server import RunExecutor, ServerConfig
from starlette.testclient import WebSocketTestSession
from test_agent_collab import PLAN, RecordingAgent
from test_agent_phases import Watcher, watched_runs
from test_agents import Step, agent_client, start_agent, told
from test_session import answer, call, next_event, say, tool_output
from test_voice_handoff import Access

from osmo_server.agent.collab import RunInboxes, SteerableRunBackend, steer_note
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


def test_a_note_that_comes_as_the_run_gives_its_answer_still_joins_it(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Found the Lakeview."), Step(text="Found the Harbor, which has a pool.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find a hotel")
        while not agent.seen:
            time.sleep(0.01)
        client.post(f"/api/runs/{run_id}/message", json={"text": "with a pool"})
        assert next_event(ws, "agent.steer")["state"] == "queued"
        agent.gate.set()
        assert next_event(ws, "agent.steer")["state"] == "delivered"
        assert until_status(ws, run_id, "completed")["result"] == "Found the Harbor, which has a pool."
        assert agent.seen[-2:] == ["Found the Lakeview.", steer_note("with a pool")]
        assert len(client.get("/api/runs").json()["runs"]) == 1


def test_the_same_words_twice_are_two_notes_each_marked(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(tool="update_plan", arguments=json.dumps(PLAN)), Step(text="Done.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find a hotel")
        sent = [client.post(f"/api/runs/{run_id}/message", json={"text": "faster"}).json()["steerId"] for _ in range(2)]
        assert [next_event(ws, "agent.steer")["steerId"] for _ in sent] == sent
        agent.gate.set()
        assert [(event["steerId"], event["state"]) for event in (next_event(ws, "agent.steer") for _ in sent)] == [(steer, "delivered") for steer in sent]
        until_status(ws, run_id, "completed")
        assert agent.seen.count(steer_note("faster")) == 2


def test_a_secret_typed_in_a_note_is_blanked_before_the_model_reads_it(grok: FakeGrok) -> None:
    token = "ghp_typedInTheWrongBox42"
    agent = RecordingAgent([
        Step(tool="request_secret", arguments=json.dumps({"what": "a GitHub access token", "reason": "To open it.", "use": "github"})),
        Step(tool="update_plan", arguments=json.dumps(PLAN)), Step(text="Done."),
    ])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "open the pull request")
        asked = next_event(ws, "input.requested")
        agent.gate.clear()
        assert client.post(f"/api/inputs/{asked['requestId']}", json={"secret": token}).status_code == 204
        assert token not in client.post(f"/api/runs/{run_id}/message", json={"text": f"the token is {token}"}).text
        agent.gate.set()
        until_status(ws, run_id, "completed")
        assert steer_note("the token is [secret]") in agent.seen
        assert token not in "\n".join(agent.seen)


def live_runs(*steps: Step, gate: bool = False) -> tuple[AgentRuns, Watcher, RecordingAgent]:
    agent, registry, inboxes = RecordingAgent(list(steps)), ModelRegistry(), RunInboxes()
    if gate:
        agent.gate.clear()
    registry.register("grok", agent)
    config = ServerConfig(registry=registry, model_id="grok:test", system_prompt="Work.", addon_factories=[inboxes.addon])
    runs, watcher = watched_runs(SteerableRunBackend(RunExecutor(config), inboxes), Access())
    return runs, watcher, agent


async def finished(runs: AgentRuns, count: int) -> list[AgentRunRecord]:
    async with asyncio.timeout(5):
        while len(done := [run for run in runs.runs.values() if run.status not in ("running", "waiting")]) < count:
            await asyncio.sleep(0.01)
    return done


def notes_of(watcher: Watcher) -> list[tuple[str, str, str]]:
    return [(event.text, event.runId, event.state) for event in watcher.shown if isinstance(event, AgentSteer)]


async def test_a_note_given_before_the_run_has_a_harness_is_waiting_for_it() -> None:
    runs, watcher, agent = live_runs(Step(text="Found a cheaper one."))
    thread = runs.storage.create_thread().id
    started = await runs.start(thread, "find a flight")
    assert isinstance(started, AgentRunRecord)
    assert runs.backend._harnesses == {}
    assert await runs.steer(started.runId, "cheaper", via="typed") is not None
    await finished(runs, 1)
    assert notes_of(watcher) == [("cheaper", started.runId, "queued"), ("cheaper", started.runId, "delivered")]
    assert agent.seen[-1] == steer_note("cheaper")
    assert runs.backend.inboxes.stores == {} and runs.sessions == {}


async def test_a_run_stopped_before_its_first_step_is_stopped_not_failed() -> None:
    runs, watcher, _ = live_runs()
    started = await runs.start(runs.storage.create_thread().id, "find a flight")
    assert isinstance(started, AgentRunRecord)
    await runs.steer(started.runId, "cheaper")
    await runs.cancel(started.runId)
    assert [run.status for run in await finished(runs, 1)] == ["cancelled"]
    assert notes_of(watcher)[-1] == ("cheaper", started.runId, "dropped")


async def test_what_a_run_never_read_moves_to_the_next_run_in_order_and_ends_up_done() -> None:
    runs, watcher, agent = live_runs(Step(text="Booked."), Step(text="Moved it."), Step(text="Emailed Sam."), gate=True)
    thread = runs.storage.create_thread().id
    first = await runs.start(thread, "book a table")
    assert isinstance(first, AgentRunRecord)
    await runs.steer(first.runId, "email Sam", delivery="queue")
    late = AgentSteer(steerId="s-late", runId=first.runId, text="make it 8 PM", via="typed", delivery="steer", state="queued")
    runs.show(thread, late)
    agent.gate.set()
    done = await finished(runs, 3)
    assert [(run.task, run.result) for run in done] == [("book a table", "Booked."), ("make it 8 PM", "Moved it."), ("email Sam", "Emailed Sam.")]
    second = done[1].runId
    assert notes_of(watcher)[2:] == [("make it 8 PM", first.runId, "carried"), ("email Sam", second, "queued"), ("email Sam", second, "carried")]
    assert len({event.steerId for event in watcher.shown if isinstance(event, AgentSteer)}) == 2
    assert runs.backend.inboxes.stores == {}


async def test_notes_left_when_a_run_fails_are_dropped_before_its_last_word() -> None:
    runs, watcher, _ = live_runs()
    thread = runs.storage.create_thread().id
    runs.runs["r1"] = AgentRunRecord(runId="r1", threadId=thread, task="x", status="running", createdAt=1, updatedAt=1)
    await runs.steer("r1", "then a car", delivery="queue")
    await runs.on_event("r1", ControlPlaneEvent.typed("run_failed", {"message": "boom"}))
    assert [(event.type, event.state if isinstance(event, AgentSteer) else event.status) for event in watcher.shown if isinstance(event, (AgentSteer, AgentUpdate))] == [
        ("agent.steer", "queued"), ("agent.steer", "dropped"), ("agent.update", "failed"),
    ]
