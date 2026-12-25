"""Jev on web pages: the thread's browser as a `Desktop` for computer_use's `Pilot`, read and driven through the page's
accessibility tree.

The background agent hands a whole goal on a page to `browser_do` ("search for flights to Lisbon on the 3rd", "fill
the contact form with this text"). The pilot runs it the way it runs a goal on the user's screen: look, let a driver
(Jev first, ~0.25 s a step) pick the next step from the page's controls, do it, wait for the page to settle, look
again. The page is never the user's screen: it is Osmo's own browser, so nothing moves the user's mouse and the
user can keep working while it runs (they watch it in the browser widget).

- A look (`observe`) is the page's accessibility tree joined to one DOM snapshot (two CDP calls side by side,
  browser/snapshot.py): each control with its ref, role, name, states ("checked", "expanded", "has text"; never the
  text typed into a field) and where it is in the viewport, plus the start of the page's visible text. This is the
  shape Vercel's agent-browser and browser-use give their models: the tree, not pixels.
- A step acts on a control by its ref through CDP (scrolled into view, checked it is not covered or disabled), the
  same calls the single-step browser tools make, so a step works on a control below the fold without scrolling first.
- The rules of the browser tools hold for every step: the user's site rules (a denied site is left at once), the
  network guard, no typing into secret fields (passwords, codes, cards stay the user's), no clicking through a bot
  check, and a dialog stops the run for the agent to answer. The run acts only on the site it was approved for (and
  the page the goal names); a click that leads to another site stops it, unless the user's rules allow that site.
"""

from __future__ import annotations

import secrets
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any, Literal

from symphony_server.browser.cdp import BrowserError
from symphony_server.browser.guard import site_of
from symphony_server.browser.session import PRESSABLE_KEYS, BrowserSession, clamp, shorten, tidy_text

# What the pilot reads as the app in front: there is one, Osmo's browser (a pid is required, never used).
BROWSER_APP = {"name": "Osmo browser", "bundle": "", "pid": 1}
# How much of the page's text a look carries, and how many controls.
PAGE_TEXT_MAX = 3000
CONTROLS_MAX = 250
# The desktop app's key names, as the page's keys (browser/session.py PRESSABLE_KEYS).
KEYS = {
    "enter": "Enter", "escape": "Escape", "tab": "Tab", "backspace": "Backspace", "space": "Space", "up": "ArrowUp",
    "down": "ArrowDown", "left": "ArrowLeft", "right": "ArrowRight", "pageup": "PageUp", "pagedown": "PageDown",
    "home": "Home", "end": "End",
}
SELECT_ALL = (
    "(() => { const el = document.activeElement;"
    " if (el && typeof el.select === 'function') { el.select(); return true; }"
    " return document.execCommand('selectAll'); })()"
)

Address = Callable[[BrowserSession, str], Awaitable[None]]


class PageDesktop:
    """The thread's browser as the pilot's desktop. `sites` are the sites the run was approved on; `check_address`
    refuses an address the agent may not open (browser/tools.py: not http(s), denied, or on the local network)."""

    def __init__(self, session: BrowserSession, sites: set[str | None], check_address: Address) -> None:
        self.session, self.check_address = session, check_address
        self.sites: set[str] = {site for site in sites if site}
        self.look = ""

    async def request(self, action: dict[str, Any]) -> dict[str, Any]:
        kind = action.get("action")
        if kind == "observe":
            return await self.observe()
        if kind == "screenshot":
            image, _ = await self.session.screenshot(marks=False)
            return {"image": image}
        if kind == "annotate":
            return {}  # Nothing to draw on: the user follows the page in the browser widget.
        # Opening the goal's page is checked by its own address (it may start from a blank page); every other step by
        # the page it acts on.
        before = await self.allowed_page(acting=kind != "open_url")
        if kind == "click":
            ref = self.ref(action)
            if ref is not None:
                await self.act(self.session.click(ref, target=action.get("label")), before)
            else:
                size = await self.session.css_viewport()
                if size is None:
                    raise BrowserError("could not measure the page to click on it")
                x, y = clamp(float(action["x"])) * size[0], clamp(float(action["y"])) * size[1]
                await self.session.show_agent("click", at=(x, y), label=action.get("label"))
                await self.act(self.session.tap(x, y), before)
        elif kind == "type":
            ref = self.ref(action)
            if ref is None:
                raise ValueError("click the field to type into first")
            await self.act(self.session.type(ref, str(action["text"]), submit=False, target=action.get("label")), before)
        elif kind == "key":
            await self.press([str(key) for key in action.get("keys", [])], before)
        elif kind == "scroll":
            direction: Literal["down", "up"] = "down" if int(action.get("amount", -1)) < 0 else "up"
            await self.session.scroll(direction)
        elif kind == "open_url":
            url = str(action.get("url", ""))
            await self.check_address(self.session, url)
            await self.session.show_agent("open", label=url)
            await self.session.navigate(url)
        elif kind == "open":
            raise ValueError("this is a web page in Osmo's browser: there is no app to open here")
        else:
            raise ValueError(f"{kind} cannot be done on a web page")
        await self.leave_if_denied()
        return {"ok": True, "via": "accessibility"}

    async def observe(self) -> dict[str, Any]:
        """The page as the pilot reads it (computer_use.screen.Observation)."""
        page = await self.session.read_page()
        controls, viewport = await self.session.controls(layout=True)
        width, height = viewport or (1.0, 1.0)
        elements: list[dict[str, Any]] = []
        for control in controls:
            box = control.get("box")
            if box is None or viewport is None or box[2] < 1 or box[3] < 1:
                continue  # Not laid out (hidden): nothing to click.
            left, top, w, h = box
            state = list(control.get("state", []))
            if control.get("filled"):
                state.append("has text")
            if control.get("sensitive"):
                state.append(f"{control['sensitive']} field, the user's to fill")
            if top + h <= 0 or top >= height or left + w <= 0 or left >= width:
                state.append("off screen")
            x0, y0 = clamp(left / width), clamp(top / height)
            x1, y1 = clamp((left + w) / width), clamp((top + h) / height)
            elements.append(
                {
                    "id": f"r{control['ref']}",
                    "role": shorten(str(control.get("role", "")), 40),
                    "label": shorten(str(control.get("name", "")), 200),
                    "rect": (x0, y0, max(x1 - x0, 0.0), max(y1 - y0, 0.0)),
                    "enabled": "disabled" not in state,
                    "focused": "focused" in state,
                    "state": shorten(", ".join(item for item in state if item not in ("disabled", "focused")), 200),
                }
            )
        self.look = secrets.token_hex(8)
        return {
            "app": BROWSER_APP,
            "window": shorten(f"{page.title} · {page.url}" if page.title else page.url, 300),
            "kind": "page",
            "elements": elements[:CONTROLS_MAX],
            "truncated": len(elements) > CONTROLS_MAX,
            "look": self.look,
            "page": shorten(tidy_text(page.text), PAGE_TEXT_MAX),
        }

    def ref(self, action: dict[str, Any]) -> int | None:
        """The page's ref for the control the action names ("r123"), or None."""
        ref = action.get("ref")
        if not isinstance(ref, str) or not ref.startswith("r") or not ref[1:].isdigit():
            return None
        return int(ref[1:])

    async def allowed_page(self, acting: bool = True) -> str:
        """The page's address, once it is one this run may act on (`acting`); BrowserError (the run stops) otherwise."""
        session = self.session
        if session.taken_over:
            raise BrowserError("the user has taken over the browser")
        if session.dialog is not None:
            raise BrowserError("a dialog is open on the page: answer it with browser_dialog")
        url = (await session.read_page()).url
        if not acting:
            return url
        rule = session.rules.decide(url)
        if rule == "deny":
            raise BrowserError(f"browsing {url} is not allowed by the user's site rules")
        if site_of(url) not in self.sites and rule != "allow":
            raise BrowserError(f"the page moved to {site_of(url) or url}, which this run was not approved for: run browser_do again there")
        block = await session.check_block()
        if block is not None and block.kind != "captcha":
            raise BrowserError(f"the page is a bot check, not the site ({block.reason}): call browser_handoff")
        return url

    async def act(self, action: Coroutine[Any, Any, Any], before: str) -> None:
        """Run a page action; a dialog it opens stops the run (the page waits for the agent's answer)."""
        result = await self.session.perform(action, before, report=False)
        if "dialog" in result:
            raise BrowserError(f"the page opened a {result['dialog'].get('kind', 'dialog')}: answer it with browser_dialog")

    async def press(self, keys: list[str], before: str) -> None:
        if keys == ["command", "a"] or keys == ["ctrl", "a"]:
            await self.session.evaluate_value(SELECT_ALL)
            return
        if len(keys) != 1 or keys[0] not in KEYS:
            raise ValueError(f"{'+'.join(keys)} is not a key a web page takes here")
        key = KEYS[keys[0]]
        code, key_code = PRESSABLE_KEYS[key]
        await self.session.show_agent("key", label=key)
        await self.act(self.session.press(" " if key == "Space" else key, code, key_code), before)

    async def leave_if_denied(self) -> None:
        """After a step: a page on a denied site is left at once (as the browser tools do)."""
        landed = (await self.session.read_page()).url
        if self.session.rules.decide(landed) == "deny":
            await self.session.navigate("about:blank")
            raise BrowserError(f"that led to {site_of(landed) or landed}, which the user's site rules block")
