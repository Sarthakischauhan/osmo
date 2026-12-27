"""`GET /api/events`: the event stream as server-sent events, for every screen of the app.

One connection carries every conversation. Each saved event's `id` is its sequence number, so a browser that loses the
connection resumes by itself (`Last-Event-ID`) with nothing missed; `?after=` starts from a number the caller already
has, and neither starts from now. The first line numbers that starting point, so even a connection lost before its
first event resumes from there. Unsaved events have no id. A comment every few seconds keeps the connection open and
notices a client that is gone.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

from osmo_server.protocol import StreamItem
from osmo_server.stream.hub import EventStream, Follower

KEEP_ALIVE_S = 10.0
RETRY_MS = 1000


def encode(item: StreamItem) -> str:
    number = f"id: {item.seq}\n" if item.seq is not None else ""
    return f"{number}data: {item.model_dump_json(exclude_none=True)}\n\n"


def resume_point(last_event_id: str | None, after: int | None) -> int | None:
    if last_event_id is not None and last_event_id.isascii() and last_event_id.isdigit():
        return int(last_event_id)
    return after


async def feed(follower: Follower) -> AsyncIterator[str]:
    try:
        yield f"retry: {RETRY_MS}\nid: {follower.cursor}\n\n"
        while not follower.stream.closed:
            item = await follower.next(KEEP_ALIVE_S)
            yield encode(item) if item is not None else ": still here\n\n"
    finally:
        follower.close()


def create_event_router(stream: EventStream) -> APIRouter:
    router = APIRouter(prefix="/api/events")

    @router.get("")
    async def events(
        request: Request, after: int | None = Query(None, ge=0, description="Start after this sequence number; from now when absent."),
    ) -> StreamingResponse:
        start = resume_point(request.headers.get("last-event-id"), after)
        headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
        return StreamingResponse(feed(stream.follow(after=start)), media_type="text/event-stream", headers=headers)

    return router
