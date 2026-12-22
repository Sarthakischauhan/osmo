"""When a site stops the agent browser: telling bot checks and block pages apart from ordinary pages, handing them to
the user (browser_handoff) and carrying on, driving a browser that is already running (the user's own Chrome), and
signing requests for Web Bot Auth."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import stat
from pathlib import Path
from typing import Any

import httpx
import pytest
from core_harness import EventSink, HumanInteraction
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from test_browser import (  # noqa: F401  (chrome is a fixture)
    PAGE,
    FakeChrome,
    Shown,
    chrome,
    sessions_for,
    settle,
    use,
)

import symphony_server.browser.session as browser_session
from symphony_server.agent.collab import OSMO_SETTLED
from symphony_server.browser.blocks import Block, Probe, classify
from symphony_server.browser.botauth import (
    BotAuth,
    authority,
    keygen,
    load_bot_auth,
    thumbprint,
)
from symphony_server.browser.chrome import (
    BrowserUnavailable,
    devtools_endpoint,
    own_chrome_endpoint,
)
from symphony_server.browser.sessions import RUN_BROWSER, BrowserSessions
from symphony_server.browser.tools import browser_tools
from symphony_server.turn_events import activity_label
from symphony_server.widgets import WidgetBoard

SITE = "https://shop.example/cart"


def probe(**fields: Any) -> Probe:
    return Probe.model_validate({"url": SITE, "title": "Cart", "text": "Your cart\nBoots $80", "status": 200, **fields})


# ------------------------------------------------------------ telling a bot check from a page


def test_a_cloudflare_interstitial_is_a_challenge() -> None:
    block = classify(probe(title="Just a moment...", text="Verifying you are human. This may take a few seconds.", status=403, markers=["cf-challenge"]))
    assert block == Block(kind="challenge", vendor="Cloudflare", reason="Cloudflare wants to check that a person is using the browser (HTTP 403)")
    assert "browser_handoff" in block.report()["next"]


def test_other_vendors_checks_and_block_pages() -> None:
    held = classify(probe(title="Access to this page has been denied", text="Press & Hold to confirm you are a human (and not a bot).", status=403))
    assert held is not None and held.vendor == "HUMAN (PerimeterX)" and held.kind == "challenge"
    akamai = classify(probe(title="Access Denied", text="Access Denied You don't have permission to access \"http://shop.example/\" on this server. Reference #18", status=403))
    assert akamai is not None and akamai.vendor == "Akamai" and akamai.kind == "blocked"
    imperva = classify(probe(title="", text="Pardon Our Interruption As you were browsing something about your browser made us think you were a bot."))
    assert imperva is not None and imperva.vendor == "Imperva"
    datadome = classify(probe(title="shop.example", text="", status=403, frames=["https://geo.captcha-delivery.com/captcha/?initialCid=x"]))
    assert datadome is not None and datadome.vendor == "DataDome" and datadome.kind == "challenge"
    limited = classify(probe(title="", text="Too many requests", status=429))
    assert limited is not None and limited.kind == "blocked" and "HTTP 429" in limited.reason


def test_a_captcha_on_a_working_page_is_reported_but_does_not_stop_the_page() -> None:
    login = classify(probe(title="Sign in", text="Email Password Sign in", frames=["https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile/if/ov2/av0/rcv/abc"]))
    assert login == Block(kind="captcha", vendor="Cloudflare Turnstile", reason="the page asks for a Cloudflare Turnstile CAPTCHA")
    recaptcha = classify(probe(markers=["g-recaptcha"]))
    assert recaptcha is not None and recaptcha.kind == "captcha" and recaptcha.vendor == "reCAPTCHA"


def test_ordinary_pages_are_not_taken_for_checks() -> None:
    assert classify(probe()) is None
    # An invisible reCAPTCHA (only its badge shows) needs nothing from the user.
    assert classify(probe(frames=["https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=invisible"])) is None
    # A long article about CAPTCHAs, and a page that says "access denied" but loaded fine, are pages.
    article = "How CAPTCHAs work. Verify you are human, they say. " + "More words. " * 300
    assert classify(probe(title="How CAPTCHAs work", text=article)) is None
    assert classify(probe(title="Help: access denied errors", text="If you see access denied, sign in again.")) is None
    # Not a web page at all.
    assert classify(probe(url="about:blank", title="Just a moment...")) is None


# ------------------------------------------------------------ the tools on a blocked page (fake CDP endpoint)


class Page:
    """What the fake page shows, changeable while a tool runs (the user gets past the check)."""

    def __init__(self, title: str, text: str, status: int = 200, markers: list[str] | None = None) -> None:
        self.title, self.text, self.status, self.markers = title, text, status, markers or []

    def evaluate(self, params: dict[str, Any]) -> dict[str, Any]:
        expression = params["expression"]
        if "markers" in expression:
            value = {"url": SITE, "title": self.title, "text": self.text, "status": self.status, "frames": [], "markers": self.markers}
            return {"result": {"value": value}}
        if "location.href" in expression:
            return {"result": {"value": {"url": SITE, "title": self.title, "text": self.text}}}
        return {"result": {"value": "complete" if expression == "document.readyState" else True}}

    def clear(self) -> None:
        self.title, self.text, self.status, self.markers = "Cart", "Your cart\nBoots $80", 200, []


def challenge() -> Page:
    return Page("Just a moment...", "Verifying you are human.", 403, ["cf-challenge"])


def human_sink() -> EventSink:
    """A run's sink whose questions wait for an answer, as in a real run."""
    sink = EventSink()
    sink.interaction = HumanInteraction(sink)
    return sink


async def handoff(sessions: BrowserSessions, sink: EventSink, **args: Any) -> dict[str, Any]:
    tool = next(tool for tool in browser_tools(sessions) if tool.name == "browser_handoff")
    result: dict[str, Any] = json.loads(await tool.execute(sink=sink, args=args))
    return result


async def asked(sink: EventSink) -> dict[str, Any]:
    """The question browser_handoff put to the user, once it is out."""
    for _ in range(500):
        found = [event.payload for event in sink.events if event.event_type == "question_asked"]
        if found:
            return found[-1]
        await asyncio.sleep(0.01)
    raise AssertionError("no question was asked")


@pytest.fixture(autouse=True)
def quick_handoff(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(browser_session, "HANDOFF_POLL_SECONDS", 0.02)


async def test_a_bot_check_is_reported_shown_and_cannot_be_clicked_through(chrome: FakeChrome) -> None:
    page = challenge()
    chrome.answers["Runtime.evaluate"] = page.evaluate
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-blocked")

    opened = await use(sessions, "browser_open", url=SITE)
    assert opened["blocked"]["kind"] == "challenge" and opened["blocked"]["by"] == "Cloudflare"
    assert "browser_handoff" in opened["blocked"]["next"]
    await settle(shown, "block", 1)
    assert [patch["block"] for patch in shown.updates() if "block" in patch][-1] == {
        "kind": "challenge", "by": "Cloudflare", "reason": "Cloudflare wants to check that a person is using the browser (HTTP 403)", "waiting": False,
    }
    clicked = await use(sessions, "browser_click", ref=3, target="the checkbox")
    assert clicked["error"].startswith("the page is a bot check") and "Input.dispatchMouseEvent" not in chrome.methods()
    await sessions.close_all()


async def test_handoff_waits_for_the_user_to_get_past_the_check_and_closes_its_question(chrome: FakeChrome) -> None:
    page = challenge()
    chrome.answers["Runtime.evaluate"] = page.evaluate
    sessions, shown = sessions_for(chrome)
    RUN_BROWSER.set("thread-handoff")
    await use(sessions, "browser_open", url=SITE)
    sink = human_sink()

    waiting = asyncio.create_task(handoff(sessions, sink, reason="bot_check"))
    question = await asked(sink)
    assert question["kind"] == "handoff" and question["choices"] == ["Done", "Skip it"]
    assert question["question"].startswith("shop.example: Cloudflare wants to check that a person is using the browser")
    assert "Take over" in question["question"]
    await settle(shown, "block", 2)
    assert [patch["block"] for patch in shown.updates() if "block" in patch][-1]["waiting"] is True
    assert not waiting.done()

    page.clear()  # the user got through
    result = await asyncio.wait_for(waiting, 5)
    assert result == {"done": True, "url": SITE, "title": "Cart", "next": "read the page and carry on"}
    settled = [event.payload for event in sink.events if event.event_type == OSMO_SETTLED]
    assert settled == [{"request_id": question["request_id"], "answer": "Done: you're through"}]
    assert [patch["block"] for patch in shown.updates() if "block" in patch][-1] is None
    await sessions.close_all()


async def test_handoff_ends_when_the_user_hands_the_browser_back_or_skips(chrome: FakeChrome) -> None:
    page = Page("Sign in", "Email Password")
    chrome.answers["Runtime.evaluate"] = page.evaluate
    sessions, _ = sessions_for(chrome)
    RUN_BROWSER.set("thread-sign-in")
    await use(sessions, "browser_open", url=SITE)

    sink = human_sink()
    waiting = asyncio.create_task(handoff(sessions, sink, reason="sign_in", note="sign in to your shop account"))
    question = await asked(sink)
    assert question["question"] == (
        "On shop.example, I need you to sign in to your shop account. Could you do it in the browser (Take over, then hand it back)? "
        "I'll carry on once you're done."
    )
    await sessions.take_over("thread-sign-in", True)
    await asyncio.sleep(0.1)
    assert not waiting.done()
    await sessions.take_over("thread-sign-in", False)
    assert (await asyncio.wait_for(waiting, 5))["done"] is True

    sink = human_sink()
    waiting = asyncio.create_task(handoff(sessions, sink, reason="other", note="pick a seat"))
    question = await asked(sink)
    assert sink.interaction.answer(question["request_id"], "Skip it")
    assert (await asyncio.wait_for(waiting, 5))["skipped"] is True
    # A bot check that is not there needs no one.
    assert (await handoff(sessions, human_sink(), reason="bot_check"))["done"] is True
    await sessions.close_all()


def test_handoff_is_labelled_for_the_user() -> None:
    assert activity_label("browser_handoff", {"reason": "bot_check"}) == "Waiting for you to get past the site's check"
    assert activity_label("browser_handoff", {"reason": "sign_in"}) == "Waiting for you to sign in"


# ------------------------------------------------------------ driving a browser that is already running


def test_own_chrome_is_found_by_its_devtools_active_port(tmp_path: Path) -> None:
    with pytest.raises(BrowserUnavailable, match="chrome://inspect/#remote-debugging"):
        own_chrome_endpoint("darwin", tmp_path)
    folder = tmp_path / "Library/Application Support/Google/Chrome"
    folder.mkdir(parents=True)
    (folder / "DevToolsActivePort").write_text("9333\n/devtools/browser/abc-123\n")
    assert own_chrome_endpoint("darwin", tmp_path) == "ws://127.0.0.1:9333/devtools/browser/abc-123"
    # A file that is not a port and a browser path is not trusted.
    (folder / "DevToolsActivePort").write_text("http://elsewhere.example\n/devtools/browser/x\n")
    with pytest.raises(BrowserUnavailable):
        own_chrome_endpoint("darwin", tmp_path)
    linux = tmp_path / ".config/chromium"
    linux.mkdir(parents=True)
    (linux / "DevToolsActivePort").write_text("9444\n/devtools/browser/lin\n")
    assert own_chrome_endpoint("linux", tmp_path) == "ws://127.0.0.1:9444/devtools/browser/lin"


async def test_a_devtools_address_is_resolved_to_its_websocket() -> None:
    assert await devtools_endpoint("wss://connect.browser.example/?token=t") == "wss://connect.browser.example/?token=t"

    def version(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/json/version"
        return httpx.Response(200, json={"webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/zz"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(version)) as client:
        assert await devtools_endpoint("http://127.0.0.1:9222", client) == "ws://127.0.0.1:9222/devtools/browser/zz"
    with pytest.raises(BrowserUnavailable, match="OSMO_BROWSER_CONNECT"):
        await devtools_endpoint("file:///etc/passwd")


async def test_a_connected_browser_gets_a_window_of_its_own_and_keeps_running(chrome: FakeChrome) -> None:
    endpoint = os.environ["FAKE_CHROME_URL"]
    sessions = BrowserSessions(None, WidgetBoard(), connect=endpoint)
    shown = Shown()
    sessions.show = shown.show
    RUN_BROWSER.set("thread-own")

    assert (await use(sessions, "browser_open", url=PAGE))["url"] == PAGE
    session = sessions.sessions["thread-own"]
    assert session.attached and session.process is None
    assert chrome.params("Target.createTarget")[0] == {"url": "about:blank", "newWindow": True}
    # Requests are held per tab (never the whole browser: those would be the user's own tabs).
    assert chrome.params("Fetch.enable") and "Page.navigate" in chrome.methods()
    await sessions.close("thread-own")
    assert chrome.params("Target.closeTarget") == [{"targetId": "T1"}]
    assert not chrome.args_file.exists()  # nothing was launched


# ------------------------------------------------------------ Web Bot Auth


def test_the_key_id_is_the_rfc_8037_thumbprint() -> None:
    # RFC 8037 appendix A.3.
    assert thumbprint({"crv": "Ed25519", "kty": "OKP", "x": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"}) == "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k"


def verify(public: Ed25519PublicKey, lines: list[str], signature_input: str, signature: str) -> None:
    parameters = signature_input.split("=", 1)[1]
    base = "\n".join([*lines, f'"@signature-params": {parameters}'])
    raw = base64.b64decode(signature.split("=", 1)[1].strip(":"))
    public.verify(raw, base.encode())


def test_requests_are_signed_as_the_agent_and_verify() -> None:
    key = Ed25519PrivateKey.generate()
    auth = BotAuth(key, "https://agent.osmo.example/")
    headers = auth.headers("https://Shop.Example:443/cart?x=1", now=1_700_000_000, nonce="n0")
    assert headers["Signature-Agent"] == '"https://agent.osmo.example"'
    assert headers["Signature-Input"] == (
        f'sig1=("@authority" "signature-agent");created=1700000000;expires=1700000060;keyid="{auth.keyid}";alg="ed25519";nonce="n0";tag="web-bot-auth"'
    )
    verify(key.public_key(), ['"@authority": shop.example', '"signature-agent": "https://agent.osmo.example"'], headers["Signature-Input"], headers["Signature"])
    assert authority("http://localhost:8080/") == "localhost:8080"

    body, served = auth.directory_response(now=1_700_000_000)
    assert json.loads(body) == {"keys": [auth.jwk]} and "d" not in auth.jwk
    assert served["Content-Type"] == "application/http-message-signatures-directory+json"
    assert 'tag="http-message-signatures-directory"' in served["Signature-Input"]
    verify(key.public_key(), ['"@authority";req: agent.osmo.example'], served["Signature-Input"], served["Signature"])

    with pytest.raises(ValueError, match="https:// origin"):
        BotAuth(key, "http://agent.osmo.example")


def test_keys_are_made_private_and_both_settings_are_needed(tmp_path: Path) -> None:
    made = keygen(tmp_path / "keys" / "osmo.pem")
    assert stat.S_IMODE((tmp_path / "keys" / "osmo.pem").stat().st_mode) == 0o600
    loaded = load_bot_auth(str(tmp_path / "keys" / "osmo.pem"), "https://agent.osmo.example")
    assert loaded is not None and loaded.keyid == made["keyid"]
    assert load_bot_auth(None, None) is None
    with pytest.raises(ValueError, match="both"):
        load_bot_auth(str(tmp_path / "keys" / "osmo.pem"), None)
    with pytest.raises(FileExistsError):
        keygen(tmp_path / "keys" / "osmo.pem")


async def test_the_agent_browser_signs_its_requests_when_set_up(chrome: FakeChrome) -> None:
    key = Ed25519PrivateKey.generate()
    sessions = BrowserSessions(str(chrome.executable), WidgetBoard(), signer=BotAuth(key, "https://agent.osmo.example"))
    sessions.show = Shown().show
    RUN_BROWSER.set("thread-signed")
    await use(sessions, "browser_open", url=PAGE)
    assert await chrome.request("https://cdn.example/app.js", "Script") == "Fetch.continueRequest"
    sent = {header["name"]: header["value"] for header in chrome.params("Fetch.continueRequest")[-1]["headers"]}
    assert sent["Signature-Agent"] == '"https://agent.osmo.example"' and sent["Signature"].startswith("sig1=:")
    verify(key.public_key(), ['"@authority": cdn.example', '"signature-agent": "https://agent.osmo.example"'], sent["Signature-Input"], sent["Signature"])
    await sessions.close_all()

