"""Running the server so that it can stop while screens are connected.

A screen's `GET /api/events` stays open for as long as the app does, and uvicorn waits for open responses before it
runs the app's shutdown. So the event stream is closed first, as Symphony's server does with its own: each screen's
response ends, and it reconnects from the last event it saw when the server is back.
"""

from __future__ import annotations

import socket

import uvicorn
from fastapi import FastAPI

from osmo_server.stream.hub import EventStream

GRACE_S = 5


class OsmoServer(uvicorn.Server):

    def __init__(self, app: FastAPI, *, host: str, port: int, log_level: str | None = None) -> None:
        super().__init__(uvicorn.Config(app, host=host, port=port, log_level=log_level, timeout_graceful_shutdown=GRACE_S))
        self.stream: EventStream = app.state.stream

    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        self.stream.close()
        await super().shutdown(sockets)
