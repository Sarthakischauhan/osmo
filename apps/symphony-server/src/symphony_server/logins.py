"""Site logins the user saved in Osmo, for the agent browser to fill without the model ever seeing a password.

A login is a site (its origin: scheme, host and port), a user name and a password. The password lives in the OS
keychain (keychain.py), one item per login; the list of logins (no passwords) is a JSON file beside Osmo's other
settings, so Osmo can say which sites have a login without opening the keychain.

How a password moves, after 1Password's agentic autofill and Bitwarden's advice ("credentials must never be passed
directly into the model context"):

- In: only by the user's own act. They sign in themselves while they have the browser (Take over, or a hand-off),
  and Osmo offers to save it on the browser widget (`SaveOffer`); or they import the CSV that Chrome's own password
  export writes (`import_chrome_csv`). Osmo never reads Chrome's password database or cookies.
- Out: browser_fill_login asks the user's approval for one site and user name, checks that the page is that site's
  own origin, and puts the password straight into the page's password field over CDP. The tool's result, the
  transcript, the logs, the screenshots (a password field shows dots) and the run's events carry the user name at most.
"""

from __future__ import annotations

import csv
import json
import logging
import os
import secrets
import sys
import threading
import time
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, TypeAdapter

from symphony_server.keychain import Keychain, KeychainError

log = logging.getLogger("symphony.logins")

LOGIN_PREFIX = "login:"
DEFAULT_LOGINS_FILE = "~/.config/osmo/logins.json"


class SavedLogin(BaseModel):
    """One saved login, without its password (that is in the keychain, under `LOGIN_PREFIX` + id)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    origin: str
    username: str = Field(max_length=200)
    created: float
    last_used: float | None = None
    source: Literal["saved", "chrome_import"] = "saved"

    @property
    def host(self) -> str:
        return urlsplit(self.origin).hostname or ""


_index_adapter: TypeAdapter[list[SavedLogin]] = TypeAdapter(list[SavedLogin])


class LoginError(Exception):
    """A login could not be saved, found or removed (never carries a password)."""


def origin_of(url: str) -> str | None:
    """The origin of an http(s) address (`https://host[:port]`), lower case; None for anything else."""
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    default = {"http": 80, "https": 443}[parts.scheme]
    try:
        port = parts.port
    except ValueError:
        return None
    host = parts.hostname.lower()
    return f"{parts.scheme}://{host}" if port in (None, default) else f"{parts.scheme}://{host}:{port}"


def same_site(saved: str, page: str) -> bool:
    """Whether a login saved for origin `saved` may be filled on a page of origin `page`: the same scheme and port,
    and the same host, `www.` aside. Never a sibling or parent domain: a login for accounts.example.com is not
    filled on example.com, and one for an https page never on its http one."""
    a, b = urlsplit(saved), urlsplit(page)
    if a.scheme != b.scheme or a.port != b.port:
        return False
    return bare_host(a.hostname or "") == bare_host(b.hostname or "") != ""


def bare_host(host: str) -> str:
    return host.removeprefix("www.")


class LoginStore:
    """The user's saved logins: the list in `index` (None keeps it in memory), the passwords in `keychain`."""

    def __init__(self, index: Path | None, keychain: Keychain) -> None:
        self.index, self.keychain, self.lock = index, keychain, threading.RLock()
        self.logins: list[SavedLogin] = self.load()

    @property
    def label(self) -> str:
        return self.keychain.label

    def load(self) -> list[SavedLogin]:
        if self.index is None or not self.index.is_file():
            return []
        try:
            return _index_adapter.validate_json(self.index.read_bytes())
        except ValueError:
            log.error("the saved-logins list %s could not be read; starting with none", self.index)
            return []

    def write(self) -> None:
        if self.index is None:
            return
        self.index.parent.mkdir(parents=True, exist_ok=True)
        staging = self.index.with_name(self.index.name + ".tmp")
        descriptor = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w") as handle:
            json.dump([login.model_dump(mode="json") for login in self.logins], handle, indent=1)
        staging.replace(self.index)

    def all(self) -> list[SavedLogin]:
        with self.lock:
            return [*self.logins]

    def for_page(self, url: str) -> list[SavedLogin]:
        """The logins that may be filled on the page at `url` (its own origin only)."""
        page = origin_of(url)
        if page is None:
            return []
        with self.lock:
            return [login for login in self.logins if same_site(login.origin, page)]

    def find(self, origin: str, username: str) -> SavedLogin | None:
        with self.lock:
            return next((login for login in self.logins if login.origin == origin and login.username == username), None)

    def matches(self, origin: str, username: str, password: SecretStr) -> bool:
        """Whether this exact login (password and all) is saved already."""
        found = self.find(origin, username)
        return found is not None and self.password(found.id).get_secret_value() == password.get_secret_value()

    def save(self, url: str, username: str, password: SecretStr, source: Literal["saved", "chrome_import"] = "saved") -> SavedLogin:
        """Save (or update) the login for the site of `url` and `username`; its password goes to the keychain."""
        origin = origin_of(url)
        if origin is None:
            raise LoginError("a login is saved for an http(s) site only")
        if not password.get_secret_value():
            raise LoginError("a login needs a password")
        with self.lock:
            login = self.find(origin, username.strip())
            new = login is None
            if login is None:
                login = SavedLogin(id=secrets.token_hex(8), origin=origin, username=username.strip()[:200], created=time.time(), source=source)
            try:
                self.keychain.set(LOGIN_PREFIX + login.id, password.get_secret_value())
            except KeychainError as exc:
                raise LoginError(str(exc)) from None
            if new:
                self.logins.append(login)
            self.write()
            return login

    def password(self, login_id: str) -> SecretStr:
        """The password of a saved login, for filling it (never for showing it)."""
        try:
            secret = self.keychain.get(LOGIN_PREFIX + login_id)
        except KeychainError as exc:
            raise LoginError(str(exc)) from None
        if secret is None:
            raise LoginError("that login's password is no longer in the keychain")
        return SecretStr(secret)

    def used(self, login_id: str) -> None:
        with self.lock:
            for index, login in enumerate(self.logins):
                if login.id == login_id:
                    self.logins[index] = login.model_copy(update={"last_used": time.time()})
                    self.write()

    def delete(self, login_id: str) -> bool:
        with self.lock:
            login = next((login for login in self.logins if login.id == login_id), None)
            if login is None:
                return False
            try:
                self.keychain.delete(LOGIN_PREFIX + login_id)
            except KeychainError as exc:
                raise LoginError(str(exc)) from None
            self.logins.remove(login)
            self.write()
            return True

    def import_chrome_csv(self, path: Path) -> tuple[int, int]:
        """Import the CSV that Chrome's own password export writes (name, url, username, password, note): how many
        logins were saved, and how many rows were skipped (not a web site, or no password)."""
        saved = skipped = 0
        with path.open(newline="", encoding="utf-8-sig") as handle:
            for row in csv.DictReader(handle):
                url, username, password = (row.get("url") or "").strip(), (row.get("username") or ""), (row.get("password") or "")
                if origin_of(url) is None or not password:
                    skipped += 1
                    continue
                self.save(url, username, SecretStr(password), source="chrome_import")
                saved += 1
        return saved, skipped


class SaveOffer(BaseModel):
    """A login the user just signed in with themselves, which the browser widget offers to save (`id`): held in
    memory only, until they say yes or no, or it expires."""

    model_config = ConfigDict(extra="forbid")

    id: str
    origin: str
    username: str
    password: SecretStr
    update: bool
    expires: float

    def shown(self) -> dict[str, object]:
        """What the widget shows of it: never the password."""
        return {"id": self.id, "host": urlsplit(self.origin).hostname or self.origin, "username": self.username, "update": self.update}


# How long an offer to save a login waits for the user.
OFFER_SECONDS = 300.0


def main(argv: list[str]) -> int:
    """`python -m symphony_server.logins import-chrome FILE.csv` / `list` / `delete ID`, on this machine's vault."""
    from symphony_server.keychain import machine_keychain, os_keychain

    index = Path(os.getenv("OSMO_LOGINS_FILE") or DEFAULT_LOGINS_FILE).expanduser()
    keychain = machine_keychain(os_keychain() if os.getenv("OSMO_KEYCHAIN", "1") != "0" else None, index.with_name("secrets.enc"))
    store = LoginStore(index, keychain)
    if argv[:1] == ["import-chrome"] and len(argv) == 2:
        saved, skipped = store.import_chrome_csv(Path(argv[1]).expanduser())
        print(f"Saved {saved} logins to the {store.label} ({skipped} rows skipped).")
        print(f"Delete {argv[1]} now: it holds your passwords in plain text.")
        return 0
    if argv == ["list"]:
        for login in store.all():
            print(f"{login.id}  {login.origin}  {login.username}")
        return 0
    if argv[:1] == ["delete"] and len(argv) == 2:
        print("Deleted." if store.delete(argv[1]) else "No such login.")
        return 0
    print("usage: python -m symphony_server.logins import-chrome FILE.csv | list | delete ID", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
