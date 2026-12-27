"""One launched Chrome with one page: the CDP calls the browser tools need, the user's own input and the screencast relay.

What the agent sees of a page and how it presses keys: its text, its controls, sensitive fields, screencast frames.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import shutil
import time
from collections import deque
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import SecretStr, ValidationError

from osmo_server.browser.blocks import PROBE_EXPRESSION, Block, Probe, classify
from osmo_server.browser.botauth import BotAuth
from osmo_server.browser.cdp import (
    AttachedTarget,
    AxNode,
    AxTree,
    BoxModelResult,
    BrowserError,
    CdpConnection,
    CdpError,
    CreatedTarget,
    Described,
    DescribedNode,
    DialogOpening,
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
    Screenshot,
    TargetDestroyed,
    TargetEvent,
    TargetList,
)
from osmo_server.browser.chrome import (
    OWNER_FILE,
    BrowserUnavailable,
    devtools_endpoint,
    drain,
    kill_group,
    listening_url,
    start_chrome,
)
from osmo_server.browser.guard import DomainRules, NetworkGuard, site_of
from osmo_server.browser.snapshot import SENSITIVE_AUTOCOMPLETE, DomFacts, parse_snapshot
from osmo_server.logins.store import OFFER_SECONDS, LoginStore, SaveOffer, origin_of
from osmo_server.protocol import (
    BrowserClick,
    BrowserKey,
    BrowserScroll,
    RenderedWidget,
    StreamEvent,
    WidgetRender,
    WidgetUpdate,
)
from osmo_server.widgets import (
    BrowserAgent,
    BrowserBlock,
    BrowserDialog,
    BrowserProps,
    BrowserSaveLogin,
    BrowserTab,
    PageBox,
)

log = logging.getLogger("symphony.browser")

HISTORY_WAIT_SECONDS = 10.0
WAIT_MAX_SECONDS = 10.0
WAIT_POLL_SECONDS = 0.25
INTERCEPT_ALL = {"patterns": [{"urlPattern": "*", "requestStage": "Request"}]}
Show = Callable[[str, StreamEvent], Awaitable[None]]
AgentKind = Literal["click", "type", "scroll", "key", "open", "hover"]
AGENT_LABEL_MAX = 120
AGENT_TEXT_MAX = 200
TEXT_MAX = 12000
ELEMENTS_MAX = 150
SETTLE_SECONDS = 0.3
SETTLE_MAX_SECONDS = 5.0
DIALOG_SETTLE_SECONDS = 5.0
MARKS_MAX = 60
FIND_MAX = 30
LOOP_REPEATS = 3
CONNECT_TIMEOUT_SECONDS = 60.0
FILL_WORLD = "osmo-fill"
LOGIN_WORLD = "osmo-logins"
LOGIN_BINDING = "osmoLoginSubmitted"
HANDOFF_TIMEOUT_SECONDS = 600.0
HANDOFF_POLL_SECONDS = 2.0


@dataclass
class Tab:

    number: int
    target_id: str
    session_id: str
    url: str = ""
    title: str = ""


@dataclass
class OpenDialog:

    kind: str
    message: str
    default: str
    session_id: str


class BrowserSession:

    def __init__(
        self,
        process: asyncio.subprocess.Process | None,
        profile: Path | None,
        cdp: CdpConnection,
        target: str,
        widget_id: str,
        show: Callable[[StreamEvent], Awaitable[None]],
        keep_profile: bool = False,
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> None:
        self.process, self.profile, self.cdp, self.target, self.widget_id, self.show = process, profile, cdp, target, widget_id, show
        self.keep_profile, self.rules = keep_profile, rules
        self.guard = guard if guard is not None else NetworkGuard()
        self.refused: str | None = None
        self.decided_host: str | None = None
        self.user_hosts: set[str] = set()
        self.taken_over = False
        self.control = asyncio.Event()
        self.block: Block | None = None
        self.signer: BotAuth | None = None
        self.logins: LoginStore | None = None
        self.offer: SaveOffer | None = None
        self.first_step: dict[str, str] = {}
        self.awaiting_user = False
        self.listening = False
        self.drain: asyncio.Task[None] | None = None
        self.relays: set[asyncio.Task[None]] = set()
        self.closed = False
        self.props = BrowserProps(status="live")
        self.viewport: FrameMetadata | None = None
        self.input_lock = asyncio.Lock()
        self.last_used = 0.0
        self.agent_seq = 0
        self.tabs: list[Tab] = [Tab(1, "", target)]
        self.tab_numbers = 1
        self.adopting: set[asyncio.Task[None]] = set()
        self.dialog: OpenDialog | None = None
        self.pending: asyncio.Task[Any] | None = None
        self.dialog_opened = asyncio.Event()
        self.notices: list[str] = []
        self.seen: tuple[str, frozenset[int]] | None = None
        self.steps: deque[tuple[str, str, str]] = deque(maxlen=LOOP_REPEATS)

    @classmethod
    async def launch(
        cls,
        executable: str,
        widget_id: str,
        show: Callable[[StreamEvent], Awaitable[None]],
        profile: Path | None = None,
        visible: bool = False,
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> BrowserSession:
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
            session.tabs[0].target_id = target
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

    @classmethod
    async def connect(
        cls,
        endpoint: str,
        widget_id: str,
        show: Callable[[StreamEvent], Awaitable[None]],
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> BrowserSession:
        url = await devtools_endpoint(endpoint)
        try:
            cdp = await CdpConnection.open(url, open_timeout=CONNECT_TIMEOUT_SECONDS)
        except (OSError, TimeoutError) as exc:
            raise BrowserUnavailable(f"could not connect to the browser ({exc}): is it running, and did you allow Osmo?") from exc
        except Exception as exc:
            raise BrowserUnavailable(f"the browser refused the connection ({exc}): allow Osmo when Chrome asks") from exc
        try:
            target = CreatedTarget.model_validate(await cdp.call("Target.createTarget", {"url": "about:blank", "newWindow": True})).targetId
            attached = AttachedTarget.model_validate(await cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True}))
        except BaseException:
            await cdp.close()
            raise
        session = cls(None, None, cdp, attached.sessionId, widget_id, show, False, rules, guard)
        session.tabs[0].target_id = target
        return session

    @property
    def attached(self) -> bool:
        return self.process is None

    @property
    def usable(self) -> bool:
        return not self.closed and (self.process is None or self.process.returncode is None) and not self.cdp.reader.done()

    def render(self) -> WidgetRender:
        return WidgetRender(widget=RenderedWidget(id=self.widget_id, type="browser", props=self.props.model_dump(mode="json", exclude_none=True)))

    async def guard_network(self) -> None:
        self.cdp.on("Fetch.requestPaused", self.on_request)
        if self.attached:
            await self.guard_tab(self.target)
        else:
            await self.cdp.call("Fetch.enable", INTERCEPT_ALL)

    async def guard_tab(self, session_id: str) -> None:
        if self.attached:
            await self.cdp.call("Fetch.enable", INTERCEPT_ALL, session_id=session_id)

    def on_request(self, params: dict[str, Any], session_id: str | None) -> None:
        self.spawn(self.screen(RequestPaused.model_validate(params), session_id))

    async def screen(self, paused: RequestPaused, session_id: str | None) -> None:
        url = paused.request.url
        reason = await self.guard.refusal(url)
        if reason is None and paused.resourceType == "Document" and not self.taken_over and self.rules.decide(url) == "deny":
            reason = f"{urlsplit(url).hostname} is blocked by the user's site rules"
        if reason is None:
            proceed: dict[str, Any] = {"requestId": paused.requestId}
            if self.signer is not None and url.startswith(("http://", "https://")):
                headers = {**paused.request.headers, **self.signer.headers(url)}
                proceed["headers"] = [{"name": name, "value": value} for name, value in headers.items()]
            await self.cdp.call("Fetch.continueRequest", proceed, session_id=session_id)
            return
        if paused.resourceType == "Document":
            self.refused = reason
        log.info("browser request refused: %s", reason)
        await self.cdp.call("Fetch.failRequest", {"requestId": paused.requestId, "errorReason": "BlockedByClient"}, session_id=session_id)

    async def start_screencast(self) -> None:
        self.cdp.on("Page.screencastFrame", self.on_frame)
        self.cdp.on("Page.frameNavigated", self.on_navigated)
        await self.watch_tabs()
        await self.page("Page.enable")
        await self.watch_logins(self.target)
        await self.page("Page.startScreencast")

    async def page(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return await self.cdp.call(method, params, session_id=self.target)


    def on_frame(self, params: dict[str, Any], session_id: str | None) -> None:
        if session_id != self.target:
            return
        frame = ScreencastFrame.model_validate(params)
        if frame.metadata.deviceWidth is not None and frame.metadata.deviceHeight is not None:
            self.viewport = frame.metadata
        self.spawn(self.relay(frame, session_id))

    def spawn(self, work: Coroutine[Any, Any, None]) -> None:
        relay = asyncio.create_task(work)
        self.relays.add(relay)
        relay.add_done_callback(self.relayed)

    def relayed(self, relay: asyncio.Task[None]) -> None:
        self.relays.discard(relay)
        if not relay.cancelled() and relay.exception() is not None:
            log.warning("browser frame relay failed: %s", relay.exception())

    async def patch(self, props: dict[str, Any]) -> None:
        update = dict(props)
        if update.get("tabs") is not None:
            update["tabs"] = [BrowserTab.model_validate(tab) for tab in update["tabs"]]
        if update.get("dialog") is not None:
            update["dialog"] = BrowserDialog.model_validate(update["dialog"])
        if update.get("block") is not None:
            update["block"] = BrowserBlock.model_validate(update["block"])
        if update.get("save_login") is not None:
            update["save_login"] = BrowserSaveLogin.model_validate(update["save_login"])
        self.props = self.props.model_copy(update=update)
        await self.show(WidgetUpdate(id=self.widget_id, patch=props))

    async def relay(self, frame: ScreencastFrame, session_id: str | None) -> None:
        try:
            await self.patch({"frame": frame_data_url(frame.data)})
        finally:
            if not self.closed:
                await self.cdp.call("Page.screencastFrameAck", {"sessionId": frame.sessionId}, session_id=session_id)

    def on_navigated(self, params: dict[str, Any], session_id: str | None) -> None:
        navigated = FrameNavigated.model_validate(params).frame
        tab = self.tab_of(session_id)
        if tab is not None and navigated.parentId is None:
            tab.url = navigated.url
        if session_id == self.target and navigated.parentId is None:
            host = site_of(navigated.url)
            if self.taken_over and host is not None:
                self.user_hosts.add(host)
            self.spawn(self.patch({"url": navigated.url, "rule": self.rules.decide(navigated.url)}))


    async def navigate(self, url: str) -> str:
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
        evaluated = Evaluated.model_validate(await self.page("Runtime.evaluate", {"expression": READ_EXPRESSION, "returnByValue": True}))
        if evaluated.exceptionDetails is not None:
            raise BrowserError(f"could not read the page: {evaluated.exceptionDetails.get('text', 'script error')}")
        return PageText.model_validate(evaluated.result.value)

    async def read(self, text_offset: int = 0) -> dict[str, Any]:
        page = await self.read_page()
        text = tidy_text(page.text)
        elements = self.mark_new(page.url, await self.elements())
        result: dict[str, Any] = {"url": page.url, "title": page.title, "text": text[text_offset : text_offset + TEXT_MAX]}
        if text_offset:
            result["text_offset"] = text_offset
        rest = len(text) - text_offset - TEXT_MAX
        if rest > 0:
            result["more_text"] = f"{rest} more characters: browser_read with text_offset={text_offset + TEXT_MAX}, or browser_find to look for something"
        result["elements"] = elements[:ELEMENTS_MAX]
        if len(elements) > ELEMENTS_MAX:
            result["more_elements"] = f"{len(elements) - ELEMENTS_MAX} more controls not listed: use browser_find to look for one by its name"
        return result

    async def dom_facts(self) -> DomFacts | None:
        try:
            snapshot, metrics = await asyncio.gather(
                self.page("DOMSnapshot.captureSnapshot", {"computedStyles": []}), self.page("Page.getLayoutMetrics")
            )
        except BrowserError:
            return None
        return parse_snapshot(snapshot, metrics)

    async def elements(self, layout: bool = False) -> list[dict[str, Any]]:
        return (await self.controls(layout))[0]

    async def controls(self, layout: bool = False) -> tuple[list[dict[str, Any]], tuple[float, float] | None]:
        raw, facts = await asyncio.gather(self.page("Accessibility.getFullAXTree"), self.dom_facts())
        tree = AxTree.model_validate(raw)
        elements: list[dict[str, Any]] = []
        for node in tree.nodes:
            role = role_of(node)
            if node.ignored or node.backendDOMNodeId is None or role == "RootWebArea":
                continue
            state = states_of(node)
            if not is_focusable(node) and not ("disabled" in state and role in CONTROL_ROLES):
                continue
            element: dict[str, Any] = {"ref": node.backendDOMNodeId, "role": role, "name": node.name.value if node.name else ""}
            if state:
                element["state"] = state
            known = facts.of(node.backendDOMNodeId) if facts is not None else None
            kind: str | None = None
            if role in TEXT_ROLES:
                kind = known.sensitive() if known is not None else await self.sensitive(node.backendDOMNodeId)
            if kind is not None:
                element["sensitive"] = kind
            if layout:
                element["box"] = known.box if known is not None else await self.box_of(node.backendDOMNodeId)
                element["filled"] = bool(known and known.filled and role in TEXT_ROLES)
            elements.append(element)
        return elements, (facts.viewport if facts is not None else None)

    def mark_new(self, url: str, elements: list[dict[str, Any]]) -> list[dict[str, Any]]:
        refs = frozenset(element["ref"] for element in elements)
        if self.seen is not None and self.seen[0] == url and refs != self.seen[1]:
            for element in elements:
                if element["ref"] not in self.seen[1]:
                    element["new"] = True
        self.seen = (url, refs)
        return elements

    async def find(self, query: str) -> dict[str, Any]:
        words = query.lower().split()
        page = await self.read_page()
        elements = [element for element in await self.elements() if all(word in f"{element['name']} {element['role']}".lower() for word in words)]
        lines = [shorten(line.strip(), 300) for line in tidy_text(page.text).splitlines() if line.strip() and all(word in line.lower() for word in words)]
        result: dict[str, Any] = {"url": page.url, "elements": elements[:FIND_MAX], "lines": lines[:FIND_MAX]}
        if len(elements) > FIND_MAX or len(lines) > FIND_MAX:
            result["more"] = "more matches than shown: use more words"
        if not elements and not lines:
            result["found"] = f"nothing on this page matches {query!r}: scroll, open another page or try other words"
        return result

    async def sensitive(self, ref: int) -> str | None:
        return sensitive_kind(Described.model_validate(await self.page("DOM.describeNode", {"backendNodeId": ref})).node)

    async def center_of(self, ref: int) -> tuple[float, float]:
        try:
            await self.page("DOM.scrollIntoViewIfNeeded", {"backendNodeId": ref})
            quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        except CdpError as exc:
            raise BrowserError(element_problem(ref, str(exc))) from exc
        return sum(quad[0::2]) / 4, sum(quad[1::2]) / 4

    async def check_actionable(self, ref: int, force: bool = False) -> None:
        try:
            resolved = Resolved.model_validate(await self.page("DOM.resolveNode", {"backendNodeId": ref}))
        except CdpError as exc:
            raise BrowserError(element_problem(ref, str(exc))) from exc
        except ValidationError:
            return
        called = await self.page(
            "Runtime.callFunctionOn",
            {"objectId": resolved.object.objectId, "functionDeclaration": ACTIONABLE_FUNCTION, "arguments": [{"value": force}], "returnByValue": True},
        )
        value = called.get("result", {}).get("value")
        if isinstance(value, dict) and isinstance(value.get("problem"), str):
            raise BrowserError(value["problem"])

    async def evaluate_value(self, expression: str) -> Any:
        evaluated = await self.page("Runtime.evaluate", {"expression": expression, "returnByValue": True})
        return None if "exceptionDetails" in evaluated else evaluated.get("result", {}).get("value")

    async def box_of(self, ref: int) -> tuple[float, float, float, float] | None:
        try:
            quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        except BrowserError:
            return None
        xs, ys = quad[0::2], quad[1::2]
        return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)

    async def click(self, ref: int, target: str | None = None, force: bool = False) -> None:
        x, y = await self.center_of(ref)
        await self.check_actionable(ref, force)
        await self.show_agent("click", at=(x, y), label=target)
        await self.tap(x, y)

    async def hover(self, ref: int, target: str | None = None) -> None:
        x, y = await self.center_of(ref)
        await self.show_agent("hover", at=(x, y), label=target)
        await self.page("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})

    async def tap(self, x: float, y: float) -> None:
        for kind in ("mousePressed", "mouseReleased"):
            await self.page("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1})

    async def type(self, ref: int, text: str, submit: bool, target: str | None = None) -> None:
        kind = await self.sensitive(ref)
        if kind is not None:
            raise BrowserError(
                f"that is a {kind} field: Osmo never types secrets. Ask the user to take over the browser and enter it themselves"
            )
        await self.check_actionable(ref)
        try:
            await self.page("DOM.focus", {"backendNodeId": ref})
        except CdpError as exc:
            raise BrowserError(element_problem(ref, str(exc))) from exc
        await self.show_agent("type", box=await self.box_of(ref), label=target, text=text)
        await self.page("Input.insertText", {"text": text})
        if submit:
            await self.press("Enter", "Enter", ENTER_KEY_CODE)

    async def press(self, key: str, code: str, key_code: int) -> None:
        text = "\r" if key == "Enter" else key if len(key) == 1 else None
        keys = {"key": key, "code": code, "windowsVirtualKeyCode": key_code}
        await self.page("Input.dispatchKeyEvent", {"type": "rawKeyDown" if text is None else "keyDown", **keys, **({} if text is None else {"text": text})})
        await self.page("Input.dispatchKeyEvent", {"type": "keyUp", **keys})

    async def go(self, delta: Literal[-1, 1]) -> str:
        history = NavigationHistory.model_validate(await self.page("Page.getNavigationHistory"))
        index = history.currentIndex + delta
        if not 0 <= index < len(history.entries):
            raise BrowserError("there is no page to go " + ("back to" if delta < 0 else "forward to"))
        loaded = self.cdp.expect("Page.loadEventFired", self.target)
        try:
            await self.page("Page.navigateToHistoryEntry", {"entryId": history.entries[index].id})
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(HISTORY_WAIT_SECONDS):
                    await loaded
        finally:
            loaded.cancel()
        return (await self.read_page()).url

    async def select(self, ref: int, option: str) -> dict[str, Any]:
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
        await self.show_agent("scroll", label=direction)
        sign = "" if direction == "down" else "-"
        await self.page("Runtime.evaluate", {"expression": f"window.scrollBy(0, {sign}window.innerHeight)"})

    async def scroll_to_text(self, text: str) -> bool:
        await self.show_agent("scroll", label="down")
        return await self.evaluate_value(SCROLL_TO_TEXT_EXPRESSION % json.dumps(text)) is True


    async def perform(self, action: Coroutine[Any, Any, Any], before: str, report: bool = True) -> dict[str, Any]:
        self.dialog_opened.clear()
        task = asyncio.create_task(action)
        opened = asyncio.create_task(self.dialog_opened.wait())
        try:
            await asyncio.wait({task, opened}, return_when=asyncio.FIRST_COMPLETED)
        except BaseException:
            task.cancel()
            raise
        finally:
            opened.cancel()
        if not task.done() and self.dialog is not None:
            self.pending = task
            return self.dialog_report()
        await task
        return await self.observe(before) if report else {}

    async def observe(self, before: str) -> dict[str, Any]:
        await asyncio.sleep(SETTLE_SECONDS)
        if self.adopting:
            await asyncio.gather(*tuple(self.adopting), return_exceptions=True)
        if self.dialog is not None:
            return self.dialog_report()
        deadline = time.monotonic() + SETTLE_MAX_SECONDS
        while await self.evaluate_value("document.readyState") in ("loading", "interactive") and time.monotonic() < deadline:
            await asyncio.sleep(WAIT_POLL_SECONDS)
        page = await self.read_page()
        outcome: dict[str, Any] = {"url": page.url, "title": page.title}
        if page.url != before:
            outcome["navigated"] = True
        elif self.seen is not None and self.seen[0] == page.url:
            fresh = [element for element in self.mark_new(page.url, await self.elements()) if element.get("new")]
            if fresh:
                outcome["new_elements"] = fresh[:20]
        return outcome

    def dialog_report(self) -> dict[str, Any]:
        dialog = self.dialog
        assert dialog is not None
        report: dict[str, Any] = {"kind": dialog.kind, "message": shorten(dialog.message, 500)}
        if dialog.kind == "prompt":
            report["default"] = dialog.default
        return {"dialog": report, "next": "the page is waiting for an answer: use browser_dialog to accept or dismiss it"}

    def take_notices(self) -> list[str]:
        notices, self.notices = self.notices, []
        return notices


    async def check_block(self, waiting: bool = False) -> Block | None:
        value = await self.evaluate_value(PROBE_EXPRESSION)
        block: Block | None = None
        if isinstance(value, dict):
            with contextlib.suppress(ValidationError):
                block = classify(Probe.model_validate(value))
        await self.show_block(block, waiting and block is not None)
        return block

    async def show_block(self, block: Block | None, waiting: bool = False) -> None:
        shown = None if block is None else {"kind": block.kind, "by": block.vendor, "reason": shorten(block.reason, 200), "waiting": waiting}
        current = self.props.block.model_dump() if self.props.block is not None else None
        self.block = block
        if shown != current:
            await self.patch({"block": shown})

    def set_control(self, user: bool) -> None:
        self.taken_over = user
        self.control.set()
        self.spawn(self.listen_for_sign_in())

    async def wait_for_user(self, block: Block | None, answered: asyncio.Future[Any]) -> str:
        if block is not None:
            await self.show_block(block, waiting=True)
        self.awaiting_user = True
        await self.listen_for_sign_in()
        try:
            return await self.wait_loop(block, answered)
        finally:
            self.awaiting_user = False
            if not self.closed:
                await self.listen_for_sign_in()

    async def wait_loop(self, block: Block | None, answered: asyncio.Future[Any]) -> str:
        deadline = time.monotonic() + HANDOFF_TIMEOUT_SECONDS
        took_over = self.taken_over
        while time.monotonic() < deadline:
            self.control.clear()
            changed: asyncio.Future[Any] = asyncio.ensure_future(self.control.wait())
            watched: set[asyncio.Future[Any]] = {changed, answered}
            try:
                await asyncio.wait(watched, timeout=HANDOFF_POLL_SECONDS, return_when=asyncio.FIRST_COMPLETED)
            finally:
                changed.cancel()
            took_over = took_over or self.taken_over
            if answered.done():
                return "answered"
            if took_over and not self.taken_over:
                return "handed_back"
            if block is not None and not self.taken_over and self.dialog is None:
                with contextlib.suppress(BrowserError):
                    if await self.check_block(waiting=True) is None:
                        return "cleared"
        return "timeout"


    async def fill_login(self, origin: str, username: str, password: SecretStr) -> list[str]:
        world = await self.page("Page.createIsolatedWorld", {"frameId": await self.main_frame(), "worldName": FILL_WORLD})
        called = await self.page(
            "Runtime.callFunctionOn",
            {
                "functionDeclaration": FILL_FUNCTION,
                "executionContextId": world.get("executionContextId"),
                "arguments": [{"value": origin}, {"value": username}, {"value": password.get_secret_value()}],
                "returnByValue": True,
            },
        )
        value = called.get("result", {}).get("value")
        if not isinstance(value, dict):
            raise BrowserError("could not fill the sign-in form")
        if value.get("problem") == "origin":
            raise BrowserError("the page is not the saved login's site (it may have moved): read the page again")
        filled = [str(field) for field in value.get("filled", []) if field in ("username", "password")]
        if not filled:
            raise BrowserError("the page has no sign-in field to fill: open the site's sign-in page first")
        await self.show_agent("type", label="Your saved login")
        return filled

    async def fill_secret(self, ref: int, origin: str, value: SecretStr, target: str) -> None:
        if await self.sensitive(ref) == "card":
            raise BrowserError("that is a card field: payment details are the user's to enter. Ask them to take over the browser")
        await self.check_actionable(ref)
        world = await self.page("Page.createIsolatedWorld", {"frameId": await self.main_frame(), "worldName": FILL_WORLD})
        try:
            resolved = await self.page("DOM.resolveNode", {"backendNodeId": ref, "executionContextId": world.get("executionContextId")})
        except CdpError as exc:
            raise BrowserError(element_problem(ref, str(exc))) from exc
        called = await self.page(
            "Runtime.callFunctionOn",
            {
                "functionDeclaration": SECRET_FUNCTION,
                "objectId": resolved.get("object", {}).get("objectId"),
                "arguments": [{"value": origin}, {"value": value.get_secret_value()}],
                "returnByValue": True,
            },
        )
        result = called.get("result", {}).get("value")
        problem = result.get("problem") if isinstance(result, dict) else "unknown"
        if problem is not None:
            raise BrowserError(SECRET_PROBLEMS.get(str(problem), "could not fill that field"))
        await self.show_agent("type", box=await self.box_of(ref), label=target)

    async def main_frame(self) -> str:
        tree = await self.page("Page.getFrameTree")
        frame_id = tree.get("frameTree", {}).get("frame", {}).get("id")
        if not isinstance(frame_id, str):
            raise BrowserError("could not find the page's frame")
        return frame_id

    async def watch_logins(self, session_id: str) -> None:
        if self.logins is None:
            return
        with contextlib.suppress(BrowserError):
            await self.cdp.call(
                "Page.addScriptToEvaluateOnNewDocument", {"source": SUBMIT_WATCH, "worldName": LOGIN_WORLD, "runImmediately": True}, session_id=session_id
            )
        if self.listening:
            await self.listen_on(session_id, True)

    async def listen_for_sign_in(self) -> None:
        want = self.logins is not None and (self.taken_over or self.awaiting_user) and not self.closed
        if want == self.listening:
            return
        self.listening = want
        for tab in tuple(self.tabs):
            await self.listen_on(tab.session_id, want)

    async def listen_on(self, session_id: str, on: bool) -> None:
        with contextlib.suppress(BrowserError):
            if on:
                await self.cdp.call("Runtime.enable", session_id=session_id)
                await self.cdp.call("Runtime.addBinding", {"name": LOGIN_BINDING, "executionContextName": LOGIN_WORLD}, session_id=session_id)
            else:
                await self.cdp.call("Runtime.removeBinding", {"name": LOGIN_BINDING}, session_id=session_id)
                await self.cdp.call("Runtime.disable", session_id=session_id)

    def on_login_submitted(self, params: dict[str, Any], session_id: str | None) -> None:
        if params.get("name") != LOGIN_BINDING or self.logins is None:
            return
        tab = self.tab_of(session_id)
        if tab is None or not (self.taken_over or self.awaiting_user):
            return
        try:
            sent = json.loads(str(params.get("payload") or ""))
        except ValueError:
            return
        if not isinstance(sent, dict):
            return
        origin = origin_of(str(sent.get("origin") or ""))
        if origin is None or origin != origin_of(tab.url or self.props.url or ""):
            return
        username, password = str(sent.get("username") or "")[:200], str(sent.get("password") or "")
        if not password:
            if username:
                self.first_step[origin] = username
            return
        username = username or self.first_step.get(origin, "")
        secret = SecretStr(password)
        if sent.get("newPassword") or self.logins.matches(origin, username, secret):
            return
        current = self.offer
        if current is not None and (current.origin, current.username, current.password.get_secret_value()) == (origin, username, password):
            return
        update = self.logins.find(origin, username) is not None
        self.offer = SaveOffer(id=secrets.token_hex(8), origin=origin, username=username, password=secret, update=update, expires=time.time() + OFFER_SECONDS)
        self.spawn(self.patch({"save_login": self.offer.shown()}))

    async def answer_offer(self, offer_id: str, save: bool) -> str:
        offer = self.offer
        if offer is None or offer.id != offer_id:
            return "gone"
        self.offer = None
        await self.patch({"save_login": None})
        if time.time() > offer.expires:
            return "gone"
        if not save or self.logins is None:
            return "dismissed"
        self.logins.save(offer.origin, offer.username, offer.password)
        return "saved"


    def on_dialog(self, params: dict[str, Any], session_id: str | None) -> None:
        if session_id is None or self.tab_of(session_id) is None:
            return
        opening = DialogOpening.model_validate(params)
        if opening.type in ("alert", "beforeunload"):
            what = "an alert" if opening.type == "alert" else "a leave-page warning"
            self.notices.append(f"the page showed {what} ({shorten(opening.message, 300)}); Osmo closed it")
            self.spawn(self.close_dialog(session_id))
            return
        self.dialog = OpenDialog(opening.type, opening.message, opening.defaultPrompt, session_id)
        self.dialog_opened.set()
        self.spawn(self.patch({"dialog": {"kind": opening.type, "message": shorten(opening.message, 300)}}))

    async def close_dialog(self, session_id: str) -> None:
        await self.cdp.call("Page.handleJavaScriptDialog", {"accept": True}, session_id=session_id)

    def on_dialog_closed(self, params: dict[str, Any], session_id: str | None) -> None:
        del params
        if self.dialog is not None and self.dialog.session_id == session_id:
            self.dialog = None
            self.spawn(self.patch({"dialog": None}))

    async def answer_dialog(self, accept: bool, text: str | None) -> dict[str, Any]:
        dialog = self.dialog
        if dialog is None:
            raise BrowserError("no dialog is open")
        params: dict[str, Any] = {"accept": accept}
        if text is not None and dialog.kind == "prompt":
            params["promptText"] = text
        before = self.tab_url()
        await self.cdp.call("Page.handleJavaScriptDialog", params, session_id=dialog.session_id)
        self.dialog = None
        await self.patch({"dialog": None})
        pending, self.pending = self.pending, None
        if pending is not None:
            with contextlib.suppress(TimeoutError, BrowserError):
                async with asyncio.timeout(DIALOG_SETTLE_SECONDS):
                    await pending
            pending.cancel()
        return {"answered": "accepted" if accept else "dismissed", **await self.observe(before)}


    def tab_of(self, session_id: str | None) -> Tab | None:
        return next((tab for tab in self.tabs if tab.session_id == session_id), None)

    @property
    def active_tab(self) -> Tab:
        return self.tab_of(self.target) or self.tabs[0]

    def tab_url(self) -> str:
        return self.active_tab.url or self.props.url or ""

    async def watch_tabs(self) -> None:
        self.cdp.on("Target.targetCreated", self.on_target_created)
        self.cdp.on("Target.targetInfoChanged", self.on_target_changed)
        self.cdp.on("Target.targetDestroyed", self.on_target_destroyed)
        self.cdp.on("Page.javascriptDialogOpening", self.on_dialog)
        self.cdp.on("Page.javascriptDialogClosed", self.on_dialog_closed)
        self.cdp.on("Runtime.bindingCalled", self.on_login_submitted)
        await self.cdp.call("Target.setDiscoverTargets", {"discover": True})

    def on_target_created(self, params: dict[str, Any], session_id: str | None) -> None:
        del session_id
        info = TargetEvent.model_validate(params).targetInfo
        known = {tab.target_id for tab in self.tabs}
        if info.type != "page" or info.targetId in known or info.openerId not in known:
            return
        adopt = asyncio.create_task(self.adopt(info.targetId, info.url))
        self.adopting.add(adopt)
        adopt.add_done_callback(self.adopting.discard)

    async def adopt(self, target_id: str, url: str) -> None:
        attached = AttachedTarget.model_validate(await self.cdp.call("Target.attachToTarget", {"targetId": target_id, "flatten": True}))
        await self.guard_tab(attached.sessionId)
        self.tab_numbers += 1
        tab = Tab(self.tab_numbers, target_id, attached.sessionId, url)
        self.tabs.append(tab)
        if self.attached and url.startswith(("http://", "https://")) and await self.guard.refusal(url) is not None:
            await self.cdp.call("Page.navigate", {"url": "about:blank"}, session_id=attached.sessionId)
        await self.switch(tab)
        await self.watch_logins(tab.session_id)
        self.notices.append(f"the page opened a new tab (tab {tab.number}{', ' + url if url and url != 'about:blank' else ''}): you are on it now")

    def on_target_changed(self, params: dict[str, Any], session_id: str | None) -> None:
        del session_id
        info = TargetEvent.model_validate(params).targetInfo
        tab = next((tab for tab in self.tabs if tab.target_id == info.targetId), None)
        if tab is None or (tab.url, tab.title) == (info.url, info.title):
            return
        tab.url, tab.title = info.url, info.title
        if len(self.tabs) > 1:
            self.spawn(self.patch({"tabs": self.tab_list()}))

    def on_target_destroyed(self, params: dict[str, Any], session_id: str | None) -> None:
        del session_id
        target_id = TargetDestroyed.model_validate(params).targetId
        tab = next((tab for tab in self.tabs if tab.target_id == target_id), None)
        if tab is None or len(self.tabs) == 1:
            return
        self.tabs.remove(tab)
        self.notices.append(f"tab {tab.number} closed itself")
        if tab.session_id == self.target:
            self.spawn(self.switch(self.tabs[-1]))
        else:
            self.spawn(self.patch({"tabs": self.tab_list()}))

    def tab_list(self) -> list[dict[str, Any]] | None:
        if len(self.tabs) < 2:
            return None
        return [
            {"id": tab.number, "title": shorten(tab.title or tab.url or "New tab", 80), "url": tab.url, "active": tab.session_id == self.target}
            for tab in self.tabs
        ]

    async def refresh_tabs(self) -> None:
        with contextlib.suppress(CdpError, ValidationError):
            listed = TargetList.model_validate(await self.cdp.call("Target.getTargets"))
            by_id = {info.targetId: info for info in listed.targetInfos}
            for tab in self.tabs:
                info = by_id.get(tab.target_id)
                if info is not None:
                    tab.url, tab.title = info.url, info.title

    async def current_tabs(self) -> list[dict[str, Any]]:
        await self.refresh_tabs()
        if len(self.tabs) > 1:
            await self.patch({"tabs": self.tab_list()})
        return self.tabs_report()

    def tabs_report(self) -> list[dict[str, Any]]:
        return [{"tab": tab.number, "url": tab.url, "title": tab.title, **({"current": True} if tab.session_id == self.target else {})} for tab in self.tabs]

    def tab_numbered(self, number: int) -> Tab:
        tab = next((tab for tab in self.tabs if tab.number == number), None)
        if tab is None:
            raise BrowserError(f"there is no tab {number}: the tabs are {', '.join(str(tab.number) for tab in self.tabs)}")
        return tab

    async def switch(self, tab: Tab) -> None:
        if tab.session_id != self.target:
            with contextlib.suppress(BrowserError):
                await self.page("Page.stopScreencast")
            self.target = tab.session_id
            self.seen = None
            await self.cdp.call("Target.activateTarget", {"targetId": tab.target_id})
            await self.page("Page.enable")
            await self.page("Page.startScreencast")
        patch: dict[str, Any] = {"tabs": self.tab_list()}
        if tab.url:
            patch.update({"url": tab.url, "rule": self.rules.decide(tab.url)})
        await self.patch(patch)

    async def open_tab(self, url: str) -> str:
        created = CreatedTarget.model_validate(await self.cdp.call("Target.createTarget", {"url": "about:blank"}))
        attached = AttachedTarget.model_validate(await self.cdp.call("Target.attachToTarget", {"targetId": created.targetId, "flatten": True}))
        await self.guard_tab(attached.sessionId)
        self.tab_numbers += 1
        tab = Tab(self.tab_numbers, created.targetId, attached.sessionId, "about:blank")
        self.tabs.append(tab)
        await self.switch(tab)
        await self.watch_logins(tab.session_id)
        return await self.navigate(url)

    async def close_tab(self, number: int) -> None:
        tab = self.tab_numbered(number)
        if len(self.tabs) == 1:
            raise BrowserError("that is the only tab: it stays open")
        self.tabs.remove(tab)
        await self.cdp.call("Target.closeTarget", {"targetId": tab.target_id})
        if tab.session_id == self.target:
            await self.switch(self.tabs[-1])
        else:
            await self.patch({"tabs": self.tab_list()})


    async def screenshot(self, marks: bool) -> tuple[str, list[dict[str, Any]]]:
        legend: list[dict[str, Any]] = []
        size = await self.css_viewport() if marks else None
        if size is not None:
            boxes: list[dict[str, Any]] = []
            for element in await self.elements(layout=True):
                box = element.pop("box")
                element.pop("filled")
                if box is None or box[2] < 2 or box[3] < 2 or box[0] + box[2] <= 0 or box[1] + box[3] <= 0 or box[0] >= size[0] or box[1] >= size[1]:
                    continue
                boxes.append({"ref": element["ref"], "x": box[0], "y": box[1], "w": box[2], "h": box[3]})
                legend.append(element)
                if len(boxes) >= MARKS_MAX:
                    break
            await self.evaluate_value(MARKS_EXPRESSION % json.dumps(boxes))
        try:
            shot = Screenshot.model_validate(await self.page("Page.captureScreenshot", {"format": "jpeg", "quality": 70}))
        except ValidationError as exc:
            raise BrowserError("the browser could not take a screenshot") from exc
        finally:
            if size is not None:
                await self.evaluate_value(UNMARK_EXPRESSION)
        return shot.data, legend


    async def css_viewport(self) -> tuple[float, float] | None:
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
        await self.show(WidgetUpdate(id=self.widget_id, patch={"agent": agent.model_dump(mode="json", exclude_none=True)}))


    def viewport_point(self, x: float, y: float) -> tuple[float, float]:
        if self.viewport is None or self.viewport.deviceWidth is None or self.viewport.deviceHeight is None:
            raise BrowserError("the browser has shown no frame yet, so a point on it is not known")
        return x * self.viewport.deviceWidth, y * self.viewport.deviceHeight

    async def drive(self, event: BrowserClick | BrowserScroll | BrowserKey) -> None:
        async with self.input_lock:
            if isinstance(event, BrowserKey):
                await self.press(event.key, event.code, event.keyCode)
                return
            x, y = self.viewport_point(event.x, event.y)
            if isinstance(event, BrowserClick):
                await self.tap(x, y)
            else:
                await self.page("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": event.deltaX, "deltaY": event.deltaY})


    async def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        relays = tuple(self.relays)
        for relay in relays:
            relay.cancel()
        await asyncio.gather(*relays, return_exceptions=True)
        if self.drain is not None:
            self.drain.cancel()
        if self.process is None:
            for tab in self.tabs:
                with contextlib.suppress(BrowserError, OSError):
                    async with asyncio.timeout(2):
                        await self.cdp.call("Target.closeTarget", {"targetId": tab.target_id})
            await self.cdp.close()
            return
        await self.cdp.close()
        kill_group(self.process)
        await self.process.wait()
        if self.profile is not None:
            forget_profile(self.profile, self.keep_profile)


def forget_profile(profile: Path, keep: bool) -> None:
    if keep:
        (profile / OWNER_FILE).unlink(missing_ok=True)
    else:
        shutil.rmtree(profile, ignore_errors=True)


FRAME_MEDIA_TYPES = (("/9j/", "image/jpeg"), ("iVBORw0KGgo", "image/png"), ("UklGR", "image/webp"))
ENTER_KEY_CODE = 13
READ_EXPRESSION = "({url: location.href, title: document.title, text: document.body ? document.body.innerText : ''})"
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
    attributes = dict(zip(node.attributes[0::2], node.attributes[1::2], strict=False))
    if node.nodeName.upper() == "INPUT" and attributes.get("type", "").lower() == "password":
        return "password"
    tokens = attributes.get("autocomplete", "").lower().split()
    return next((SENSITIVE_AUTOCOMPLETE[token] for token in tokens if token in SENSITIVE_AUTOCOMPLETE), None)


def clamp(value: float) -> float:
    return min(1.0, max(0.0, value))


def page_box(box: tuple[float, float, float, float], width: float, height: float) -> PageBox | None:
    left, top = clamp(box[0] / width), clamp(box[1] / height)
    right, bottom = clamp((box[0] + box[2]) / width), clamp((box[1] + box[3]) / height)
    if right <= left or bottom <= top:
        return None
    return PageBox(x=left, y=top, w=right - left, h=bottom - top)


def shorten(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def frame_data_url(data: str) -> str:
    media_type = next((kind for prefix, kind in FRAME_MEDIA_TYPES if data.startswith(prefix)), None)
    if media_type is None:
        raise BrowserError("the browser sent a screencast frame in an unknown image format")
    return f"data:{media_type};base64,{data}"


def role_of(node: AxNode) -> str:
    return str(node.role.value) if node.role else ""


def is_focusable(node: AxNode) -> bool:
    return any(prop.name == "focusable" and prop.value.value is True for prop in node.properties)


CONTROL_ROLES = frozenset({"button", "link", "checkbox", "radio", "switch", "menuitem", "tab", "option", *TEXT_ROLES, "listbox", "slider"})
AX_STATES = ("disabled", "required", "focused", "selected")


def states_of(node: AxNode) -> list[str]:
    state: list[str] = []
    for prop in node.properties:
        value = prop.value.value
        if prop.name in AX_STATES and value is True:
            state.append(prop.name)
        elif prop.name in ("checked", "pressed") and value in (True, "true", "mixed"):
            state.append("mixed" if value == "mixed" else prop.name)
        elif prop.name == "expanded" and isinstance(value, bool):
            state.append("expanded" if value else "collapsed")
    return state


def tidy_text(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        line = line.rstrip()
        if line or (lines and lines[-1]):
            lines.append(line)
    return "\n".join(lines).strip("\n")


def element_problem(ref: int, error: str) -> str:
    if "No node" in error or "not found" in error or "Could not find node" in error:
        return f"element {ref} is no longer on the page (it changed): browser_read again for fresh refs"
    if "box model" in error:
        return f"element {ref} is not visible on the page (hidden, or in a closed menu): browser_read again, or open what holds it first"
    return f"could not reach element {ref}: {error}"


ACTIONABLE_FUNCTION = """function (force) {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return {};
  if (el.disabled === true || el.getAttribute('aria-disabled') === 'true')
    return {problem: 'that element is disabled: something else on the page probably has to be done first (browser_read again to see what)'};
  if (force) return {};
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0)
    return {problem: 'that element is not visible (it has no size): it may be in a closed menu or a hidden section; open that first, or pass force'};
  const view = el.ownerDocument.defaultView;
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight) return {};
  const root = el.getRootNode();
  const top = (root.elementFromPoint ? root : el.ownerDocument).elementFromPoint(x, y);
  if (!top || top === el || el.contains(top) || top.contains(el)) return {};
  const label = top.closest('label');
  if (label && el.labels && Array.from(el.labels).includes(label)) return {};
  const what = (top.getAttribute('aria-label') || top.innerText || top.tagName.toLowerCase()).trim().replace(/\\s+/g, ' ').slice(0, 80);
  return {problem: 'that element is covered by another one ("' + what + '"): a popup, cookie banner or overlay is in the way. Close it first (or browser_press Escape), or pass force to click anyway'};
}"""
SCROLL_TO_TEXT_EXPRESSION = """(() => {
  const wanted = %s.toLowerCase();
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || !node.textContent.toLowerCase().includes(wanted)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    el.scrollIntoView({block: 'center'});
    return true;
  }
  return false;
})()"""
MARKS_EXPRESSION = """(() => {
  document.getElementById('__osmo_marks')?.remove();
  const layer = document.createElement('div');
  layer.id = '__osmo_marks';
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  for (const m of %s) {
    const box = document.createElement('div');
    box.style.cssText = `position:fixed;left:${m.x}px;top:${m.y}px;width:${m.w}px;height:${m.h}px;outline:2px solid #4f46e5;outline-offset:-1px;border-radius:3px`;
    const tag = document.createElement('span');
    tag.textContent = String(m.ref);
    tag.style.cssText = 'position:absolute;left:-2px;top:-16px;font:600 11px/14px system-ui,sans-serif;color:#fff;background:#4f46e5;padding:0 4px;border-radius:3px';
    box.appendChild(tag);
    layer.appendChild(box);
  }
  document.documentElement.appendChild(layer);
  return true;
})()"""
UNMARK_EXPRESSION = "(() => { document.getElementById('__osmo_marks')?.remove(); return true; })()"


FILL_FUNCTION = r"""function (origin, username, password) {
  if (location.origin !== origin) return { problem: 'origin' };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly;
  };
  const texty = (el) => ['text', 'email', 'tel', ''].includes(el.type);
  const named = (el) => /username|email/.test(el.autocomplete || '') ||
    /user|login|email|account|identifier|phone/i.test([el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' '));
  const inputs = [...document.querySelectorAll('input')].filter(visible);
  const pass = inputs.find((el) => el.type === 'password' && !/new-password/.test(el.autocomplete || ''));
  let user = null;
  if (pass) {
    const before = inputs.slice(0, inputs.indexOf(pass)).filter(texty);
    user = before.filter(named).pop() || before.pop() || null;
  } else {
    user = inputs.filter(texty).find(named) || null;
  }
  const set = (el, value) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const filled = [];
  if (user && username) { set(user, username); filled.push('username'); }
  if (pass) { set(pass, password); filled.push('password'); }
  return { filled };
}"""

SECRET_FUNCTION = r"""function (origin, value) {
  if (location.origin !== origin) return { problem: 'origin' };
  if (!(this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement)) return { problem: 'field' };
  if (this.disabled || this.readOnly) return { problem: 'locked' };
  const kind = this instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  this.focus();
  Object.getOwnPropertyDescriptor(kind, 'value').set.call(this, value);
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return {};
}"""

SECRET_PROBLEMS = {
    "origin": "the page is not the site the secret was given for (it may have moved): read the page again",
    "field": "that is not a text field: give the ref of the field to fill",
    "locked": "that field is disabled or read-only",
}

SUBMIT_WATCH = r"""(() => {
  if (globalThis.__osmoLoginWatch) return;
  globalThis.__osmoLoginWatch = true;
  const texty = (el) => ['text', 'email', 'tel'].includes(el.type) && el.value;
  const tell = (root) => {
    root = root || document;
    const binding = globalThis.osmoLoginSubmitted;
    if (typeof binding !== 'function') return;
    const inputs = [...root.querySelectorAll('input')];
    const pass = inputs.find((el) => el.type === 'password' && el.value);
    const before = pass ? inputs.slice(0, inputs.indexOf(pass)).filter(texty) : inputs.filter(texty);
    const user = before.pop();
    if (!pass && !user) return;
    binding(JSON.stringify({
      origin: location.origin,
      username: user ? user.value : '',
      password: pass ? pass.value : '',
      newPassword: !!pass && /new-password/.test(pass.autocomplete || ''),
    }));
  };
  document.addEventListener('submit', (event) => tell(event.target), true);
  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest && event.target.closest('button, input[type=submit]');
    if (button) tell(button.form || button.closest('form'));
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target && event.target.tagName === 'INPUT') tell(event.target.form);
  }, true);
})();"""
