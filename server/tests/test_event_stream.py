"""The event stream: numbered events, screens that resume where they stopped, and a conversation read back from its log."""

from __future__ import annotations

import asyncio
import json
import socket
import sqlite3
import threading
import time
from pathlib import Path

import httpx
import pytest
from conftest import make_client

from osmo_server.app import create_app
from osmo_server.protocol import (
    AgentSteer,
    AgentUpdate,
    BargeIn,
    InputRequested,
    InputResolved,
    StreamEvent,
    ThreadEvent,
    TranscriptDelta,
    WidgetUpdate,
)
from osmo_server.serve import OsmoServer
from osmo_server.settings import Settings
from osmo_server.stream import hub
from osmo_server.stream.hub import EventStream, Follower, saved
from osmo_server.stream.router import encode, feed, resume_point
from osmo_server.stream.transcript import Notice, notice_for, transcript
from osmo_server.threads.storage import AgentRunRecord, SQLiteStorage


def heard(text: str, *, role: str = "user", item: str = "u1", final: bool | None = True) -> TranscriptDelta:
    return TranscriptDelta.model_validate({"role": role, "text": text, "itemId": item, "final": final})


def stream_with_thread() -> tuple[EventStream, str]:
    storage = SQLiteStorage(None)
    return EventStream(storage), storage.create_thread().id


async def took(follower: Follower) -> list[str]:
    seen: list[str] = []
    while (item := await follower.next(0.02)) is not None:
        assert isinstance(item.event, TranscriptDelta)
        seen.append(item.event.text)
    return seen


@pytest.mark.parametrize(("event", "kept"), [
    (heard("hello"), True),
    (heard("hel", final=None), False),
    (heard("", final=True), False),
    (AgentUpdate(runId="r", task="t", status="running", phase="Reading"), True),
    (AgentUpdate(runId="r", task="t", status="running", reasoning="hmm"), False),
    (BargeIn(by="tap", itemId="a1"), True),
])
def test_what_is_saved_and_what_only_happens_live(event: StreamEvent, kept: bool) -> None:
    stream, thread = stream_with_thread()
    item = stream.publish(thread, event)
    assert saved(event) is kept
    assert (item.seq is not None) is kept
    assert len(stream.history(thread)) == int(kept)


async def test_a_follower_gets_what_it_missed_and_then_what_is_new_once_and_in_order() -> None:
    stream, thread = stream_with_thread()
    first = stream.publish(thread, heard("one"))
    stream.publish(thread, heard("two"))
    follower = stream.follow(after=first.seq)
    stream.publish(thread, heard("three"))
    assert await took(follower) == ["two", "three"]
    stream.publish(thread, heard("fo", final=None))
    stream.publish(thread, heard("four"))
    assert await took(follower) == ["fo", "four"]
    assert await took(stream.follow()) == []


async def test_a_follower_that_falls_behind_reads_the_saved_events_from_the_log(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hub, "QUEUE_MAX", 4)
    monkeypatch.setattr(hub, "PAGE", 3)
    stream, thread = stream_with_thread()
    follower = stream.follow()
    for number in range(25):
        stream.publish(thread, heard(str(number)))
        stream.publish(thread, heard("partial", final=None))
    seen = [text for text in await took(follower) if text != "partial"]
    assert seen == [str(number) for number in range(25)]


async def test_a_broken_listener_stops_nobody_else() -> None:
    stream, thread = stream_with_thread()

    def broken(item: object) -> None:
        raise RuntimeError("boom")

    stream.listen(broken)
    follower = stream.follow()
    stream.publish(thread, heard("still here"))
    assert await took(follower) == ["still here"]


async def test_a_follower_of_one_thread_sees_only_that_thread() -> None:
    stream, one = stream_with_thread()
    two = stream.storage.create_thread().id
    follower = stream.follow(after=0, thread_id=one)
    stream.publish(two, heard("elsewhere"))
    stream.publish(one, heard("here"))
    assert await took(follower) == ["here"]


async def test_closing_the_stream_ends_every_screen() -> None:
    stream, thread = stream_with_thread()
    stream.publish(thread, heard("one"))
    lines: list[str] = []

    async def read() -> None:
        async for chunk in feed(stream.follow(after=0)):
            lines.append(chunk)

    reading = asyncio.create_task(read())
    await asyncio.sleep(0.02)
    stream.close()
    await asyncio.wait_for(reading, 1)
    assert lines[0].startswith("retry: ") and lines[1].startswith("id: 1\ndata: ")
    assert stream.followers == set()


def test_saved_events_carry_their_number_and_unsaved_ones_none() -> None:
    stream, thread = stream_with_thread()
    assert encode(stream.publish(thread, heard("hello"))).startswith("id: 1\ndata: {")
    assert encode(stream.publish(thread, heard("he", final=None))).startswith("data: {")
    assert encode(stream.live(thread, WidgetUpdate(id="w", patch={"frame": "x"}))).startswith("data: {")
    assert (resume_point("7", 3), resume_point(None, 3), resume_point("x", None), resume_point("-1", 2)) == (7, 3, None, 2)


def test_the_transcript_is_read_from_the_log_and_shows_where_the_user_cut_in() -> None:
    stream, thread = stream_with_thread()
    for event in (
        heard("Tell me about Lisbon"),
        heard("Lisbon is", role="assistant", item="a1"),
        BargeIn(by="voice", itemId="a1"),
        heard("Just the weather", item="u2"),
        heard("Sunny.", role="assistant", item="a2"),
        AgentUpdate(runId="r1", task="hotels", status="running"),
        AgentUpdate(runId="r1", task="hotels", status="completed", result="Two hotels."),
    ):
        stream.publish(thread, event)
    said = transcript(stream.history(thread))
    assert [(m.role, m.text, m.interrupted) for m in said] == [
        ("user", "Tell me about Lisbon", None), ("assistant", "Lisbon is", True), ("user", "Just the weather", None),
        ("assistant", "Sunny.", None), ("agent", "[agent r1] done: Two hotels.", None),
    ]


def test_the_voice_model_hears_only_what_it_can_act_on() -> None:
    def asked(kind: str) -> InputRequested:
        return InputRequested.model_validate({"requestId": "i", "runId": "r1", "kind": kind, "prompt": "A token."})

    secret = notice_for(asked("secret"))
    assert secret is not None and secret.tag == "interrupt" and "never to say it out loud" in secret.text
    assert notice_for(InputRequested(requestId="i", runId="voice", kind="approval", prompt="Add a note")) is None
    given = notice_for(InputResolved(requestId="i", runId="r1", kind="secret", outcome="provided"))
    assert given == Notice("r1", "silent", "[agent r1] the user gave the secret on screen; it is carrying on")
    assert notice_for(InputResolved(requestId="i", runId="r1", kind="question", outcome="answered", answer="Friday")) is None
    assert notice_for(AgentUpdate(runId="r1", task="t", status="running", phase="Reading")) is None
    assert notice_for(AgentSteer(steerId="s", runId="r1", text="x", via="typed", delivery="steer", state="delivered")) is None


def test_a_conversation_from_before_the_log_is_kept(tmp_path: Path) -> None:
    path = tmp_path / "osmo.db"
    storage = SQLiteStorage(path)
    thread = storage.create_thread("Trip").id
    storage.close()
    db = sqlite3.connect(path)
    db.execute("DROP TABLE events")
    db.execute("DELETE FROM settings")
    db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, role TEXT, text TEXT, created_at REAL)")
    db.executemany("INSERT INTO messages (thread_id, role, text, created_at) VALUES (?, ?, ?, ?)", [
        (thread, "user", "plan a trip", 1.0),
        (thread, "assistant", "Where to?", 2.0),
        (thread, "agent", "[agent r1] done: Booked.", 4.0),
        (thread, "user", "[Tapped on screen] Pick a city -> Lisbon", 5.0),
    ])
    db.execute("INSERT INTO runs VALUES ('r1', ?, 'book it', 'completed', 'Booked.', 3.0, 4.0)", (thread,))
    db.execute("INSERT INTO runs VALUES ('r2', ?, 'click it', 'waiting_approval', NULL, 6.0, 6.0)", (thread,))
    db.commit()
    db.close()

    for _ in range(2):
        storage = SQLiteStorage(path)
        history = EventStream(storage).history(thread)
        assert [item.event.type for item in history] == ["transcript.delta"] * 2 + ["agent.update"] * 2 + ["transcript.delta", "agent.update"]
        assert [m.text for m in transcript(history)] == ["plan a trip", "Where to?", "[agent r1] done: Booked.", "[Tapped on screen] Pick a city -> Lisbon"]
        tapped = history[4].event
        assert isinstance(tapped, TranscriptDelta) and (tapped.via, tapped.display) == ("tap", "Lisbon")
        assert [run.runId for run in storage.unfinished_runs()] == ["r2"]
        storage.close()


def test_a_restart_ends_what_was_waiting_and_says_so_in_the_chat(tmp_path: Path) -> None:
    settings = Settings(database_file=tmp_path / "osmo.db")
    storage = SQLiteStorage(settings.database_file)
    thread = storage.create_thread().id
    stream = EventStream(storage)
    storage.save_run(AgentRunRecord(runId="r1", threadId=thread, task="book it", status="waiting", createdAt=1, updatedAt=1))
    for event in (
        AgentUpdate(runId="r1", task="book it", status="running"),
        InputRequested(requestId="in-1", runId="r1", kind="question", prompt="Which night?"),
        AgentSteer(steerId="s-1", runId="r1", text="near the river", via="typed", delivery="queue", state="queued"),
    ):
        stream.publish(thread, event)
    storage.close()
    with make_client(settings) as client:
        detail = client.get(f"/api/threads/{thread}").json()
        assert detail["runs"][0]["status"] == "failed"
        ends = [item["event"] for item in detail["events"]][3:]
        assert [(event["type"], event.get("outcome") or event.get("state") or event.get("status")) for event in ends] == [
            ("input.resolved", "cancelled"), ("agent.steer", "dropped"), ("agent.update", "failed"),
        ]
        assert client.get("/api/runs").json()["inputs"] == []


def test_a_screen_follows_over_http_resumes_and_does_not_hold_up_a_shutdown() -> None:
    app = create_app(Settings(), http_client=httpx.AsyncClient())
    stream: EventStream = app.state.stream
    listening = socket.create_server(("127.0.0.1", 0))
    port = listening.getsockname()[1]
    server = OsmoServer(app, host="127.0.0.1", port=port, log_level="warning")
    running = threading.Thread(target=lambda: server.run(sockets=[listening]), daemon=True)
    running.start()
    base = f"http://127.0.0.1:{port}"
    with httpx.Client(base_url=base, timeout=5) as client:
        while not server.started:
            time.sleep(0.01)
        thread = client.post("/api/threads", json={}).json()["id"]
        with client.stream("GET", "/api/events") as screen:
            lines = screen.iter_lines()
            assert next(lines).startswith("retry:")
            assert screen.headers["content-type"].startswith("text/event-stream")
            client.patch(f"/api/threads/{thread}", json={"title": "Dinner"})
            data = next(line for line in lines if line.startswith("data:"))
            assert json.loads(data.removeprefix("data: "))["event"]["thread"]["title"] == "Dinner"
        one = stream.publish(thread, heard("one")).seq
        stream.publish(thread, heard("two"))
        with client.stream("GET", "/api/events", headers={"Last-Event-ID": str(one)}) as screen:
            lines = screen.iter_lines()
            data = next(line for line in lines if line.startswith("data:"))
            assert json.loads(data.removeprefix("data: "))["event"]["text"] == "two"
            began = time.monotonic()
            server.should_exit = True
            running.join(timeout=4)
            assert not running.is_alive() and time.monotonic() - began < 3
            assert list(line for line in lines if line.startswith("data:")) == []


def test_a_renamed_thread_is_on_the_stream_but_not_in_the_log() -> None:
    stream, thread = stream_with_thread()
    renamed = stream.storage.rename_thread(thread, "Dinner")
    assert renamed is not None
    assert stream.publish(thread, ThreadEvent(thread=renamed)).seq is None


def test_a_secret_that_looks_like_part_of_an_event_is_blanked_and_the_event_still_goes_out() -> None:
    storage = SQLiteStorage(None)
    stream = EventStream(storage, scrub=lambda text: text.replace("approval", "[secret]").replace("42", "[secret]"))
    thread = storage.create_thread("Room 42")
    asked = stream.publish(thread.id, InputRequested(requestId="in-42", runId="r42", kind="approval", prompt="Type 42 for approval", arguments='{"code": 42}'))
    drawn = stream.publish(thread.id, WidgetUpdate(id="w", patch={"count": 42, "rows": [{"type": "code", "text": "42"}]}))
    named = stream.publish(thread.id, ThreadEvent(thread=thread.model_copy(update={"createdAt": 42.0})))

    assert isinstance(asked.event, InputRequested) and isinstance(drawn.event, WidgetUpdate) and isinstance(named.event, ThreadEvent)
    assert (asked.event.requestId, asked.event.kind, asked.event.prompt) == ("in-42", "approval", "Type [secret] for [secret]")
    assert asked.event.arguments == '{"code": [secret]}'
    assert drawn.event.patch == {"count": 42, "rows": [{"type": "code", "text": "[secret]"}]}
    assert (named.event.thread.title, named.event.thread.createdAt) == ("Room [secret]", 42.0)
