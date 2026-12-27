"""The agent browser: one CDP browser session per Osmo thread, driven by Osmo's browser tools and by the user.

`BrowserSessions` owns the sessions, keyed by thread id (the agent runs of a thread pass it to the tools through
`RUN_BROWSER`, set per run by agent.link.RunLink). A thread's first browser tool call launches a headless Chrome on a throwaway profile, shows an
`agent browser` widget on the thread's canvas and starts a CDP screencast: every frame Chrome sends becomes a
`widget.update` for that widget. The session outlives the run that opened it: later runs of the thread reuse
it and the widget keeps streaming between runs. It closes only on an explicit close (`BrowserSessions.close`, from
the widget's close button), when the thread's voice session ends, when it has sat idle for `IDLE_CLOSE_SECONDS`,
or when the server shuts down; closing kills Chrome, removes the profile and leaves the widget frozen on its last
frame. A thread's live agent runs hold its browser: the end of the voice session waits for them to finish, and
an idle browser is not closed while one runs.

The user can click, scroll and type into the page from the widget's fullscreen view (`BrowserSession.drive`); that
is the user's own input and needs no approval, unlike the agent's `browser_click` and `browser_type`. The widget's
Take over button hands the browser to the user (`BrowserSessions.take_over`): until they hand it back, every agent
browser tool refuses, so the user can log in or pay without the agent acting under them.

What the model sees of a page is its text and its controls; password, one-time-code and card fields are marked
`sensitive` and the agent cannot type into them (`sensitive_kind`), so secrets stay the user's to enter.
Per-domain rules (`browser_rules.DomainRules`) deny sites outright here and, through `BrowserApprovalPolicy`,
let the approval addon skip or force approval for clicks, typing and key presses by the site of the page.

Chrome starts headless on a throwaway profile by default; `visible` shows its window too, and `profile` (Osmo's
own persistent profile, opt-in) keeps logins between sessions for one thread at a time (others get a throwaway one).
With `connect` (OSMO_BROWSER_CONNECT) Osmo launches nothing: it drives a browser that is already running, such as the
user's own Chrome, in a window of the agent's own (see `BrowserSession.connect`).

Sites that challenge automated browsers (a "Just a moment..." page, a CAPTCHA) are not fooled or solved here: the
tools report the check (`browser.blocks`), and browser_handoff asks the user to get past it and waits for them.

Frames and the widget's render go on the event stream through `show` as unsaved events, not as run events: they are
only worth something while the browser is open, and core_server keeps every run event in memory for replay.
A client that reads the thread gets the open browser's widget with it (`BrowserSessions.live`).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from pathlib import Path

from osmo_server.agent.inputs import InputDesk
from osmo_server.agent.link import RUN_THREAD
from osmo_server.agent.secrets import SecretDesk
from osmo_server.browser.botauth import BotAuth
from osmo_server.browser.cdp import BrowserError
from osmo_server.browser.chrome import BrowserUnavailable
from osmo_server.browser.guard import DomainRules, NetworkGuard, site_of
from osmo_server.browser.session import BrowserSession, Show
from osmo_server.logins.store import LoginStore
from osmo_server.protocol import BrowserClick, BrowserKey, BrowserScroll, StreamEvent, WidgetUpdate
from osmo_server.widgets import BrowserProps, BrowserWidget, WidgetBoard, render_event

log = logging.getLogger("symphony.browser")

IDLE_CLOSE_SECONDS = 30 * 60
IDLE_CHECK_SECONDS = 60


class BrowserSessions:

    def __init__(
        self,
        executable: str | None,
        board: WidgetBoard,
        clock: Callable[[], float] = time.monotonic,
        *,
        profile: Path | None = None,
        visible: bool = False,
        rules: DomainRules = DomainRules(),
        guard: NetworkGuard | None = None,
        connect: str | None = None,
        signer: BotAuth | None = None,
        logins: LoginStore | None = None,
        inputs: InputDesk | None = None,
        secrets: SecretDesk | None = None,
    ) -> None:
        self.executable, self.board, self.clock, self.connect, self.signer = executable, board, clock, connect, signer
        self.logins = logins
        self.inputs = inputs if inputs is not None else InputDesk()
        self.secrets = secrets
        self.profile, self.visible, self.rules = profile, visible, rules
        self.guard = guard if guard is not None else NetworkGuard()
        self.sessions: dict[str, BrowserSession] = {}
        self.locks: dict[str, asyncio.Lock] = {}
        self.holds: dict[str, int] = {}
        self.ending: set[str] = set()
        self.show: Show = discard

    async def open(self, thread_id: str) -> BrowserSession:
        if self.executable is None and self.connect is None:
            raise BrowserUnavailable("no Chrome or Chromium was found: install one, or set OSMO_BROWSER_PATH to its executable")
        async with self.locks.setdefault(thread_id, asyncio.Lock()):
            session = self.sessions.get(thread_id)
            if session is not None and not session.usable:
                await self.close(thread_id)
                session = None
            if session is None:
                session = await self.start(thread_id, self.executable)
                self.sessions[thread_id] = session
            session.last_used = self.clock()
            return session

    async def start(self, thread_id: str, executable: str | None) -> BrowserSession:
        render = render_event(self.board, BrowserWidget(type="browser", props=BrowserProps(status="live")))

        async def show(event: StreamEvent) -> None:
            await self.show(thread_id, event)

        if self.connect is not None:
            session = await BrowserSession.connect(self.connect, render.widget.id, show, self.rules, self.guard)
        else:
            assert executable is not None
            in_use = any(session.keep_profile for session in self.sessions.values())
            profile = self.profile if self.profile is not None and not in_use else None
            session = await BrowserSession.launch(executable, render.widget.id, show, profile, self.visible, self.rules, self.guard)
        session.signer, session.logins = self.signer, self.logins
        try:
            await session.guard_network()
            await show(render)
            await session.start_screencast()
        except BaseException:
            await session.close()
            await show(WidgetUpdate(id=render.widget.id, patch={"status": "ended"}))
            raise
        return session

    def touch(self, thread_id: str) -> None:
        session = self.sessions.get(thread_id)
        if session is not None:
            session.last_used = self.clock()

    def widget_session(self, thread_id: str, widget_id: str) -> BrowserSession | None:
        session = self.sessions.get(thread_id)
        return session if session is not None and session.widget_id == widget_id else None

    async def drive(self, thread_id: str, event: BrowserClick | BrowserScroll | BrowserKey) -> None:
        session = self.widget_session(thread_id, event.id)
        if session is None:
            return
        self.touch(thread_id)
        try:
            await session.drive(event)
        except BrowserError as exc:
            log.warning("browser input failed: %s", exc)

    def hold(self, thread_id: str) -> None:
        self.holds[thread_id] = self.holds.get(thread_id, 0) + 1

    async def release(self, thread_id: str) -> None:
        left = self.holds.get(thread_id, 0) - 1
        if left > 0:
            self.holds[thread_id] = left
            return
        self.holds.pop(thread_id, None)
        if thread_id in self.ending:
            self.ending.discard(thread_id)
            await self.close(thread_id)
        else:
            self.touch(thread_id)

    async def end(self, thread_id: str) -> None:
        if self.holds.get(thread_id, 0) > 0:
            self.ending.add(thread_id)
        else:
            await self.close(thread_id)

    def resume(self, thread_id: str) -> None:
        self.ending.discard(thread_id)
        self.touch(thread_id)

    async def take_over(self, thread_id: str, user: bool) -> None:
        session = self.sessions.get(thread_id)
        if session is not None and session.usable:
            session.set_control(user)
            host = site_of(session.props.url)
            if user and host is not None:
                session.user_hosts.add(host)
            session.last_used = self.clock()
            await session.patch({"control": "user" if user else "agent"})

    def live(self, thread_id: str) -> list[StreamEvent]:
        session = self.sessions.get(thread_id)
        return [session.render()] if session is not None else []

    async def answer_offer(self, offer_id: str, save: bool) -> str:
        for session in tuple(self.sessions.values()):
            if session.offer is not None and session.offer.id == offer_id:
                return await session.answer_offer(offer_id, save)
        return "gone"

    async def close(self, thread_id: str) -> None:
        session = self.sessions.pop(thread_id, None)
        if session is not None:
            await session.close()
            await self.show(thread_id, WidgetUpdate(id=session.widget_id, patch={"status": "ended"}))

    async def reap_idle(self) -> None:
        for thread_id in tuple(self.sessions):
            async with self.locks.setdefault(thread_id, asyncio.Lock()):
                session = self.sessions.get(thread_id)
                if session is not None and not self.holds.get(thread_id) and self.clock() - session.last_used >= IDLE_CLOSE_SECONDS:
                    await self.close(thread_id)

    async def watch_idle(self) -> None:
        while True:
            await asyncio.sleep(IDLE_CHECK_SECONDS)
            await self.reap_idle()

    async def close_all(self) -> None:
        for thread_id in tuple(self.sessions):
            await self.close(thread_id)


async def discard(thread_id: str, event: StreamEvent) -> None:
    del thread_id, event


RUN_BROWSER = RUN_THREAD
