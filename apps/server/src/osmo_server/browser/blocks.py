"""Telling when a site has stopped the agent browser with a bot check, a CAPTCHA or a block page.

Sites behind Cloudflare, Akamai, DataDome, HUMAN (PerimeterX), Imperva or AWS WAF challenge browsers they think are
automated: a "Just a moment..." interstitial, a "Press & Hold" box, a CAPTCHA, or a plain 403 "Access denied". Osmo
does not try to look less automated or to solve the check (no stealth patches, no faked fingerprints, no CAPTCHA
solvers): like Operator and Claude in Chrome, it hands the check to the user and carries on once they are through.

`PROBE_EXPRESSION` gathers what the page shows (title, the start of its text, the document's HTTP status, the
check widgets and frames on it) and `classify` decides from that, in Python, so the rules can be tested without a
browser. It errs towards "not blocked": a false alarm interrupts the user for nothing.
"""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict

BlockKind = Literal["challenge", "captcha", "blocked"]


class Probe(BaseModel):
    """What `PROBE_EXPRESSION` sees on the page."""

    model_config = ConfigDict(extra="ignore")

    url: str = ""
    title: str = ""
    text: str = ""
    status: int | None = None
    # Visible frames' addresses (a check is usually a cross-origin frame) and the check markers found on the page.
    frames: list[str] = []
    markers: list[str] = []


class Block(BaseModel):
    """A bot check or block on the page: what it is, whose it is, and what the user (or agent) can do about it."""

    model_config = ConfigDict(extra="forbid")

    kind: BlockKind
    vendor: str
    reason: str

    def report(self) -> dict[str, str]:
        return {"kind": self.kind, "by": self.vendor, "reason": self.reason, "next": NEXT[self.kind]}


NEXT: dict[BlockKind, str] = {
    "challenge": (
        "This page is a bot check, not the site. Do not try to get past it yourself: call browser_handoff so the user "
        "can complete it, then carry on."
    ),
    "captcha": (
        "The page has a CAPTCHA. You can fill in the rest of the form, but never try to solve the CAPTCHA: call "
        "browser_handoff when it stands in your way."
    ),
    "blocked": (
        "The site refused this browser. Call browser_handoff once so the user can try (they may be able to get through "
        "in their own browser); if it still refuses, say so in your result and use another source."
    ),
}

# Frames that are a check widget, by address, and who runs them. An invisible reCAPTCHA (only its badge shows) is not
# one: the page works without the user.
FRAME_VENDORS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"challenges\.cloudflare\.com"), "Cloudflare Turnstile"),
    (re.compile(r"(google\.com|recaptcha\.net)/recaptcha/(api2|enterprise)/(anchor|bframe)(?!.*size=invisible)"), "reCAPTCHA"),
    (re.compile(r"hcaptcha\.com/captcha"), "hCaptcha"),
    (re.compile(r"captcha-delivery\.com"), "DataDome"),
    (re.compile(r"(arkoselabs|funcaptcha)\.com"), "Arkose Labs"),
    (re.compile(r"captcha\.awswaf\.com|awswaf\.com/.*captcha"), "AWS WAF"),
)

# Markers the probe looks for (selector -> name), and who each belongs to.
MARKER_VENDORS: dict[str, str] = {
    "cf-challenge": "Cloudflare",
    "cf-turnstile": "Cloudflare Turnstile",
    "px-captcha": "HUMAN (PerimeterX)",
    "g-recaptcha": "reCAPTCHA",
    "h-captcha": "hCaptcha",
    "awswaf-captcha": "AWS WAF",
}

# Whole-page interstitials, by title or by the opening text of the page. Each is (pattern, vendor, kind).
PAGE_PATTERNS: tuple[tuple[re.Pattern[str], str, BlockKind], ...] = (
    (re.compile(r"^just a moment\.*$|^un instant\.*$|^einen moment\.*$", re.IGNORECASE), "Cloudflare", "challenge"),
    (re.compile(r"attention required! \| cloudflare", re.IGNORECASE), "Cloudflare", "blocked"),
    (re.compile(r"verify(ing)? you are (a )?human|checking (if the site connection is secure|your browser)", re.IGNORECASE), "a bot check", "challenge"),
    (re.compile(r"press (&|and) hold", re.IGNORECASE), "HUMAN (PerimeterX)", "challenge"),
    (re.compile(r"pardon our interruption", re.IGNORECASE), "Imperva", "challenge"),
    (re.compile(r"incapsula incident id", re.IGNORECASE), "Imperva", "blocked"),
    (re.compile(r"you don.t have permission to access .* on this server", re.IGNORECASE), "Akamai", "blocked"),
    (re.compile(r"(are you a robot|we need to make sure you.re not a robot|unusual traffic from your (computer|network))", re.IGNORECASE), "a bot check", "challenge"),
    (re.compile(r"(access (to this page has been )?denied|request blocked|you have been blocked|too many requests)", re.IGNORECASE), "the site", "blocked"),
)

# Statuses a block page comes with. A page that only says "access denied" but loaded fine is not taken for one.
BLOCK_STATUSES = frozenset({401, 403, 405, 429, 503})
# Only the start of the text is read: a challenge page is short, and an article that mentions CAPTCHAs is not one.
HEAD_CHARS = 600


def classify(probe: Probe) -> Block | None:
    """The bot check or block `probe` shows, or None for an ordinary page."""
    if not probe.url.startswith(("http://", "https://")):
        return None
    head = probe.text[:HEAD_CHARS]
    short = len(probe.text) < 2000
    for pattern, vendor, kind in PAGE_PATTERNS:
        in_title = pattern.search(probe.title.strip()) is not None
        in_text = short and pattern.search(head) is not None
        if not (in_title or in_text):
            continue
        if kind == "blocked" and probe.status not in BLOCK_STATUSES and vendor == "the site":
            continue
        return Block(kind=kind, vendor=vendor, reason=reason_for(kind, vendor, probe.status))
    if "cf-challenge" in probe.markers or "px-captcha" in probe.markers:
        vendor = MARKER_VENDORS["cf-challenge" if "cf-challenge" in probe.markers else "px-captcha"]
        return Block(kind="challenge", vendor=vendor, reason=reason_for("challenge", vendor, probe.status))
    for frame in probe.frames:
        for pattern, vendor in FRAME_VENDORS:
            if pattern.search(frame):
                found: BlockKind = "challenge" if short and probe.status in BLOCK_STATUSES else "captcha"
                return Block(kind=found, vendor=vendor, reason=reason_for(found, vendor, probe.status))
    for marker in ("cf-turnstile", "g-recaptcha", "h-captcha", "awswaf-captcha"):
        if marker in probe.markers:
            return Block(kind="captcha", vendor=MARKER_VENDORS[marker], reason=reason_for("captcha", MARKER_VENDORS[marker], probe.status))
    if probe.status in (403, 429) and short and len(probe.text.strip()) < 400:
        return Block(kind="blocked", vendor="the site", reason=reason_for("blocked", "the site", probe.status))
    return None


def reason_for(kind: BlockKind, vendor: str, status: int | None) -> str:
    """One plain sentence on what stopped the browser, for the agent's report and the user."""
    code = f" (HTTP {status})" if status is not None and status >= 400 else ""
    if kind == "challenge":
        return f"{vendor} wants to check that a person is using the browser{code}"
    if kind == "captcha":
        return f"the page asks for a {vendor} CAPTCHA"
    return f"{vendor} refused this browser{code}"


# Runs in the page: what classify needs, kept small (titles, the first 2000 characters, visible frames, markers).
PROBE_EXPRESSION = r"""
(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 30 && r.height > 30 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const markers = [];
  const has = (selector) => { try { return [...document.querySelectorAll(selector)].some(visible); } catch (e) { return false; } };
  if (document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running, [id^="cf-chl-"], script[src*="/cdn-cgi/challenge-platform/"]')) markers.push('cf-challenge');
  if (has('.cf-turnstile')) markers.push('cf-turnstile');
  if (has('#px-captcha')) markers.push('px-captcha');
  if (has('.g-recaptcha')) markers.push('g-recaptcha');
  if (has('.h-captcha')) markers.push('h-captcha');
  if (has('#captcha-container, awswaf-captcha')) markers.push('awswaf-captcha');
  const frames = [...document.querySelectorAll('iframe')].filter(visible).map((f) => f.src || '').filter(Boolean).slice(0, 20);
  const nav = performance.getEntriesByType('navigation')[0];
  const status = nav && nav.responseStatus ? nav.responseStatus : null;
  const text = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  return { url: location.href, title: document.title || '', text, status, frames, markers };
})()
"""
