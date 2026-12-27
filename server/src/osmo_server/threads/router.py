"""REST API over the stored threads, for the sidebar and home screen: list, create, read, rename, fork and delete.

Reading a thread returns its saved events, which the chat is built from, with the sequence number they reach to
(`cursor`): a client that follows the event stream adds what comes after it. `live` holds what is on screen now but not
saved (an open browser). `messages` is the same conversation in words.
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from osmo_server.protocol import StreamEvent, StreamItem, ThreadEvent
from osmo_server.stream.hub import EventStream
from osmo_server.stream.transcript import Message, transcript
from osmo_server.threads.storage import DEFAULT_THREAD_TITLE, AgentRunRecord, Storage, ThreadRecord

TITLE_MAX = 200
NON_BLANK = r"\S"

LiveEvents = Callable[[str], list[StreamEvent]]


class ThreadCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default=DEFAULT_THREAD_TITLE, min_length=1, max_length=TITLE_MAX, pattern=NON_BLANK)


class ThreadRename(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=TITLE_MAX, pattern=NON_BLANK)


class ThreadFork(BaseModel):
    model_config = ConfigDict(extra="forbid")

    throughMessageId: int | None = None


class ThreadList(BaseModel):
    threads: list[ThreadRecord]


class ThreadDetail(BaseModel):
    thread: ThreadRecord
    cursor: int
    events: list[StreamItem]
    live: list[StreamEvent]
    messages: list[Message]
    runs: list[AgentRunRecord]


def found(thread: ThreadRecord | None, thread_id: str) -> ThreadRecord:
    if thread is None:
        raise HTTPException(404, f"no thread {thread_id!r}")
    return thread


def create_thread_router(storage: Storage, stream: EventStream, live: LiveEvents) -> APIRouter:
    router = APIRouter(prefix="/api/threads")

    @router.get("")
    async def list_threads() -> ThreadList:
        return ThreadList(threads=storage.list_threads())

    @router.post("", status_code=201)
    async def create_thread(body: ThreadCreate) -> ThreadRecord:
        return storage.create_thread(body.title.strip() or DEFAULT_THREAD_TITLE)

    @router.get("/{thread_id}", response_model_exclude_none=True)
    async def read_thread(thread_id: str) -> ThreadDetail:
        thread = found(storage.get_thread(thread_id), thread_id)
        items = stream.history(thread_id)
        return ThreadDetail(
            thread=thread, cursor=storage.last_seq(), events=items, live=live(thread_id), messages=transcript(items), runs=storage.runs(thread_id),
        )

    @router.patch("/{thread_id}")
    async def rename_thread(thread_id: str, body: ThreadRename) -> ThreadRecord:
        renamed = found(storage.rename_thread(thread_id, body.title.strip()), thread_id)
        stream.publish(thread_id, ThreadEvent(thread=renamed))
        return renamed

    @router.post("/{thread_id}/fork", status_code=201)
    async def fork_thread(thread_id: str, body: ThreadFork) -> ThreadRecord:
        return found(storage.fork_thread(thread_id, body.throughMessageId), thread_id)

    @router.delete("/{thread_id}", status_code=204)
    async def delete_thread(thread_id: str) -> None:
        if not storage.delete_thread(thread_id):
            raise HTTPException(404, f"no thread {thread_id!r}")

    return router
