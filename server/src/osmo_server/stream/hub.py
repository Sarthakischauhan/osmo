"""The event stream every part of Osmo publishes to and every screen follows.

`EventStream.publish` is the one way something that happened in a conversation becomes known: the voice session, a
background run, an approval, a note to a run and a barge-in all go through it. Publishing saves the event in the log
(threads/storage.py `events`), numbers it, and hands it to:

- listeners: plain functions called at once, for projections kept in step with the log (agent/board.py);
- followers: readers with their own queue, such as a screen's `GET /api/events` and the voice model's narrator.

Not everything is saved. Partial text, reasoning, state changes and browser frames are only worth something while
they happen, so they go to the followers without a number; what they add up to is saved as one finished event. This
is how Symphony's session stream and journal divide the same work.

A follower that names a sequence number is first given everything saved after it, then what is new, with nothing lost
or repeated in between. One that falls behind is never waited for: its queue is dropped and it re-reads the saved
events from the log at its own pace, missing only the unsaved ones.

`publish` runs on the event loop and never awaits, so the log's order is the order things happened in.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from collections.abc import Callable
from typing import Any

from pydantic import ValidationError

from osmo_server.protocol import (
    AgentUpdate,
    StateEvent,
    StreamEvent,
    StreamItem,
    ThreadEvent,
    TranscriptDelta,
    UsageEvent,
    stream_event_adapter,
)
from osmo_server.threads.storage import EventRecord, Storage

log = logging.getLogger("symphony.stream")

PAGE = 500
QUEUE_MAX = 1000
UNSAVED_MAX = 200
FIXED = frozenset(
    {"type", "status", "kind", "state", "role", "via", "delivery", "outcome", "by", "runId", "nextRunId", "steerId", "requestId", "itemId"}
)
FREE_FORM = frozenset({"props", "patch"})

Listener = Callable[[StreamItem], None]
Scrub = Callable[[str], str]


def saved(event: StreamEvent) -> bool:
    if isinstance(event, TranscriptDelta):
        return bool(event.final and event.text)
    if isinstance(event, AgentUpdate):
        return event.reasoning is None
    return not isinstance(event, (StateEvent, ThreadEvent, UsageEvent))


def item_from(record: EventRecord) -> StreamItem | None:
    try:
        event = stream_event_adapter.validate_python(record.payload)
    except ValidationError:
        log.warning("event %d (%s) is not one this version knows", record.seq, record.type)
        return None
    return StreamItem(seq=record.seq, threadId=record.threadId, at=record.createdAt, event=event)


class EventStream:

    def __init__(self, storage: Storage, scrub: Scrub | None = None) -> None:
        self.storage, self.scrub = storage, scrub
        self.listeners: list[Listener] = []
        self.followers: set[Follower] = set()
        self.closed = False

    def clean(self, text: str | None) -> str | None:
        return self.scrub(text) if self.scrub is not None and text else text

    def publish(self, thread_id: str, event: StreamEvent) -> StreamItem:
        return self._send(thread_id, event, keep=saved(event))

    def live(self, thread_id: str, event: StreamEvent) -> StreamItem:
        return self._send(thread_id, event, keep=False)

    def _send(self, thread_id: str, event: StreamEvent, *, keep: bool) -> StreamItem:
        if self.scrub is not None:
            payload = event.model_dump(mode="json", exclude_none=True)
            clean = _scrubbed(payload, self.scrub, FIXED)
            if clean != payload:
                event = stream_event_adapter.validate_python(clean)
        at = time.time()
        seq = self.storage.append_event(thread_id, event.type, event.model_dump(mode="json", exclude_none=True), at) if keep else None
        item = StreamItem(seq=seq, threadId=thread_id, at=at, event=event)
        for listener in tuple(self.listeners):
            try:
                listener(item)
            except Exception:
                log.exception("a stream listener failed on %s", event.type)
        for follower in tuple(self.followers):
            follower.push(item)
        return item

    def listen(self, listener: Listener) -> Callable[[], None]:
        self.listeners.append(listener)

        def stop() -> None:
            if listener in self.listeners:
                self.listeners.remove(listener)

        return stop

    def follow(self, *, after: int | None = None, thread_id: str | None = None) -> Follower:
        return Follower(self, after, thread_id)

    def history(self, thread_id: str) -> list[StreamItem]:
        return [item for record in self.storage.events(thread_id=thread_id) if (item := item_from(record)) is not None]

    def close(self) -> None:
        self.closed = True
        for follower in tuple(self.followers):
            follower.wake.set()


class Follower:

    def __init__(self, stream: EventStream, after: int | None, thread_id: str | None) -> None:
        self.stream, self.thread_id = stream, thread_id
        newest = stream.storage.last_seq()
        self.cursor = newest if after is None else min(after, newest)
        self.behind = after is not None
        self.page: deque[EventRecord] = deque()
        self.queue: deque[StreamItem] = deque()
        self.wake = asyncio.Event()
        stream.followers.add(self)

    def push(self, item: StreamItem) -> None:
        if self.thread_id is not None and item.threadId != self.thread_id:
            return
        if item.seq is None and len(self.queue) >= UNSAVED_MAX:
            return
        if len(self.queue) >= QUEUE_MAX:
            self.queue.clear()
            self.behind = True
        if item.seq is None or not self.behind or self.page:
            self.queue.append(item)
        self.wake.set()

    async def next(self, timeout: float | None = None) -> StreamItem | None:
        while True:
            item = self._take()
            if item is not None:
                return item
            if self.stream.closed:
                return None
            self.wake.clear()
            try:
                async with asyncio.timeout(timeout):
                    await self.wake.wait()
            except TimeoutError:
                return None

    def _take(self) -> StreamItem | None:
        while True:
            if self.behind and not self.page:
                self.page.extend(self.stream.storage.events(after=self.cursor, thread_id=self.thread_id, limit=PAGE))
                self.behind = len(self.page) == PAGE
            if self.page:
                record = self.page.popleft()
                self.cursor = record.seq
                item = item_from(record)
                if item is not None:
                    return item
                continue
            if not self.queue:
                return None
            waiting = self.queue.popleft()
            if waiting.seq is None:
                return waiting
            if waiting.seq > self.cursor:
                self.cursor = waiting.seq
                return waiting

    def close(self) -> None:
        self.stream.followers.discard(self)
        self.wake.set()


def _scrubbed(value: Any, scrub: Scrub, fixed: frozenset[str]) -> Any:
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, list):
        return [_scrubbed(entry, scrub, fixed) for entry in value]
    if isinstance(value, dict):
        return {
            key: entry if key in fixed else _scrubbed(entry, scrub, frozenset() if key in FREE_FORM else fixed) for key, entry in value.items()
        }
    return value
