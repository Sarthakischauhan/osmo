"""Secrets the user gives a run: an access token, a one-time code, a password for one site.

`request_secret` pauses the run and shows a private box on screen. What the user types goes from that box to
`SecretDesk` and stays there. The event stream, the transcript, the model and the log only ever learn that a secret was
asked for and whether it was given. The model gets no handle to pass around either: a secret is tied to the one place it
was asked for, and only the tool for that place can use it:

- `github`: an access token for the GitHub tools (integrations/github.py), handed to the `gh` command in its
  environment. Kept until Osmo quits or the task ends, or in the keychain when the user ticks Remember.
- `website`: typed once into a field on the named site by `browser_fill_secret`, then forgotten.

As a second line, `scrub` blanks the exact value wherever it turns up later: in every event before it is published
(EventStream) and in every tool result before the model reads it (ScrubAddon), since a page or a command can echo it.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Literal

from core_harness import Addon, EventSink, Tool
from pydantic import SecretStr

from osmo_server.credentials.keychain import Keychain, KeychainError

log = logging.getLogger("symphony.secrets")

SecretUse = Literal["github", "website"]

SECRET_MAX = 4096
SCRUB_MIN = 4
SCRUB_LONG = 12
BLANK = "[secret]"
GITHUB_ACCOUNT = "secret:github"


@dataclass(frozen=True)
class Held:

    use: SecretUse
    site: str
    thread_id: str
    value: SecretStr


class SecretDesk:

    def __init__(self, keychain: Keychain) -> None:
        self.keychain = keychain
        self.held: list[Held] = []
        self.spent: set[str] = set()

    def keep(self, use: SecretUse, site: str, thread_id: str, value: SecretStr, *, remember: bool = False) -> str | None:
        text = value.get_secret_value().strip()
        if not text or len(text) > SECRET_MAX or any(ord(char) < 32 for char in text):
            return "That does not look like a token, a code or a password"
        self.held = [held for held in self.held if (held.use, held.site, held.thread_id) != (use, site, thread_id)]
        self.held.append(Held(use, site, thread_id, SecretStr(text)))
        if remember and use == "github":
            try:
                self.keychain.set(GITHUB_ACCOUNT, text)
            except KeychainError as exc:
                log.warning("could not remember the GitHub token: %s", exc)
        return None

    def github(self, thread_id: str | None) -> SecretStr | None:
        for held in self.held:
            if held.use == "github" and held.thread_id == thread_id:
                return held.value
        try:
            stored = self.keychain.get(GITHUB_ACCOUNT)
        except KeychainError as exc:
            log.warning("could not read the GitHub token: %s", exc)
            return None
        return SecretStr(stored) if stored else None

    def website(self, site: str, thread_id: str) -> SecretStr | None:
        return next((held.value for held in self.held if (held.use, held.site, held.thread_id) == ("website", site, thread_id)), None)

    def forget_github(self) -> None:
        self.held = [held for held in self.held if held.use != "github"]
        self.keychain.delete(GITHUB_ACCOUNT)

    def used(self, site: str, thread_id: str) -> None:
        self._let_go([held for held in self.held if (held.use, held.site, held.thread_id) == ("website", site, thread_id)])

    def release(self, thread_id: str) -> None:
        self._let_go([held for held in self.held if held.thread_id == thread_id])

    def _let_go(self, gone: list[Held]) -> None:
        self.held = [held for held in self.held if held not in gone]
        self.spent.update(text for held in gone if len(text := held.value.get_secret_value()) >= SCRUB_LONG)

    def scrub(self, text: str) -> str:
        values = {held.value.get_secret_value() for held in self.held} | self.spent
        for value in sorted(values, key=len, reverse=True):
            if len(value) >= SCRUB_MIN:
                text = text.replace(value, BLANK).replace(json.dumps(value)[1:-1], BLANK)
        return text


class ScrubbedTool(Tool):

    def __init__(self, tool: Tool, desk: SecretDesk) -> None:
        super().__init__(name=tool.name, description=tool.description, parameters=tool.get_schema()["parameters"], parallel=tool.parallel)
        self.tool, self.desk = tool, desk

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> Any:
        return self.clean(await self.tool.execute(sink=sink, args=args))

    def clean(self, result: Any) -> Any:
        if isinstance(result, str):
            return self.desk.scrub(result)
        if isinstance(result, list):
            return [part | {"text": self.desk.scrub(part["text"])} if isinstance(part, dict) and isinstance(part.get("text"), str) else part for part in result]
        return result


class ScrubAddon(Addon):

    name = "osmo_scrub"

    def __init__(self, desk: SecretDesk) -> None:
        self.desk = desk

    def attach(self, harness: Any) -> None:
        for name, tool in tuple(harness.tools.items()):
            harness.tools[name] = ScrubbedTool(tool, self.desk)
