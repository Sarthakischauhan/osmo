"""One launched Chrome with one page: the CDP calls the browser tools need, the user's own input and the screencast relay.

What the agent sees of a page and how it presses keys: its text, its controls, sensitive fields, screencast frames.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
import time
from collections.abc import Awaitable, Callable, Coroutine
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from symphony_server.browser.cdp import (
    AttachedTarget,
    AxNode,
    AxTree,
    BoxModelResult,
    BrowserError,
    CdpConnection,
    CreatedTarget,
    Described,
    DescribedNode,
    Evaluated,
    FrameMetadata,
    FrameNavigated,
    LayoutMetrics,
    NavigateResult,
    NavigationHistory,
    PageText,
    RequestPaused,
    Resolved,
    ScreencastFrame,
)
from symphony_server.browser.chrome import OWNER_FILE, drain, kill_group, listening_url, start_chrome
from symphony_server.browser.guard import DomainRules, NetworkGuard, site_of
from symphony_server.protocol import (
    BrowserClick,
    BrowserKey,
    BrowserScroll,
    RenderedWidget,
    ServerEvent,
    WidgetRender,
    WidgetUpdate,
)
from symphony_server.widgets import BrowserAgent, BrowserProps, PageBox

log = logging.getLogger("symphony.browser")

# How long browser_back/forward wait for the page they go to, and the longest browser_wait.
HISTORY_WAIT_SECONDS = 10.0
WAIT_MAX_SECONDS = 10.0
WAIT_POLL_SECONDS = 0.25
# Every request Chrome makes, redirect hops included, is held until the guard has looked at it.
INTERCEPT_ALL = {"patterns": [{"urlPattern": "*", "requestStage": "Request"}]}
Show = Callable[[str, ServerEvent], Awaitable[None]]
# What the agent does that the widget draws over the page (BrowserAgent.kind).
AgentKind = Literal["click", "type", "scroll", "key", "open"]
# The longest label and typed text the widget shows of an agent action (BrowserAgent's limits).
AGENT_LABEL_MAX = 120
AGENT_TEXT_MAX = 200


class BrowserSession:
    """One launched Chrome with one page: the CDP calls the tools need, and the screencast relay."""

    def __init__(
        self,
        process: asyncio.subprocess.Process,
        profile: Path,
        cdp: CdpConnection,
        target: str,
        widget_id: str,
        show: Callable[[ServerEvent], Awaitable[None]],
        keep_profile: bool = False,
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> None:
        self.process, self.profile, self.cdp, self.target, self.widget_id, self.show = process, profile, cdp, target, widget_id, show
        # A persistent profile (Osmo's own) stays when the browser closes; a throwaway one is removed.
        self.keep_profile, self.rules = keep_profile, rules
        self.guard = guard if guard is not None else NetworkGuard()
        # Why the last page (a navigation or a redirect hop of one) was refused, for the error the tool returns.
        self.refused: str | None = None
        # The site an approval was decided for (BrowserApprovalPolicy), checked again just before the action.
        self.decided_host: str | None = None
        # Sites the user browsed while they had taken the browser over: their logins may be in the profile now, so
        # an `allow` rule no longer lets the agent act there without asking.
        self.user_hosts: set[str] = set()
        # The user took the browser over from the widget: agent tools refuse until they hand it back.
        self.taken_over = False
        self.drain: asyncio.Task[None] | None = None
        self.relays: set[asyncio.Task[None]] = set()
        self.closed = False
        # What the widget shows now (kept to put it back for a client that connects later), and the size
        # of the viewport in CSS pixels as of the last frame (to place the user's pointer on the page).
        self.props = BrowserProps(status="live")
        self.viewport: FrameMetadata | None = None
        # The user's clicks, scrolls and keys run one at a time, in the order they came.
        self.input_lock = asyncio.Lock()
        # When the browser was last used, on the clock of its `BrowserSessions` (set there).
        self.last_used = 0.0
        # The number of the agent's next action drawn on the widget (`show_agent`).
        self.agent_seq = 0

    @classmethod
    async def launch(
        cls,
        executable: str,
        widget_id: str,
        show: Callable[[ServerEvent], Awaitable[None]],
        profile: Path | None = None,
        visible: bool = False,
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> BrowserSession:
        """Start Chrome (on `profile`, or a throwaway one) and open a blank page on it; kills it again if anything fails or is cancelled."""
        keep_profile = profile is not None
        process, profile = await start_chrome(executable, profile, visible)
        session: BrowserSession | None = None
        try:
            url = await listening_url(process)
            cdp = await CdpConnection.open(url)
            try:
                target = CreatedTarget.model_validate(await cdp.call("Target.createTarget", {"url": "about:blank"})).targetId
                attached = AttachedTarget.model_validate(await cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True}))
            except BaseException:
                await cdp.close()
                raise
            session = cls(process, profile, cdp, attached.sessionId, widget_id, show, keep_profile, rules, guard)
            session.drain = asyncio.create_task(drain(process))
            return session
        except BaseException:
            if session is not None:
                await session.close()
            else:
                kill_group(process)
                await process.wait()
                forget_profile(profile, keep_profile)
            raise

    @property
    def usable(self) -> bool:
        """Chrome still runs and its DevTools connection is up."""
        return not self.closed and self.process.returncode is None and not self.cdp.reader.done()

    def render(self) -> WidgetRender:
        """The widget as it is now: what a client that connects to the thread again is shown (the agent's last
        action is not kept: it was a moment, not part of the page)."""
        return WidgetRender(widget=RenderedWidget(id=self.widget_id, type="browser", props=self.props.model_dump(mode="json", exclude_none=True)))

    async def guard_network(self) -> None:
        """Hold every request of the whole browser (pages, frames, workers, redirect hops) for `screen`.

        Fetch is enabled on the browser target, not the page, so service workers and popups are covered too."""
        self.cdp.on("Fetch.requestPaused", self.on_request)
        await self.cdp.call("Fetch.enable", INTERCEPT_ALL)

    def on_request(self, params: dict[str, Any], session_id: str | None) -> None:
        """Screen one paused request beside the CDP reader."""
        self.spawn(self.screen(RequestPaused.model_validate(params), session_id))

    async def screen(self, paused: RequestPaused, session_id: str | None) -> None:
        """Let a request through, or fail it when it goes to this machine or its network, or (a page the agent
        opens) to a site the user's rules deny."""
        url = paused.request.url
        reason = await self.guard.refusal(url)
        if reason is None and paused.resourceType == "Document" and not self.taken_over and self.rules.decide(url) == "deny":
            reason = f"{urlsplit(url).hostname} is blocked by the user's site rules"
        if reason is None:
            await self.cdp.call("Fetch.continueRequest", {"requestId": paused.requestId}, session_id=session_id)
            return
        if paused.resourceType == "Document":
            self.refused = reason
        log.info("browser request refused: %s", reason)
        await self.cdp.call("Fetch.failRequest", {"requestId": paused.requestId, "errorReason": "BlockedByClient"}, session_id=session_id)

    async def start_screencast(self) -> None:
        """Start relaying the page's frames and address to the widget."""
        self.cdp.on("Page.screencastFrame", self.on_frame)
        self.cdp.on("Page.frameNavigated", self.on_navigated)
        await self.page("Page.enable")
        await self.page("Page.startScreencast")

    async def page(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """Call a CDP method on the page's session."""
        return await self.cdp.call(method, params, session_id=self.target)

    # ------------------------------------------------------------ screencast

    def on_frame(self, params: dict[str, Any], session_id: str | None) -> None:
        """Relay one screencast frame to the widget (and acknowledge it, so Chrome sends the next)."""
        if session_id != self.target:
            return
        frame = ScreencastFrame.model_validate(params)
        if frame.metadata.deviceWidth is not None and frame.metadata.deviceHeight is not None:
            self.viewport = frame.metadata
        self.spawn(self.relay(frame))

    def spawn(self, work: Coroutine[Any, Any, None]) -> None:
        """Run a relay beside the CDP reader, keeping it until it ends."""
        relay = asyncio.create_task(work)
        self.relays.add(relay)
        relay.add_done_callback(self.relayed)

    def relayed(self, relay: asyncio.Task[None]) -> None:
        """Forget a finished relay, logging its failure."""
        self.relays.discard(relay)
        if not relay.cancelled() and relay.exception() is not None:
            log.warning("browser frame relay failed: %s", relay.exception())

    async def patch(self, props: dict[str, Any]) -> None:
        """Change the widget's props and send the change to the thread."""
        self.props = self.props.model_copy(update=props)
        await self.show(WidgetUpdate(id=self.widget_id, patch=props))

    async def relay(self, frame: ScreencastFrame) -> None:
        """Show one frame, then ack it: Chrome sends the next frame only after the ack."""
        try:
            await self.patch({"frame": frame_data_url(frame.data)})
        finally:
            if not self.closed:
                await self.page("Page.screencastFrameAck", {"sessionId": frame.sessionId})

    def on_navigated(self, params: dict[str, Any], session_id: str | None) -> None:
        """Show the main frame's new address and the rule for its site on the widget."""
        navigated = FrameNavigated.model_validate(params).frame
        if session_id == self.target and navigated.parentId is None:
            host = site_of(navigated.url)
            if self.taken_over and host is not None:
                self.user_hosts.add(host)
            self.spawn(self.patch({"url": navigated.url, "rule": self.rules.decide(navigated.url)}))

    # ------------------------------------------------------------ what the tools do

    async def navigate(self, url: str) -> str:
        """Go to `url` and wait for it to load; BrowserError when it cannot be reached."""
        loaded = self.cdp.expect("Page.loadEventFired", self.target)
        self.refused = None
        try:
            result = NavigateResult.model_validate(await self.page("Page.navigate", {"url": url}))
            if result.errorText is not None:
                raise BrowserError(f"could not open {url}: {self.refused or result.errorText}")
            if result.loaderId is not None:
                await loaded
        finally:
            loaded.cancel()
        return (await self.read_page()).url

    async def read_page(self) -> PageText:
        """The page's address, title and visible text."""
        evaluated = Evaluated.model_validate(await self.page("Runtime.evaluate", {"expression": READ_EXPRESSION, "returnByValue": True}))
        if evaluated.exceptionDetails is not None:
            raise BrowserError(f"could not read the page: {evaluated.exceptionDetails.get('text', 'script error')}")
        return PageText.model_validate(evaluated.result.value)

    async def read(self) -> dict[str, Any]:
        """The page's text and controls. Nothing typed into a field is included (not even its AX value), and secret
        fields are marked `sensitive` so the model knows to leave them to the user."""
        page = await self.read_page()
        tree = AxTree.model_validate(await self.page("Accessibility.getFullAXTree"))
        elements: list[dict[str, Any]] = []
        for node in tree.nodes:
            if node.ignored or node.backendDOMNodeId is None or not is_focusable(node) or role_of(node) == "RootWebArea":
                continue
            element: dict[str, Any] = {"ref": node.backendDOMNodeId, "role": role_of(node), "name": node.name.value if node.name else ""}
            kind = await self.sensitive(node.backendDOMNodeId) if role_of(node) in TEXT_ROLES else None
            if kind is not None:
                element["sensitive"] = kind
            elements.append(element)
        return {"url": page.url, "title": page.title, "text": page.text, "elements": elements}

    async def sensitive(self, ref: int) -> str | None:
        """What secret the element `ref` holds, or None."""
        return sensitive_kind(Described.model_validate(await self.page("DOM.describeNode", {"backendNodeId": ref})).node)

    async def center_of(self, ref: int) -> tuple[float, float]:
        """The middle of the element `ref`, scrolled into view."""
        await self.page("DOM.scrollIntoViewIfNeeded", {"backendNodeId": ref})
        quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        return sum(quad[0::2]) / 4, sum(quad[1::2]) / 4

    async def box_of(self, ref: int) -> tuple[float, float, float, float] | None:
        """The left, top, width and height of the element `ref` in viewport CSS pixels; None when it has no box."""
        try:
            quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        except BrowserError:
            return None
        xs, ys = quad[0::2], quad[1::2]
        return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)

    async def click(self, ref: int, target: str | None = None) -> None:
        """Click the middle of the element `ref` (the agent's click: the widget shows it, as `target`)."""
        x, y = await self.center_of(ref)
        await self.show_agent("click", at=(x, y), label=target)
        await self.tap(x, y)

    async def tap(self, x: float, y: float) -> None:
        """Press and release the left button at (x, y)."""
        for kind in ("mousePressed", "mouseReleased"):
            await self.page("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1})

    async def type(self, ref: int, text: str, submit: bool, target: str | None = None) -> None:
        """Type `text` into the element `ref` (never a sensitive one), pressing Enter after when `submit`. The widget
        shows the field, as `target`, and the text: only once the field is known not to be a secret one."""
        kind = await self.sensitive(ref)
        if kind is not None:
            raise BrowserError(
                f"that is a {kind} field: Osmo never types secrets. Ask the user to take over the browser and enter it themselves"
            )
        await self.page("DOM.focus", {"backendNodeId": ref})
        await self.show_agent("type", box=await self.box_of(ref), label=target, text=text)
        await self.page("Input.insertText", {"text": text})
        if submit:
            await self.press("Enter", "Enter", ENTER_KEY_CODE)

    async def press(self, key: str, code: str, key_code: int) -> None:
        """Press and release a key (`key` and `code` as a DOM KeyboardEvent has them, `key_code` its keyCode)."""
        text = "\r" if key == "Enter" else key if len(key) == 1 else None
        keys = {"key": key, "code": code, "windowsVirtualKeyCode": key_code}
        # A key that types something is a keyDown with its text; one that does not (Backspace, arrows) is a rawKeyDown.
        await self.page("Input.dispatchKeyEvent", {"type": "rawKeyDown" if text is None else "keyDown", **keys, **({} if text is None else {"text": text})})
        await self.page("Input.dispatchKeyEvent", {"type": "keyUp", **keys})

    async def go(self, delta: Literal[-1, 1]) -> str:
        """Back (-1) or forward (1) in the tab's history; the address it lands on."""
        history = NavigationHistory.model_validate(await self.page("Page.getNavigationHistory"))
        index = history.currentIndex + delta
        if not 0 <= index < len(history.entries):
            raise BrowserError("there is no page to go " + ("back to" if delta < 0 else "forward to"))
        loaded = self.cdp.expect("Page.loadEventFired", self.target)
        try:
            await self.page("Page.navigateToHistoryEntry", {"entryId": history.entries[index].id})
            # A page from the back/forward cache fires no load: give up waiting after a while, it is there anyway.
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(HISTORY_WAIT_SECONDS):
                    await loaded
        finally:
            loaded.cancel()
        return (await self.read_page()).url

    async def select(self, ref: int, option: str) -> dict[str, Any]:
        """Choose an option of the dropdown `ref` by its value or label."""
        resolved = Resolved.model_validate(await self.page("DOM.resolveNode", {"backendNodeId": ref}))
        called = Evaluated.model_validate(
            await self.page(
                "Runtime.callFunctionOn",
                {"objectId": resolved.object.objectId, "functionDeclaration": SELECT_FUNCTION, "arguments": [{"value": option}], "returnByValue": True},
            )
        )
        result = called.result.value
        if called.exceptionDetails is not None or not isinstance(result, dict):
            raise BrowserError("could not choose that option")
        if "error" in result:
            raise BrowserError(json.dumps(result))
        return {"selected": str(result["selected"])}

    async def wait_for(self, text: str, seconds: float) -> bool:
        """Whether `text` shows up in the page's text within `seconds`."""
        expression = f"(document.body ? document.body.innerText : '').includes({json.dumps(text)})"
        deadline = time.monotonic() + seconds
        while True:
            found = Evaluated.model_validate(await self.page("Runtime.evaluate", {"expression": expression, "returnByValue": True}))
            if found.result.value is True:
                return True
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(WAIT_POLL_SECONDS)

    async def scroll(self, direction: Literal["down", "up"]) -> None:
        """Scroll the page one screen down or up (the agent's scroll: the widget shows which way)."""
        await self.show_agent("scroll", label=direction)
        sign = "" if direction == "down" else "-"
        await self.page("Runtime.evaluate", {"expression": f"window.scrollBy(0, {sign}window.innerHeight)"})

    # ------------------------------------------------------------ what the agent does, drawn on the widget

    async def css_viewport(self) -> tuple[float, float] | None:
        """The page's viewport in CSS pixels (the space of box models and input events, which a screencast frame
        shows whole): Chrome's layout metrics, else the size the last frame came with; None when neither is known."""
        try:
            metrics = LayoutMetrics.model_validate(await self.page("Page.getLayoutMetrics"))
        except BrowserError:
            metrics = LayoutMetrics()
        viewport = metrics.cssLayoutViewport
        if viewport is not None and viewport.clientWidth > 0 and viewport.clientHeight > 0:
            return viewport.clientWidth, viewport.clientHeight
        frame = self.viewport
        if frame is not None and frame.deviceWidth and frame.deviceHeight:
            return frame.deviceWidth, frame.deviceHeight
        return None

    async def show_agent(
        self,
        kind: AgentKind,
        *,
        at: tuple[float, float] | None = None,
        box: tuple[float, float, float, float] | None = None,
        label: str | None = None,
        text: str | None = None,
    ) -> None:
        """Show on the widget what the agent is doing and where (`at` a point, `box` an element, in viewport CSS
        pixels), so the user can follow it. Only the agent's tools call this (click, type and scroll here, the key
        press and page open from theirs): the user's own input in the widget is never drawn. A failure to measure
        the page leaves the place out; the action still runs."""
        action: dict[str, Any] = {"kind": kind, "seq": self.agent_seq}
        self.agent_seq += 1
        size = await self.css_viewport() if at is not None or box is not None else None
        if size is not None:
            width, height = size
            if at is not None:
                action["x"], action["y"] = clamp(at[0] / width), clamp(at[1] / height)
            if box is not None:
                shown = page_box(box, width, height)
                if shown is not None:
                    action["box"] = shown
                    if at is None:
                        action["x"], action["y"] = shown.x + shown.w / 2, shown.y + shown.h / 2
        if label:
            action["label"] = shorten(label, AGENT_LABEL_MAX)
        if text:
            action["text"] = shorten(text, AGENT_TEXT_MAX)
        agent = BrowserAgent.model_validate(action)
        # Not kept in `props`: a client that connects later should not see an old action replayed.
        await self.show(WidgetUpdate(id=self.widget_id, patch={"agent": agent.model_dump(mode="json", exclude_none=True)}))

    # ------------------------------------------------------------ what the user does in the widget

    def viewport_point(self, x: float, y: float) -> tuple[float, float]:
        """A point of the displayed frame (0 to 1 across and down, as the widget measured it) in viewport CSS pixels."""
        if self.viewport is None or self.viewport.deviceWidth is None or self.viewport.deviceHeight is None:
            raise BrowserError("the browser has shown no frame yet, so a point on it is not known")
        return x * self.viewport.deviceWidth, y * self.viewport.deviceHeight

    async def drive(self, event: BrowserClick | BrowserScroll | BrowserKey) -> None:
        """Do what the user did in the widget, straight through CDP: the user's own input needs no approval."""
        async with self.input_lock:
            if isinstance(event, BrowserKey):
                await self.press(event.key, event.code, event.keyCode)
                return
            x, y = self.viewport_point(event.x, event.y)
            if isinstance(event, BrowserClick):
                await self.tap(x, y)
            else:
                await self.page("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": event.deltaX, "deltaY": event.deltaY})

    # ------------------------------------------------------------ lifetime

    async def close(self) -> None:
        """Stop relaying, kill Chrome and remove its profile. Safe to call twice."""
        if self.closed:
            return
        self.closed = True
        relays = tuple(self.relays)
        for relay in relays:
            relay.cancel()
        await asyncio.gather(*relays, return_exceptions=True)
        if self.drain is not None:
            self.drain.cancel()
        await self.cdp.close()
        kill_group(self.process)
        await self.process.wait()
        forget_profile(self.profile, self.keep_profile)


def forget_profile(profile: Path, keep: bool) -> None:
    """After Chrome is gone: remove a throwaway profile; a kept one only loses its owner file (no server runs it now)."""
    if keep:
        (profile / OWNER_FILE).unlink(missing_ok=True)
    else:
        shutil.rmtree(profile, ignore_errors=True)


# The media type of a frame, from the start of its base64 data (Chrome's default is JPEG).
FRAME_MEDIA_TYPES = (("/9j/", "image/jpeg"), ("iVBORw0KGgo", "image/png"), ("UklGR", "image/webp"))
# The keyCode of Enter (what a DOM KeyboardEvent calls it, and CDP's windowsVirtualKeyCode).
ENTER_KEY_CODE = 13
READ_EXPRESSION = "({url: location.href, title: document.title, text: document.body ? document.body.innerText : ''})"
# The keys browser_press may press: DOM `key` -> (`code`, keyCode).
PRESSABLE_KEYS: dict[str, tuple[str, int]] = {
    "Enter": ("Enter", ENTER_KEY_CODE),
    "Escape": ("Escape", 27),
    "Tab": ("Tab", 9),
    "Backspace": ("Backspace", 8),
    "Space": ("Space", 32),
    "ArrowUp": ("ArrowUp", 38),
    "ArrowDown": ("ArrowDown", 40),
    "ArrowLeft": ("ArrowLeft", 37),
    "ArrowRight": ("ArrowRight", 39),
    "PageUp": ("PageUp", 33),
    "PageDown": ("PageDown", 34),
    "Home": ("Home", 36),
    "End": ("End", 35),
}
# Input `autocomplete` tokens of secrets (besides type=password), and what browser_read calls them.
SENSITIVE_AUTOCOMPLETE = {
    "current-password": "password",
    "new-password": "password",
    "one-time-code": "one-time code",
    "cc-number": "card",
    "cc-csc": "card",
    "cc-exp": "card",
    "cc-exp-month": "card",
    "cc-exp-year": "card",
}
# The roles of nodes that can hold typed text (the ones checked for being sensitive).
TEXT_ROLES = frozenset({"textbox", "searchbox", "combobox", "spinbutton"})
SELECT_FUNCTION = """function (wanted) {
  if (!(this instanceof HTMLSelectElement)) return {error: 'not a dropdown (select element)'};
  const option = Array.from(this.options).find(o => o.value === wanted || o.label.trim() === wanted || o.text.trim() === wanted);
  if (!option) return {error: 'no option ' + JSON.stringify(wanted), options: Array.from(this.options).map(o => o.label.trim()).slice(0, 50)};
  this.value = option.value;
  this.dispatchEvent(new Event('input', {bubbles: true}));
  this.dispatchEvent(new Event('change', {bubbles: true}));
  return {selected: option.label.trim()};
}"""


def sensitive_kind(node: DescribedNode) -> str | None:
    """What secret an input holds ("password", "one-time code", "card"), or None for an ordinary field."""
    attributes = dict(zip(node.attributes[0::2], node.attributes[1::2], strict=False))
    if node.nodeName.upper() == "INPUT" and attributes.get("type", "").lower() == "password":
        return "password"
    tokens = attributes.get("autocomplete", "").lower().split()
    return next((SENSITIVE_AUTOCOMPLETE[token] for token in tokens if token in SENSITIVE_AUTOCOMPLETE), None)


def clamp(value: float) -> float:
    """`value` held to 0..1."""
    return min(1.0, max(0.0, value))


def page_box(box: tuple[float, float, float, float], width: float, height: float) -> PageBox | None:
    """An element's box (left, top, width, height in CSS pixels) as fractions of a `width` x `height` viewport,
    cut to the part inside it; None when none of it is."""
    left, top = clamp(box[0] / width), clamp(box[1] / height)
    right, bottom = clamp((box[0] + box[2]) / width), clamp((box[1] + box[3]) / height)
    if right <= left or bottom <= top:
        return None
    return PageBox(x=left, y=top, w=right - left, h=bottom - top)


def shorten(text: str, limit: int) -> str:
    """`text` cut to `limit` characters, the cut marked with an ellipsis."""
    return text if len(text) <= limit else text[: limit - 1] + "…"


def frame_data_url(data: str) -> str:
    """A screencast frame as a data: URL, typed by its image format; BrowserError for a format Osmo does not know."""
    media_type = next((kind for prefix, kind in FRAME_MEDIA_TYPES if data.startswith(prefix)), None)
    if media_type is None:
        raise BrowserError("the browser sent a screencast frame in an unknown image format")
    return f"data:{media_type};base64,{data}"


def role_of(node: AxNode) -> str:
    """An accessibility node's role ("" when it has none)."""
    return str(node.role.value) if node.role else ""


def is_focusable(node: AxNode) -> bool:
    """Whether an accessibility node can take focus (a control the agent may act on)."""
    return any(prop.name == "focusable" and prop.value.value is True for prop in node.properties)
