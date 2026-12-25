"""One launched Chrome with one page: the CDP calls the browser tools need, the user's own input and the screencast relay.

What the agent sees of a page and how it presses keys: its text, its controls, sensitive fields, screencast frames.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import secrets
import logging
import shutil
import time
from collections import deque
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import SecretStr, ValidationError

from symphony_server.browser.cdp import (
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
from symphony_server.browser.blocks import PROBE_EXPRESSION, Block, Probe, classify
from symphony_server.browser.botauth import BotAuth
from symphony_server.browser.snapshot import SENSITIVE_AUTOCOMPLETE, DomFacts, parse_snapshot
from symphony_server.logins import OFFER_SECONDS, LoginStore, SaveOffer, origin_of
from symphony_server.browser.chrome import OWNER_FILE, BrowserUnavailable, devtools_endpoint, drain, kill_group, listening_url, start_chrome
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
from symphony_server.widgets import BrowserAgent, BrowserBlock, BrowserDialog, BrowserProps, BrowserSaveLogin, BrowserTab, PageBox

log = logging.getLogger("symphony.browser")

# How long browser_back/forward wait for the page they go to, and the longest browser_wait.
HISTORY_WAIT_SECONDS = 10.0
WAIT_MAX_SECONDS = 10.0
WAIT_POLL_SECONDS = 0.25
# Every request Chrome makes, redirect hops included, is held until the guard has looked at it.
INTERCEPT_ALL = {"patterns": [{"urlPattern": "*", "requestStage": "Request"}]}
Show = Callable[[str, ServerEvent], Awaitable[None]]
# What the agent does that the widget draws over the page (BrowserAgent.kind).
AgentKind = Literal["click", "type", "scroll", "key", "open", "hover"]
# The longest label and typed text the widget shows of an agent action (BrowserAgent's limits).
AGENT_LABEL_MAX = 120
AGENT_TEXT_MAX = 200
# How much of a page's text one browser_read returns (the rest is read with `text_offset`), and how many of its
# controls: a long page would otherwise fill the model's context with one read (Vercel agent-browser's compact snapshot).
TEXT_MAX = 12000
ELEMENTS_MAX = 150
# How long an action waits for what it set off (a click's navigation, a menu opening) before it reports the page.
SETTLE_SECONDS = 0.3
SETTLE_MAX_SECONDS = 5.0
# How long answering a dialog waits for the action that opened it to finish.
DIALOG_SETTLE_SECONDS = 5.0
# The most elements a marked screenshot labels, and the most matches browser_find returns.
MARKS_MAX = 60
FIND_MAX = 30
# The number of identical steps on an unchanged page after which the agent is told it is going round in circles.
LOOP_REPEATS = 3
# How long Osmo waits for a running browser to accept its connection (the user's Chrome asks them first).
CONNECT_TIMEOUT_SECONDS = 60.0
# The worlds Osmo's own scripts run in (the page cannot reach them), and the binding a sign-in watcher calls.
FILL_WORLD = "osmo-fill"
LOGIN_WORLD = "osmo-logins"
LOGIN_BINDING = "osmoLoginSubmitted"
# How long browser_handoff waits for the user to get past a bot check, and how often it looks whether they have.
HANDOFF_TIMEOUT_SECONDS = 600.0
HANDOFF_POLL_SECONDS = 2.0


@dataclass
class Tab:
    """One page (tab) of the browser: its number for the agent, its CDP target and the session attached to it."""

    number: int
    target_id: str
    session_id: str
    url: str = ""
    title: str = ""


@dataclass
class OpenDialog:
    """A confirm or prompt the page opened and nobody has answered yet."""

    kind: str
    message: str
    default: str
    session_id: str


class BrowserSession:
    """One launched Chrome with one page: the CDP calls the tools need, and the screencast relay."""

    def __init__(
        self,
        process: asyncio.subprocess.Process | None,
        profile: Path | None,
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
        # The user took the browser over from the widget: agent tools refuse until they hand it back. `control`
        # is set each time that changes (browser_handoff waits on it).
        self.taken_over = False
        self.control = asyncio.Event()
        # The bot check or block on the agent's page as of the last look (shown on the widget), if any.
        self.block: Block | None = None
        # Signs the agent's requests for Web Bot Auth, when that is set up (set by BrowserSessions before guard_network).
        self.signer: BotAuth | None = None
        # The user's saved logins (browser_fill_login fills from them), an offer to save the login the user just
        # signed in with themselves, the user name of a sign-in's first step (by origin), and whether the agent is
        # waiting for the user to do a step (browser_handoff): only then, or while they have taken over, is a
        # sign-in theirs to save.
        self.logins: LoginStore | None = None
        self.offer: SaveOffer | None = None
        self.first_step: dict[str, str] = {}
        self.awaiting_user = False
        self.listening = False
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
        # The browser's tabs (the first is the page launch opened), the one the agent and the widget are on
        # being the one whose session is `target`.
        self.tabs: list[Tab] = [Tab(1, "", target)]
        self.tab_numbers = 1
        # Tabs being attached (a page opened a popup) that an action waits for before it reports what happened.
        self.adopting: set[asyncio.Task[None]] = set()
        # A confirm or prompt waiting for browser_dialog, the action it interrupted, and the event it opens with.
        self.dialog: OpenDialog | None = None
        self.pending: asyncio.Task[Any] | None = None
        self.dialog_opened = asyncio.Event()
        # What happened beside the agent's steps (an alert closed, a tab opened), told with its next tool result.
        self.notices: list[str] = []
        # The page and the refs of its controls as of the last look, to mark what is new on the next one.
        self.seen: tuple[str, frozenset[int]] | None = None
        # The agent's last steps on this browser (tool, arguments, page), to catch it going round in circles.
        self.steps: deque[tuple[str, str, str]] = deque(maxlen=LOOP_REPEATS)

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
        show: Callable[[ServerEvent], Awaitable[None]],
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
    ) -> BrowserSession:
        """Drive a browser that is already running (OSMO_BROWSER_CONNECT): the agent gets a window of its own in it and
        only ever touches the tabs it opened; closing the session closes those tabs, never the browser."""
        url = await devtools_endpoint(endpoint)
        try:
            cdp = await CdpConnection.open(url, open_timeout=CONNECT_TIMEOUT_SECONDS)
        except (OSError, TimeoutError) as exc:
            raise BrowserUnavailable(f"could not connect to the browser ({exc}): is it running, and did you allow Osmo?") from exc
        except Exception as exc:  # websockets' handshake errors (a refused or rejected connection)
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
        """A browser Osmo connected to (the user's own Chrome, or another running one) rather than launched."""
        return self.process is None

    @property
    def usable(self) -> bool:
        """The browser still runs and its DevTools connection is up."""
        return not self.closed and (self.process is None or self.process.returncode is None) and not self.cdp.reader.done()

    def render(self) -> WidgetRender:
        """The widget as it is now: what a client that connects to the thread again is shown (the agent's last
        action is not kept: it was a moment, not part of the page)."""
        return WidgetRender(widget=RenderedWidget(id=self.widget_id, type="browser", props=self.props.model_dump(mode="json", exclude_none=True)))

    async def guard_network(self) -> None:
        """Hold every request of the whole browser (pages, frames, workers, redirect hops) for `screen`.

        Fetch is enabled on the browser target, not the page, so service workers and popups are covered too. In a
        browser Osmo connected to, that would hold the user's own tabs as well, so there it is enabled on each of the
        agent's tabs instead (`guard_tab`)."""
        self.cdp.on("Fetch.requestPaused", self.on_request)
        if self.attached:
            await self.guard_tab(self.target)
        else:
            await self.cdp.call("Fetch.enable", INTERCEPT_ALL)

    async def guard_tab(self, session_id: str) -> None:
        """In a browser Osmo connected to: hold the requests of one of the agent's tabs for `screen`."""
        if self.attached:
            await self.cdp.call("Fetch.enable", INTERCEPT_ALL, session_id=session_id)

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
            proceed: dict[str, Any] = {"requestId": paused.requestId}
            if self.signer is not None and url.startswith(("http://", "https://")):
                # Web Bot Auth: say this is Osmo's agent, with a signature sites can check (never to pass as a person).
                headers = {**paused.request.headers, **self.signer.headers(url)}
                proceed["headers"] = [{"name": name, "value": value} for name, value in headers.items()]
            await self.cdp.call("Fetch.continueRequest", proceed, session_id=session_id)
            return
        if paused.resourceType == "Document":
            self.refused = reason
        log.info("browser request refused: %s", reason)
        await self.cdp.call("Fetch.failRequest", {"requestId": paused.requestId, "errorReason": "BlockedByClient"}, session_id=session_id)

    async def start_screencast(self) -> None:
        """Start relaying the page's frames and address to the widget."""
        self.cdp.on("Page.screencastFrame", self.on_frame)
        self.cdp.on("Page.frameNavigated", self.on_navigated)
        await self.watch_tabs()
        await self.page("Page.enable")
        await self.watch_logins(self.target)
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
        self.spawn(self.relay(frame, session_id))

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
        """Show one frame, then ack it (on the tab that sent it): Chrome sends the next frame only after the ack."""
        try:
            await self.patch({"frame": frame_data_url(frame.data)})
        finally:
            if not self.closed:
                await self.cdp.call("Page.screencastFrameAck", {"sessionId": frame.sessionId}, session_id=session_id)

    def on_navigated(self, params: dict[str, Any], session_id: str | None) -> None:
        """Show the main frame's new address and the rule for its site on the widget."""
        navigated = FrameNavigated.model_validate(params).frame
        tab = self.tab_of(session_id)
        if tab is not None and navigated.parentId is None:
            tab.url = navigated.url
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

    async def read(self, text_offset: int = 0) -> dict[str, Any]:
        """The page's text and controls. Nothing typed into a field is included (not even its AX value), and secret
        fields are marked `sensitive` so the model knows to leave them to the user.

        Compact, after Vercel's agent-browser snapshot: the text is tidied and capped at `TEXT_MAX` characters
        (`text_offset` reads on), at most `ELEMENTS_MAX` controls are listed (browser_find looks for others), a
        control's `state` (disabled, checked, expanded...) is given, and a control that was not there on the last
        look at the same page is marked `new` (a menu, a dialog or a result that just appeared)."""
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
        """The page's DOM in one call (browser/snapshot.py): every node's tag, attributes, whether it holds text and its
        box. None when the page cannot be snapshotted (the callers then ask node by node, as before)."""
        try:
            snapshot, metrics = await asyncio.gather(
                self.page("DOMSnapshot.captureSnapshot", {"computedStyles": []}), self.page("Page.getLayoutMetrics")
            )
        except BrowserError:
            return None
        return parse_snapshot(snapshot, metrics)

    async def elements(self, layout: bool = False) -> list[dict[str, Any]]:
        """The page's controls (see `controls`)."""
        return (await self.controls(layout))[0]

    async def controls(self, layout: bool = False) -> tuple[list[dict[str, Any]], tuple[float, float] | None]:
        """The controls of the page the agent can act on, from its accessibility tree: each with a ref, its role and
        name, its state when it has one and `sensitive` for a secret field. With `layout`, also its `box` (viewport CSS
        pixels, None when it has none) and `filled` (it holds text: never the text itself), for the pilot; and the viewport
        those boxes are in (CSS pixels, None when unknown).

        Two calls whatever the page's size: the accessibility tree and the DOM snapshot, side by side."""
        raw, facts = await asyncio.gather(self.page("Accessibility.getFullAXTree"), self.dom_facts())
        tree = AxTree.model_validate(raw)
        elements: list[dict[str, Any]] = []
        for node in tree.nodes:
            role = role_of(node)
            if node.ignored or node.backendDOMNodeId is None or role == "RootWebArea":
                continue
            state = states_of(node)
            # A disabled control cannot take focus, but the agent should still see that it is there and why it fails.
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
                # A checkbox's value ("on") is no text: only fields that take typing can hold some.
                element["filled"] = bool(known and known.filled and role in TEXT_ROLES)
            elements.append(element)
        return elements, (facts.viewport if facts is not None else None)

    def mark_new(self, url: str, elements: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Mark the controls that were not there on the last look at the same page `new`, and remember this look."""
        refs = frozenset(element["ref"] for element in elements)
        if self.seen is not None and self.seen[0] == url and refs != self.seen[1]:
            for element in elements:
                if element["ref"] not in self.seen[1]:
                    element["new"] = True
        self.seen = (url, refs)
        return elements

    async def find(self, query: str) -> dict[str, Any]:
        """The controls whose name (or role) holds every word of `query`, and the lines of the page's text that do
        (Vercel agent-browser's `find`, Stagehand's `observe`): a quick look-up without reading the whole page."""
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
        """What secret the element `ref` holds, or None."""
        return sensitive_kind(Described.model_validate(await self.page("DOM.describeNode", {"backendNodeId": ref})).node)

    async def center_of(self, ref: int) -> tuple[float, float]:
        """The middle of the element `ref`, scrolled into view; a BrowserError the agent can act on when the ref is
        stale (the page changed) or the element has no box (hidden)."""
        try:
            await self.page("DOM.scrollIntoViewIfNeeded", {"backendNodeId": ref})
            quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        except CdpError as exc:
            raise BrowserError(element_problem(ref, str(exc))) from exc
        return sum(quad[0::2]) / 4, sum(quad[1::2]) / 4

    async def check_actionable(self, ref: int, force: bool = False) -> None:
        """Fail with the reason, as Vercel's agent-browser does, when the element `ref` is disabled, hidden or covered
        by something else (a cookie banner, a modal): a click there would do nothing or hit the wrong thing.
        `force` skips the hidden and covered checks. Pages the check cannot run on are let through."""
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
        """The value of `expression` on the page, or None when it has none (or failed)."""
        evaluated = await self.page("Runtime.evaluate", {"expression": expression, "returnByValue": True})
        return None if "exceptionDetails" in evaluated else evaluated.get("result", {}).get("value")

    async def box_of(self, ref: int) -> tuple[float, float, float, float] | None:
        """The left, top, width and height of the element `ref` in viewport CSS pixels; None when it has no box."""
        try:
            quad = BoxModelResult.model_validate(await self.page("DOM.getBoxModel", {"backendNodeId": ref})).model.content
        except BrowserError:
            return None
        xs, ys = quad[0::2], quad[1::2]
        return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)

    async def click(self, ref: int, target: str | None = None, force: bool = False) -> None:
        """Click the middle of the element `ref` (the agent's click: the widget shows it, as `target`)."""
        x, y = await self.center_of(ref)
        await self.check_actionable(ref, force)
        await self.show_agent("click", at=(x, y), label=target)
        await self.tap(x, y)

    async def hover(self, ref: int, target: str | None = None) -> None:
        """Move the pointer over the element `ref` (opens hover menus and tooltips)."""
        x, y = await self.center_of(ref)
        await self.show_agent("hover", at=(x, y), label=target)
        await self.page("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})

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

    async def scroll_to_text(self, text: str) -> bool:
        """Scroll the first place the page shows `text` (any case) into the middle of the view (browser-use's
        scroll_to_text); whether it was found."""
        await self.show_agent("scroll", label="down")
        return await self.evaluate_value(SCROLL_TO_TEXT_EXPRESSION % json.dumps(text)) is True

    # ------------------------------------------------------------ after an action

    async def perform(self, action: Coroutine[Any, Any, Any], before: str, report: bool = True) -> dict[str, Any]:
        """Run an action, then report what it did to the page (browser-use's state after each action, agent-browser's
        diff): where the page is now, whether it navigated, controls that appeared, a tab or dialog it opened. When a
        confirm or prompt opens, the action is left waiting for browser_dialog (the page is stuck until it is answered).
        Without `report` it returns as soon as the action is done ({} unless a dialog opened): the pilot waits for the
        page to settle itself and looks again, so the tool's own settle and read would only cost it time."""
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
        """What the page is like once what an action set off has settled."""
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
        """The open dialog, as a tool result."""
        dialog = self.dialog
        assert dialog is not None
        report: dict[str, Any] = {"kind": dialog.kind, "message": shorten(dialog.message, 500)}
        if dialog.kind == "prompt":
            report["default"] = dialog.default
        return {"dialog": report, "next": "the page is waiting for an answer: use browser_dialog to accept or dismiss it"}

    def take_notices(self) -> list[str]:
        """What happened beside the agent's steps since it last heard (an alert closed, a tab opened)."""
        notices, self.notices = self.notices, []
        return notices

    # ------------------------------------------------------------ bot checks

    async def check_block(self, waiting: bool = False) -> Block | None:
        """The bot check, CAPTCHA or block page on the agent's page now (None for an ordinary page), shown on the widget."""
        value = await self.evaluate_value(PROBE_EXPRESSION)
        block: Block | None = None
        if isinstance(value, dict):
            with contextlib.suppress(ValidationError):
                block = classify(Probe.model_validate(value))
        await self.show_block(block, waiting and block is not None)
        return block

    async def show_block(self, block: Block | None, waiting: bool = False) -> None:
        """Put `block` (or nothing) on the widget, when it changed."""
        shown = None if block is None else {"kind": block.kind, "by": block.vendor, "reason": shorten(block.reason, 200), "waiting": waiting}
        current = self.props.block.model_dump() if self.props.block is not None else None
        self.block = block
        if shown != current:
            await self.patch({"block": shown})

    def set_control(self, user: bool) -> None:
        """The user took the browser over (`user`) or handed it back: tell whoever waits on it."""
        self.taken_over = user
        self.control.set()
        self.spawn(self.listen_for_sign_in())

    async def wait_for_user(self, block: Block | None, answered: asyncio.Future[str]) -> str:
        """Wait (browser_handoff) until the user has done their step: the page is no longer the bot check `block`
        (when there is one), they handed the browser back after taking it over, or they answered the question
        (`answered`: done, or skip). How it ended: "cleared", "handed_back", "answered" or "timeout"."""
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

    async def wait_loop(self, block: Block | None, answered: asyncio.Future[str]) -> str:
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

    # ------------------------------------------------------------ saved logins

    async def fill_login(self, origin: str, username: str, password: SecretStr) -> list[str]:
        """Put a saved login into the page's sign-in fields (which were filled: "username", "password"), in a world
        of Osmo's own, and only when the page's origin is `origin`. The password goes from the keychain to the page
        over CDP and nowhere else: not in the result, the widget, the logs or the agent's steps."""
        tree = await self.page("Page.getFrameTree")
        frame_id = tree.get("frameTree", {}).get("frame", {}).get("id")
        if not isinstance(frame_id, str):
            raise BrowserError("could not find the page's frame")
        world = await self.page("Page.createIsolatedWorld", {"frameId": frame_id, "worldName": FILL_WORLD})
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

    async def watch_logins(self, session_id: str) -> None:
        """Notice when the user signs in themselves on a tab (a form with a password sent), to offer saving it.
        The watcher runs in a world of Osmo's own, so the page can neither see it nor call it; it can tell Osmo only
        while the user is signing in (`listen_for_sign_in`)."""
        if self.logins is None:
            return
        with contextlib.suppress(BrowserError):
            await self.cdp.call(
                "Page.addScriptToEvaluateOnNewDocument", {"source": SUBMIT_WATCH, "worldName": LOGIN_WORLD, "runImmediately": True}, session_id=session_id
            )
        if self.listening:
            await self.listen_on(session_id, True)

    async def listen_for_sign_in(self) -> None:
        """Let the tabs' sign-in watchers reach Osmo while the user has the browser (or the agent waits for them),
        and not otherwise. The Runtime domain the binding needs is on only then: sites can notice it, and while the
        agent browses there is nothing of the user's to save."""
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
        """A tab's watcher saw a sign-in form sent. Only the user's own (they have the browser, or the agent waits
        for them), on the tab's own site, becomes an offer to save; the agent's fills never do."""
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
            return  # the same sign-in seen twice (its button's click, then the form's submit)
        update = self.logins.find(origin, username) is not None
        self.offer = SaveOffer(id=secrets.token_hex(8), origin=origin, username=username, password=secret, update=update, expires=time.time() + OFFER_SECONDS)
        self.spawn(self.patch({"save_login": self.offer.shown()}))

    async def answer_offer(self, offer_id: str, save: bool) -> str:
        """The user's answer to the offer to save a login: "saved", "dismissed", or "gone" (expired or not this one)."""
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

    # ------------------------------------------------------------ dialogs

    def on_dialog(self, params: dict[str, Any], session_id: str | None) -> None:
        """A page opened an alert, confirm, prompt or leave-page warning. Alerts and leave-page warnings are closed
        at once (they only tell); a confirm or prompt waits for the agent's browser_dialog, shown on the widget."""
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
        """A dialog went away (answered here, by the user, or by the page navigating)."""
        del params
        if self.dialog is not None and self.dialog.session_id == session_id:
            self.dialog = None
            self.spawn(self.patch({"dialog": None}))

    async def answer_dialog(self, accept: bool, text: str | None) -> dict[str, Any]:
        """Accept or dismiss the open confirm or prompt (typing `text` into a prompt), let the action that opened it
        finish, and report the page."""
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

    # ------------------------------------------------------------ tabs

    def tab_of(self, session_id: str | None) -> Tab | None:
        return next((tab for tab in self.tabs if tab.session_id == session_id), None)

    @property
    def active_tab(self) -> Tab:
        return self.tab_of(self.target) or self.tabs[0]

    def tab_url(self) -> str:
        return self.active_tab.url or self.props.url or ""

    async def watch_tabs(self) -> None:
        """Follow the browser's tabs (a page opening a popup or a target=_blank link) and its JavaScript dialogs."""
        self.cdp.on("Target.targetCreated", self.on_target_created)
        self.cdp.on("Target.targetInfoChanged", self.on_target_changed)
        self.cdp.on("Target.targetDestroyed", self.on_target_destroyed)
        self.cdp.on("Page.javascriptDialogOpening", self.on_dialog)
        self.cdp.on("Page.javascriptDialogClosed", self.on_dialog_closed)
        self.cdp.on("Runtime.bindingCalled", self.on_login_submitted)
        await self.cdp.call("Target.setDiscoverTargets", {"discover": True})

    def on_target_created(self, params: dict[str, Any], session_id: str | None) -> None:
        """A page one of the tabs opened: take it in as a tab and move to it (the agent is told)."""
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
            # Opened before Osmo could hold its requests (a popup in a connected browser): leave a page it may not open.
            await self.cdp.call("Page.navigate", {"url": "about:blank"}, session_id=attached.sessionId)
        await self.switch(tab)
        await self.watch_logins(tab.session_id)
        self.notices.append(f"the page opened a new tab (tab {tab.number}{', ' + url if url and url != 'about:blank' else ''}): you are on it now")

    def on_target_changed(self, params: dict[str, Any], session_id: str | None) -> None:
        """A tab's title or address changed: keep the widget's tab strip up to date."""
        del session_id
        info = TargetEvent.model_validate(params).targetInfo
        tab = next((tab for tab in self.tabs if tab.target_id == info.targetId), None)
        if tab is None or (tab.url, tab.title) == (info.url, info.title):
            return
        tab.url, tab.title = info.url, info.title
        if len(self.tabs) > 1:
            self.spawn(self.patch({"tabs": self.tab_list()}))

    def on_target_destroyed(self, params: dict[str, Any], session_id: str | None) -> None:
        """A tab closed by itself (window.close()): drop it, moving to another one if it was the agent's."""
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
        """The tabs as the widget shows them (none while there is only one)."""
        if len(self.tabs) < 2:
            return None
        return [
            {"id": tab.number, "title": shorten(tab.title or tab.url or "New tab", 80), "url": tab.url, "active": tab.session_id == self.target}
            for tab in self.tabs
        ]

    async def refresh_tabs(self) -> None:
        """Take each tab's title and address from Chrome: its change events can stop before a page sets its title."""
        with contextlib.suppress(CdpError, ValidationError):
            listed = TargetList.model_validate(await self.cdp.call("Target.getTargets"))
            by_id = {info.targetId: info for info in listed.targetInfos}
            for tab in self.tabs:
                info = by_id.get(tab.target_id)
                if info is not None:
                    tab.url, tab.title = info.url, info.title

    async def current_tabs(self) -> list[dict[str, Any]]:
        """The tabs as the agent sees them, fresh from Chrome (the widget's strip updated with them)."""
        await self.refresh_tabs()
        if len(self.tabs) > 1:
            await self.patch({"tabs": self.tab_list()})
        return self.tabs_report()

    def tabs_report(self) -> list[dict[str, Any]]:
        """The tabs as the agent sees them."""
        return [{"tab": tab.number, "url": tab.url, "title": tab.title, **({"current": True} if tab.session_id == self.target else {})} for tab in self.tabs]

    def tab_numbered(self, number: int) -> Tab:
        tab = next((tab for tab in self.tabs if tab.number == number), None)
        if tab is None:
            raise BrowserError(f"there is no tab {number}: the tabs are {', '.join(str(tab.number) for tab in self.tabs)}")
        return tab

    async def switch(self, tab: Tab) -> None:
        """Make `tab` the one the agent acts on and the widget shows."""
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
        """Open `url` in a new tab and move to it."""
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
        """Close a tab (never the last one), moving to another one if it was the agent's."""
        tab = self.tab_numbered(number)
        if len(self.tabs) == 1:
            raise BrowserError("that is the only tab: it stays open")
        self.tabs.remove(tab)
        await self.cdp.call("Target.closeTarget", {"targetId": tab.target_id})
        if tab.session_id == self.target:
            await self.switch(self.tabs[-1])
        else:
            await self.patch({"tabs": self.tab_list()})

    # ------------------------------------------------------------ screenshots

    async def screenshot(self, marks: bool) -> tuple[str, list[dict[str, Any]]]:
        """A JPEG of what the page shows now (base64), and with `marks` each visible control outlined and labelled
        with its ref (set-of-marks, as browser-use and Vercel's agent-browser annotate): the legend lists them."""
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
        """Stop relaying, kill Chrome and remove its profile (a browser Osmo connected to only loses the agent's
        tabs). Safe to call twice."""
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


# Roles of controls listed even while disabled (they cannot take focus then, but the agent should see them).
CONTROL_ROLES = frozenset({"button", "link", "checkbox", "radio", "switch", "menuitem", "tab", "option", *TEXT_ROLES, "listbox", "slider"})
# Accessibility states worth telling the agent, by the AX property that carries them.
AX_STATES = ("disabled", "required", "focused", "selected")


def states_of(node: AxNode) -> list[str]:
    """What state a control is in (disabled, checked, expanded or collapsed, ...): what a click would change."""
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
    """A page's text without trailing spaces and runs of blank lines (they cost the model tokens and say nothing)."""
    lines: list[str] = []
    for line in text.splitlines():
        line = line.rstrip()
        if line or (lines and lines[-1]):
            lines.append(line)
    return "\n".join(lines).strip("\n")


def element_problem(ref: int, error: str) -> str:
    """What a failed CDP call on the element `ref` means for the agent."""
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
# The set-of-marks overlay a marked screenshot is taken with, and removed right after.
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


# Fills a sign-in form with a saved login: the visible password field (not a new-password one) and the user name
# field before it (or, on a first step with no password field, the user name field alone). Only on `origin`.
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

# Watches for the user sending a sign-in form (a submit, a click on its button, Enter in its password field), and
# tells Osmo the site, user name and password through the binding: on a first step with no password, the user name.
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
