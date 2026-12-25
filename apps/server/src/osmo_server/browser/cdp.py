"""A minimal Chrome DevTools Protocol client: JSON commands and events over one WebSocket.

Commands are matched to replies by id; events go to the handlers registered for their method.
Flattened sessions (`Target.attachToTarget` with `flatten`) share the socket, so each command
and event carries the `sessionId` of the page it belongs to.

The parts of Chrome DevTools Protocol replies the agent browser reads, as pydantic models.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from collections.abc import Callable
from typing import Any

from pydantic import BaseModel, ConfigDict
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

log = logging.getLogger("symphony.cdp")

EventHandler = Callable[[dict[str, Any], str | None], None]


class BrowserError(RuntimeError):
    """The browser could not do what a tool asked; the message is for the agent."""


class CdpError(BrowserError):
    """A CDP command failed, or the browser connection is gone."""


class CdpReply(BaseModel):
    """One message from the browser: a reply to a command (`id`) or an event (`method`)."""

    model_config = ConfigDict(extra="ignore")

    id: int | None = None
    method: str | None = None
    params: dict[str, Any] = {}
    result: dict[str, Any] = {}
    error: dict[str, Any] | None = None
    sessionId: str | None = None


class CdpConnection:
    def __init__(self, socket: ClientConnection) -> None:
        self.socket = socket
        self.next_id = 0
        self.replies: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self.handlers: defaultdict[str, list[EventHandler]] = defaultdict(list)
        # One-shot waiters for the next event of a method on a session.
        self.waiters: list[tuple[str, str | None, asyncio.Future[dict[str, Any]]]] = []
        self.reader = asyncio.create_task(self.read())

    @classmethod
    async def open(cls, url: str, open_timeout: float = 10.0) -> CdpConnection:
        # A screencast frame is a whole page image: websockets' default 1 MiB message cap would cut it off.
        # The user's own Chrome asks them to allow the connection before it answers, hence a longer `open_timeout` there.
        return cls(await connect(url, max_size=None, open_timeout=open_timeout))

    def on(self, method: str, handler: EventHandler) -> None:
        self.handlers[method].append(handler)

    def expect(self, method: str, session_id: str | None) -> asyncio.Future[dict[str, Any]]:
        """The params of the next `method` event on `session_id`; failed if the connection ends first."""
        waiter: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        entry = (method, session_id, waiter)
        self.waiters.append(entry)
        waiter.add_done_callback(lambda _: self.waiters.remove(entry))
        return waiter

    async def call(self, method: str, params: dict[str, Any] | None = None, *, session_id: str | None = None) -> dict[str, Any]:
        self.next_id += 1
        command_id = self.next_id
        message: dict[str, Any] = {"id": command_id, "method": method, "params": params or {}}
        if session_id is not None:
            message["sessionId"] = session_id
        reply: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self.replies[command_id] = reply
        try:
            try:
                await self.socket.send(json.dumps(message))
            except ConnectionClosed as exc:
                raise CdpError("the browser connection is closed") from exc
            return await reply
        finally:
            self.replies.pop(command_id, None)

    async def read(self) -> None:
        try:
            async for raw in self.socket:
                self.dispatch(CdpReply.model_validate_json(raw))
        except ConnectionClosed:
            pass
        finally:
            lost = CdpError("the browser connection is closed")
            for pending in (*self.replies.values(), *(waiter for _, _, waiter in self.waiters)):
                if not pending.done():
                    pending.set_exception(lost)

    def dispatch(self, message: CdpReply) -> None:
        if message.id is not None:
            reply = self.replies.get(message.id)
            if reply is None or reply.done():
                return
            if message.error is not None:
                reply.set_exception(CdpError(str(message.error.get("message", message.error))))
            else:
                reply.set_result(message.result)
            return
        if message.method is None:
            return
        for method, session_id, waiter in tuple(self.waiters):
            if method == message.method and session_id == message.sessionId and not waiter.done():
                waiter.set_result(message.params)
        for handler in self.handlers[message.method]:
            handler(message.params, message.sessionId)

    async def close(self) -> None:
        self.reader.cancel()
        await self.socket.close()


class CdpMessage(BaseModel):
    """A CDP reply or event: the fields Osmo reads, ignoring the rest."""

    model_config = ConfigDict(extra="ignore")


class CreatedTarget(CdpMessage):
    """Target.createTarget's reply: the new page."""

    targetId: str


class AttachedTarget(CdpMessage):
    """Target.attachToTarget's reply: the CDP session on the page."""

    sessionId: str


class NavigateResult(CdpMessage):
    """Page.navigate's reply: an error when the page could not be reached."""

    errorText: str | None = None
    # Omitted by Chrome for a same-document navigation (only the #fragment changed): no load follows.
    loaderId: str | None = None


class FrameMetadata(CdpMessage):
    """What Chrome says about the page a frame shows; the size is the viewport in CSS pixels, the unit of input events."""

    deviceWidth: float | None = None
    deviceHeight: float | None = None


class LayoutViewport(CdpMessage):
    """The page's layout viewport in CSS pixels: what a screencast frame shows, and the space of input events and box models."""

    clientWidth: float
    clientHeight: float


class LayoutMetrics(CdpMessage):
    """Page.getLayoutMetrics's reply (the part Osmo reads)."""

    cssLayoutViewport: LayoutViewport | None = None


class ScreencastFrame(CdpMessage):
    """A Page.screencastFrame event: one frame as base64 image data, to acknowledge by its session id."""

    data: str
    sessionId: int
    metadata: FrameMetadata = FrameMetadata()


class NavigatedFrame(CdpMessage):
    """The frame of a Page.frameNavigated event (the main frame has no parent)."""

    id: str
    parentId: str | None = None
    url: str


class FrameNavigated(CdpMessage):
    """A Page.frameNavigated event."""

    frame: NavigatedFrame


class RemoteObject(CdpMessage):
    """A JavaScript value returned by value."""

    value: Any = None


class Evaluated(CdpMessage):
    """Runtime.evaluate's (or callFunctionOn's) reply: the value, or the exception it threw."""

    result: RemoteObject
    exceptionDetails: dict[str, Any] | None = None


class PageText(BaseModel):
    """What READ_EXPRESSION reads off a page: its address, title and visible text."""

    url: str
    title: str
    text: str


class AxValue(CdpMessage):
    """A value in the accessibility tree."""

    value: Any = None


class AxProperty(CdpMessage):
    """A named property of an accessibility node."""

    name: str
    value: AxValue


class AxNode(CdpMessage):
    """One node of the accessibility tree: its role, name and the DOM node behind it."""

    ignored: bool = False
    role: AxValue | None = None
    name: AxValue | None = None
    backendDOMNodeId: int | None = None
    properties: list[AxProperty] = []


class AxTree(CdpMessage):
    """Accessibility.getFullAXTree's reply."""

    nodes: list[AxNode]


class BoxModel(CdpMessage):
    """An element's content quad (four x, y corners in CSS pixels)."""

    content: list[float]


class BoxModelResult(CdpMessage):
    """DOM.getBoxModel's reply."""

    model: BoxModel


class DescribedNode(CdpMessage):
    """A DOM node's name and attributes."""

    nodeName: str = ""
    # Flat: name, value, name, value...
    attributes: list[str] = []


class Described(CdpMessage):
    """DOM.describeNode's reply."""

    node: DescribedNode = DescribedNode()


class ResolvedObject(CdpMessage):
    """The JavaScript object of a DOM node."""

    objectId: str


class Resolved(CdpMessage):
    """DOM.resolveNode's reply."""

    object: ResolvedObject


class HistoryEntry(CdpMessage):
    """One entry of the page's history."""

    id: int
    url: str


class NavigationHistory(CdpMessage):
    """Page.getNavigationHistory's reply: the entries and where the page is among them."""

    currentIndex: int
    entries: list[HistoryEntry]


class PausedRequest(CdpMessage):
    """The request of a Fetch.requestPaused event."""

    url: str
    headers: dict[str, str] = {}


class RequestPaused(CdpMessage):
    """A Fetch.requestPaused event: a request (or a redirect hop of one) Chrome holds until it is continued or failed."""

    requestId: str
    request: PausedRequest
    resourceType: str = ""


class TargetInfo(CdpMessage):
    """A target Chrome reports (`Target.targetCreated`/`targetInfoChanged`): a tab, a worker, the browser."""

    targetId: str
    type: str = ""
    url: str = ""
    title: str = ""
    openerId: str | None = None


class TargetEvent(CdpMessage):
    """`Target.targetCreated` and `Target.targetInfoChanged`."""

    targetInfo: TargetInfo


class TargetDestroyed(CdpMessage):
    """`Target.targetDestroyed`."""

    targetId: str


class DialogOpening(CdpMessage):
    """`Page.javascriptDialogOpening`: an alert, confirm, prompt or beforeunload the page opened."""

    type: str
    message: str = ""
    defaultPrompt: str = ""


class Screenshot(CdpMessage):
    """`Page.captureScreenshot`."""

    data: str


class TargetList(CdpMessage):
    """`Target.getTargets`: every target Chrome knows of."""

    targetInfos: list[TargetInfo] = []
