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

NETWORK_SCHEMES = frozenset({"http", "https", "ws", "wss"})
LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa")
LOCAL_NAMES = frozenset({"localhost", "local", "internal", "home.arpa"})
VERDICT_TTL_S = 30.0

IpAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Resolve = Callable[[str], Awaitable[list[str]]]


async def system_resolve(host: str) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def private_address(address: IpAddress) -> bool:
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return not address.is_global or address.is_multicast


def literal_address(host: str) -> IpAddress | None:
    try:
        return ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return None


class NetworkGuard:

    def __init__(self, resolve: Resolve | None = None, clock: Callable[[], float] = time.monotonic) -> None:
        self.resolve, self.clock = resolve, clock
        self.verdicts: dict[str, tuple[float, str | None]] = {}

    async def refusal(self, url: str) -> str | None:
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

    rules: dict[str, DomainRule] = field(default_factory=dict)

    @classmethod
    def parse(cls, value: str | None) -> DomainRules:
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
        host = site_of(url)
        if host is None:
            return None
        matches = [(len(pattern), rule) for pattern, rule in self.rules.items() if covers(pattern, host)]
        return max(matches)[1] if matches else None

    def decide(self, url: str | None) -> DomainRule:
        return self.match(url) or "ask"


def covers(pattern: str, host: str) -> bool:
    if pattern.startswith("*."):
        return host.endswith(pattern[1:])
    return host == pattern or host.endswith(f".{pattern}")


def normalized_pattern(pattern: str) -> str | None:
    wildcard = pattern.startswith("*.")
    try:
        name = normalize_host(pattern[2:] if wildcard else pattern)
    except ValueError:
        return None
    return f"*.{name}" if wildcard else name


MAX_LABEL = 63


def normalize_host(host: str) -> str:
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
    if not url:
        return None
    try:
        host = normalize_host(urlsplit(url).hostname or "")
    except ValueError:
        return None
    return host or None
