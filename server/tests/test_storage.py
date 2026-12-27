"""SQLite storage and the thread REST API the sidebar and home screen use."""

from __future__ import annotations

from pathlib import Path

from conftest import make_client
from fastapi.testclient import TestClient

from osmo_server.settings import Settings
from osmo_server.threads.storage import DEFAULT_THREAD_TITLE, AgentRunRecord, SQLiteStorage


def said(storage: SQLiteStorage, thread_id: str, text: str, role: str = "user") -> int | None:
    return storage.append_event(thread_id, "transcript.delta", {"type": "transcript.delta", "role": role, "text": text, "final": True}, 1.0)


def texts(storage: SQLiteStorage, thread_id: str) -> list[str]:
    return [event.payload["text"] for event in storage.events(thread_id=thread_id)]


def test_threads_events_and_runs_survive_a_restart(tmp_path: Path) -> None:
    path = tmp_path / "osmo.db"
    storage = SQLiteStorage(path)
    thread = storage.create_thread()
    seq = said(storage, thread.id, "hello")
    storage.save_run(AgentRunRecord(runId="r1", threadId=thread.id, task="t", status="running", createdAt=1, updatedAt=1))
    storage.close()

    reopened = SQLiteStorage(path)
    stored = reopened.get_thread(thread.id)
    assert stored is not None and (stored.id, stored.title) == (thread.id, DEFAULT_THREAD_TITLE)
    assert [(e.seq, e.payload["text"]) for e in reopened.events(thread_id=thread.id)] == [(seq, "hello")]
    assert reopened.last_seq() == seq
    assert [run.runId for run in reopened.unfinished_runs()] == ["r1"]


def test_events_are_numbered_across_threads_and_a_number_is_never_used_again() -> None:
    storage = SQLiteStorage(None)
    one, two = storage.create_thread("One"), storage.create_thread("Two")
    first, second, third = said(storage, one.id, "a"), said(storage, two.id, "b"), said(storage, one.id, "c")
    assert first is not None and second is not None and third is not None and first < second < third
    assert [event.seq for event in storage.events(after=first)] == [second, third]
    assert [event.seq for event in storage.events(after=first, limit=1)] == [second]
    assert [event.seq for event in storage.events(thread_id=one.id)] == [first, third]
    assert storage.delete_thread(one.id)
    later = said(storage, two.id, "d")
    assert later is not None and later > third


def test_fork_copies_events_through_one_and_delete_cascades() -> None:
    storage = SQLiteStorage(None)
    thread = storage.create_thread("Trip")
    first = said(storage, thread.id, "plan a trip")
    assert first is not None
    said(storage, thread.id, "where to?", "assistant")
    storage.save_run(AgentRunRecord(runId="r1", threadId=thread.id, task="t", status="completed", createdAt=1, updatedAt=1))

    fork = storage.fork_thread(thread.id, first)
    assert fork is not None and fork.forkedFrom == thread.id and fork.title == "Trip (fork)"
    assert texts(storage, fork.id) == ["plan a trip"]

    assert storage.delete_thread(thread.id)
    assert texts(storage, thread.id) == [] and storage.runs(thread.id) == [] and storage.get_run("r1") is None
    assert said(storage, thread.id, "late") is None
    assert texts(storage, fork.id) == ["plan a trip"]


def threads_client() -> TestClient:
    return make_client(Settings())


def test_thread_api_lists_creates_renames_forks_and_deletes() -> None:
    with threads_client() as client:
        created = client.post("/api/threads", json={})
        assert created.status_code == 201 and created.json()["title"] == DEFAULT_THREAD_TITLE
        thread_id = created.json()["id"]

        renamed = client.patch(f"/api/threads/{thread_id}", json={"title": "Dinner plans"})
        assert renamed.json()["title"] == "Dinner plans"
        assert client.patch(f"/api/threads/{thread_id}", json={"title": "   "}).status_code == 422

        fork = client.post(f"/api/threads/{thread_id}/fork", json={})
        assert fork.status_code == 201 and fork.json()["forkedFrom"] == thread_id

        listed = [t["id"] for t in client.get("/api/threads").json()["threads"]]
        assert set(listed) == {thread_id, fork.json()["id"]}
        detail = client.get(f"/api/threads/{thread_id}").json()
        assert detail["thread"]["title"] == "Dinner plans" and detail["messages"] == [] and detail["runs"] == []

        assert client.delete(f"/api/threads/{thread_id}").status_code == 204
        assert client.delete(f"/api/threads/{thread_id}").status_code == 404
        assert client.get(f"/api/threads/{thread_id}").status_code == 404
        assert client.patch(f"/api/threads/{thread_id}", json={"title": "x"}).status_code == 404
