"""Working with a background run while it goes: its plan, its questions to the user and notes the user sends it,
and follow-up tasks that are told what the thread's earlier runs did."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import AsyncGenerator
from typing import Any

import pytest
from core_ai.types import Message, StreamEvent
from core_harness import EventSink

from symphony_server.agent.collab import OSMO_SETTLED, AskUserTool

from conftest import FakeGrok
from test_agents import ScriptedAgent, Step, agent_client, start_agent, told
from test_session import answer, call, next_event, say, tool_output

PLAN = {"steps": [{"text": "Find tables for two", "status": "active"}, {"text": "Book the best one"}]}


class RecordingAgent(ScriptedAgent):
    """A scripted agent that keeps the text of every message it was sent, in order."""

    def __init__(self, steps: list[Step]) -> None:
        super().__init__(steps)
        self.seen: list[str] = []

    async def stream(self, model_name: str, messages: list[Message], tools: list[dict[str, Any]] = [], **kwargs: Any) -> AsyncGenerator[StreamEvent, None]:  # noqa: B006
        self.seen = [text_of(message) for message in messages]
        async for event in super().stream(model_name, messages, tools, **kwargs):
            yield event


def text_of(message: Message) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    return " ".join(str(part.get("text", "")) if isinstance(part, dict) else str(getattr(part, "text", "")) for part in content)


def test_a_run_shows_its_plan_asks_the_user_and_gets_the_answer_by_voice(grok: FakeGrok) -> None:
    agent = RecordingAgent([
        Step(tool="update_plan", arguments=json.dumps(PLAN)),
        Step(tool="ask_user", arguments=json.dumps({"question": "Which night works?", "choices": ["Friday", "Saturday"]})),
        Step(text="Booked Friday at 7."),
    ])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "book dinner for two")
        plan = next_event(ws, "agent.plan")
        assert plan == {"type": "agent.plan", "runId": run_id, "steps": [
            {"text": "Find tables for two", "status": "active"}, {"text": "Book the best one", "status": "pending"},
        ]}
        question = next_event(ws, "agent.question")
        assert question["runId"] == run_id and question["question"] == "Which night works?" and question["choices"] == ["Friday", "Saturday"]
        answer(grok, "On it.", "r1-ack")
        assert told(grok, f"[agent {run_id}]") == (
            f"[agent {run_id}] asks the user: Which night works? Choices: Friday; Saturday. Ask them, then pass their answer with answer_agent."
        )
        grok.next_of("response.create")
        answer(grok, "Friday or Saturday?", "r2")

        # The home screen lists the question and the plan with the run.
        listed = client.get("/api/runs").json()
        assert [asked["requestId"] for asked in listed["questions"]] == [question["requestId"]]
        assert listed["plans"][run_id][0]["text"] == "Find tables for two"

        say(grok, "Friday please.")
        call(grok, "answer_agent", {"run_id": run_id, "text": "Friday please"}, "q1", "r3")
        assert tool_output(grok) == {"answered": True}
        assert next_event(ws, "agent.answered") == {"type": "agent.answered", "runId": run_id, "requestId": question["requestId"], "answer": "Friday please"}
        done = next_event(ws, "agent.update")
        while done["status"] != "completed":
            done = next_event(ws, "agent.update")
        assert any('"answer": "Friday please"' in text for text in agent.seen)
        assert client.get("/api/runs").json()["questions"] == []


def test_a_run_answered_on_screen_and_a_second_answer_is_refused(grok: FakeGrok) -> None:
    agent = ScriptedAgent([Step(tool="ask_user", arguments=json.dumps({"question": "Work or personal account?"})), Step(text="Used work.")])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "check my orders")
        question = next_event(ws, "agent.question")
        r = client.post(f"/api/runs/{run_id}/reply", json={"text": "work"})
        assert r.status_code == 204, r.text
        assert next_event(ws, "agent.answered")["answer"] == "work"
        assert client.post(f"/api/runs/{run_id}/reply", json={"text": "personal"}).status_code == 409
        assert client.post("/api/runs/nope/reply", json={"text": "x"}).status_code == 404
        assert client.post(f"/api/runs/{run_id}/reply", json={"text": "   "}).status_code == 422
        assert question["requestId"]


def test_a_note_reaches_a_running_run_at_its_next_step(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(tool="update_plan", arguments=json.dumps(PLAN)), Step(text="Found one under $100.")])
    agent.gate.clear()
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find a hotel")
        say(grok, "Keep it under 100 dollars.")
        call(grok, "message_agent", {"run_id": run_id, "text": "Keep it under $100 a night"}, "m1", "r2")
        assert tool_output(grok)["sent"] is True
        phase = next_event(ws, "agent.update")
        assert phase["status"] == "running"
        agent.gate.set()
        done = next_event(ws, "agent.update")
        while done["status"] != "completed":
            done = next_event(ws, "agent.update")
        assert any("A note from the user while you work: Keep it under $100 a night" in text for text in agent.seen)
        # A finished run takes no more notes.
        assert client.post(f"/api/runs/{run_id}/message", json={"text": "and a pool"}).status_code == 409


def test_a_follow_up_task_is_told_what_earlier_runs_did(grok: FakeGrok) -> None:
    agent = RecordingAgent([Step(text="Two hotels: Alder and Birch."), Step(text="Booked Birch.")])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "find hotels in Lisbon")
        answer(grok, "On it.", "r1-ack")
        assert told(grok, f"[agent {run_id}]") == f"[agent {run_id}] done: Two hotels: Alder and Birch."
        grok.next_of("response.create")
        answer(grok, "Alder or Birch.", "r2")
        say(grok, "Book the second one.")
        call(grok, "run_agent", {"task": "book the second hotel"}, "a2", "r3")
        second = tool_output(grok)["run_id"]
        done = next_event(ws, "agent.update")
        while not (done["runId"] == second and done["status"] == "completed"):
            done = next_event(ws, "agent.update")
        task = next(text for text in agent.seen if "The task now, the only one to do:" in text)
        assert "find hotels in Lisbon (completed): Two hotels: Alder and Birch." in task
        assert "already finished" in task
        assert task.endswith("The task now, the only one to do:\nbook the second hotel")
        # The run keeps the user's task as given; only the model is told the earlier runs.
        assert sorted(run["task"] for run in client.get("/api/runs").json()["runs"]) == ["book the second hotel", "find hotels in Lisbon"]


def test_a_hand_off_to_the_user_in_the_browser_is_told_and_closes_by_itself(grok: FakeGrok, monkeypatch: pytest.MonkeyPatch) -> None:
    """browser_handoff's question (kind handoff) is told to the voice assistant as a step for the user, and closed for
    them once they are through (here a stand-in tool asks it and settles it when the test lets it)."""
    through = threading.Event()

    async def hand_off(self: AskUserTool, *, sink: EventSink, args: dict[str, Any]) -> str:
        asked: dict[str, Any] = {}

        async def emit(name: str, payload: dict[str, Any]) -> None:
            asked.update(payload)
            await sink.emit(name, payload)

        waiting = asyncio.ensure_future(sink.interaction.request_user_input(
            question="shop.example: Cloudflare wants to check that a person is using the browser.", choices=["Done", "Skip it"], kind="handoff", emit=emit,
        ))
        while not through.is_set():
            await asyncio.sleep(0.01)
        sink.interaction.answer(asked["request_id"], "Done")
        await sink.emit(OSMO_SETTLED, {"request_id": asked["request_id"], "answer": "Done: you're through"})
        return json.dumps({"done": True, "answer": await waiting})

    monkeypatch.setattr(AskUserTool, "execute", hand_off)
    agent = ScriptedAgent([Step(tool="ask_user", arguments=json.dumps({"question": "x"})), Step(text="Checked out.")])
    with agent_client(grok, agent) as client, client.websocket_connect("/ws") as ws:
        run_id = start_agent(ws, grok, "check out my cart")
        question = next_event(ws, "agent.question")
        assert question["kind"] == "handoff" and question["choices"] == ["Done", "Skip it"]
        answer(grok, "On it.", "r1-ack")
        told_text = told(grok, f"[agent {run_id}]")
        assert told_text.startswith(f"[agent {run_id}] needs the user in the browser: shop.example: Cloudflare wants")
        assert "carries on by itself" in told_text
        assert client.get("/api/runs").json()["questions"][0]["kind"] == "handoff"

        through.set()
        assert next_event(ws, "agent.answered") == {"type": "agent.answered", "runId": run_id, "requestId": question["requestId"], "answer": "Done: you're through"}
        done = next_event(ws, "agent.update")
        while done["status"] != "completed":
            done = next_event(ws, "agent.update")
        assert client.get("/api/runs").json()["questions"] == []
