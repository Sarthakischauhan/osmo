"""What the agent browser may reach on the network: the public internet, never this machine or its local network.

A page (or a redirect, a subresource, a worker) aimed at `localhost`, a `.local` name, a loopback, private
(RFC 1918, unique-local), link-local (169.254/16, fe80::/10, so cloud metadata too), shared (100.64/10),
unspecified, reserved or multicast address is refused. Names are checked on the addresses they resolve to, so a
public name pointing at 127.0.0.1 is refused like 127.0.0.1 itself. `BrowserSession` asks before every request
Chrome makes (CDP Fetch interception, which pauses each redirect hop as a request of its own), and
`browser_open` asks before it navigates.

Hosts are compared in one form (`normalize_host`: lower case, no trailing dot, punycode), so
`LOCALHOST.`, `localhost` and an internationalised spelling of a name are the same host.

Two gaps stay, both outside what CDP can intercept: a name whose DNS answer changes between this check and
Chrome's own lookup (DNS rebinding with a zero TTL), and WebSocket handshakes (the Fetch domain does not pause
them). Osmo's own server refuses both on its side (`local_access`: Host allowlist, Origin check, app token).

Per-domain rules for the agent browser (OSMO_BROWSER_RULES).

Each rule names a site and what the agent may do there:

- `allow`: clicking, typing and pressing keys go ahead without asking (a site the user trusts the agent on);
- `ask`: the default; the agent's steps wait for approval as `OSMO_APPROVAL_TOOLS` says, and clicking, typing
  and pressing keys always wait;
- `deny`: the agent may not open the site or act on it at all.

`github.com=allow` covers github.com and every subdomain; `*.github.com=allow` only the subdomains. The most
specific (longest) matching pattern wins, so `example.com=allow,pay.example.com=deny` denies the payment site.

Patterns and hosts are compared in one form (`normalize_host`): lower case, without a trailing dot, and
internationalised names as punycode, so `Example.COM.` and `xn--bcher-kva.de` / `bücher.de` match their rules.

Host names in the one form the browser's rules and its network guard compare them in.
"""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Literal, get_args
from urllib.parse import urlsplit

import idna

# The schemes that reach the network; the rest (about:, data:, blob:, chrome-extension:) never leave Chrome.
NETWORK_SCHEMES = frozenset({"http", "https", "ws", "wss"})
# Names that are this machine or its link by definition, whatever DNS says.
LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa")
LOCAL_NAMES = frozenset({"localhost", "local", "internal", "home.arpa"})
# How long a host's verdict is kept (a page loads dozens of resources from the same few hosts).
VERDICT_TTL_S = 30.0

IpAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Resolve = Callable[[str], Awaitable[list[str]]]


async def system_resolve(host: str) -> list[str]:
    """The addresses `host` resolves to here (what Chrome will connect to); an OSError when it does not resolve."""
    infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def private_address(address: IpAddress) -> bool:
    """Whether an address is anything but a public unicast one (an IPv4-mapped IPv6 address is judged as its IPv4)."""
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return not address.is_global or address.is_multicast


def literal_address(host: str) -> IpAddress | None:
    """`host` as an IP address, when it is one (IPv6 without its brackets, as urlsplit gives it)."""
    try:
        return ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return None


class NetworkGuard:
    """Decides whether the browser may make a request; `resolve` defaults to this machine's resolver."""

    def __init__(self, resolve: Resolve | None = None, clock: Callable[[], float] = time.monotonic) -> None:
        self.resolve, self.clock = resolve, clock
        self.verdicts: dict[str, tuple[float, str | None]] = {}

    async def refusal(self, url: str) -> str | None:
        """Why the browser may not request `url`, or None when it may."""
        parts = urlsplit(url)
        if parts.scheme.lower() not in NETWORK_SCHEMES:
            return None
        try:
            host = normalize_host(parts.hostname or "")
        except ValueError:
            return f"{url} has a host name that is not valid"
        if not host:
            return f"{url} has no host"
        cached = self.verdicts.get(host)
        if cached is not None and self.clock() - cached[0] < VERDICT_TTL_S:
            return cached[1]
        verdict = await self.judge(host)
        self.verdicts[host] = (self.clock(), verdict)
        return verdict

    async def judge(self, host: str) -> str | None:
        """Why `host` (normalised) is off limits, or None for a public host."""
        if host in LOCAL_NAMES or host.endswith(LOCAL_SUFFIXES):
            return f"{host} is a local name: the browser only opens sites on the public internet"
        literal = literal_address(host)
        if literal is not None:
            return f"{host} is a private or local address: the browser only opens sites on the public internet" if private_address(literal) else None
        resolve = self.resolve or system_resolve
        try:
            addresses = [found for found in (literal_address(text) for text in await resolve(host)) if found is not None]
        except OSError:
            return f"{host} does not resolve"
        if not addresses:
            return f"{host} does not resolve"
        if any(private_address(address) for address in addresses):
            return f"{host} points at a private or local address: the browser only opens sites on the public internet"
        return None


DomainRule = Literal["allow", "ask", "deny"]
DOMAIN_RULES: tuple[DomainRule, ...] = get_args(DomainRule)
PATTERN = re.compile(r"^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$")


@dataclass(frozen=True)
class DomainRules:
    """The user's per-domain browser rules, by domain pattern (`example.com` or `*.example.com`)."""

    rules: dict[str, DomainRule] = field(default_factory=dict)

    @classmethod
    def parse(cls, value: str | None) -> DomainRules:
        """`pattern=rule` pairs separated by commas; a malformed pair is an error, not something to guess at."""
        rules: dict[str, DomainRule] = {}
        for pair in (part.strip() for part in (value or "").split(",") if part.strip()):
            raw, sep, rule_name = (piece.strip().lower() for piece in pair.partition("="))
            rule = next((known for known in DOMAIN_RULES if known == rule_name), None)
            pattern = normalized_pattern(raw)
            if not sep or rule is None or pattern is None or not PATTERN.match(pattern):
                raise ValueError(f"OSMO_BROWSER_RULES: {pair!r} is not site=allow|ask|deny (e.g. github.com=allow)")
            rules[pattern] = rule
        return cls(rules)

    def match(self, url: str | None) -> DomainRule | None:
        """The rule the user set for the site of `url`; None when none covers it (or it has no host, as about:blank)."""
        host = site_of(url)
        if host is None:
            return None
        matches = [(len(pattern), rule) for pattern, rule in self.rules.items() if covers(pattern, host)]
        # Equally long patterns: the stricter rule wins ("deny" > "ask" > "allow" as strings, too).
        return max(matches)[1] if matches else None

    def decide(self, url: str | None) -> DomainRule:
        """The rule for the site of `url`: the user's, or `ask`."""
        return self.match(url) or "ask"


def covers(pattern: str, host: str) -> bool:
    """Whether a domain pattern covers `host` (the domain itself or a subdomain; `*.` only subdomains)."""
    if pattern.startswith("*."):
        return host.endswith(pattern[1:])
    return host == pattern or host.endswith(f".{pattern}")


def normalized_pattern(pattern: str) -> str | None:
    """A rule's pattern in `normalize_host` form (keeping a leading `*.`); None when it is not a valid name."""
    wildcard = pattern.startswith("*.")
    try:
        name = normalize_host(pattern[2:] if wildcard else pattern)
    except ValueError:
        return None
    return f"*.{name}" if wildcard else name


MAX_LABEL = 63


def normalize_host(host: str) -> str:
    """A host name in the one form rules and checks compare: lower case, no trailing dots, and an internationalised
    name as the punycode Chrome connects to (IDNA2008 with UTS #46 non-transitional mapping, so `faß.de` stays
    `xn--fa-hia.de` instead of IDNA2003's `fass.de`).

    An IP address stays as it is, and so does an ASCII name (Chrome takes `my_host` and other names IDNA2008 would
    refuse as they are). ValueError for a name that cannot be encoded (an empty or over-long label, a disallowed
    character in an internationalised name)."""
    name = host.strip().rstrip(".").lower()
    if not name or ":" in name or name.replace(".", "").isdigit():
        return name
    if name.isascii():
        if any(not 0 < len(label) <= MAX_LABEL for label in name.split(".")):
            raise ValueError(f"{host!r} is not a valid host name")
        return name
    try:
        return idna.encode(name, uts46=True, transitional=False).decode("ascii")
    except idna.IDNAError as exc:
        raise ValueError(f"{host!r} is not a valid host name") from exc


def site_of(url: str | None) -> str | None:
    """The normalised host of `url`: None without one (about:blank, a data: URL) or when it is not a valid name."""
    if not url:
        return None
    try:
        host = normalize_host(urlsplit(url).hostname or "")
    except ValueError:
        return None
    return host or None
