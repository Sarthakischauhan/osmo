"""Osmo's secrets in the OS keychain: the credentials key moved out of its plain file, saved site logins filled into
the agent browser without the model seeing a password, a login saved only from the user's own sign-in, Chrome's
CSV export imported, and the Web Bot Auth key kept in the keychain."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import keyring
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr
from test_browser import (  # noqa: F401  (chrome is a fixture)
    PAGE,
    FakeChrome,
    Shown,
    chrome,
    settle,
    use,
)

from symphony_server.browser.botauth import KEY_ACCOUNT, keygen, load_bot_auth
from symphony_server.browser.sessions import RUN_BROWSER, BrowserSessions
from symphony_server.browser.tools import BrowserApprovalPolicy
from symphony_server.credentials import FileSecretStore, ProviderAuth
from symphony_server.keychain import (
    CREDENTIALS_KEY_ACCOUNT,
    FileKeychain,
    MemoryKeychain,
    credentials_key,
    os_keychain,
)
from symphony_server.logins import (
    LOGIN_PREFIX,
    LoginError,
    LoginStore,
    origin_of,
    same_site,
)
from symphony_server.widgets import WidgetBoard

PASSWORD = "correct horse battery staple"
SITE = "https://shop.example/login"


# ------------------------------------------------------------ the keychain


def test_the_credentials_key_moves_from_its_plain_file_into_the_keychain(tmp_path: Path) -> None:
    keyfile = tmp_path / "credentials.enc.key"
    old = Fernet.generate_key()
    keyfile.write_bytes(old)
    chain = MemoryKeychain()
    assert credentials_key(chain, keyfile) == old
    assert not keyfile.exists() and chain.get(CREDENTIALS_KEY_ACCOUNT) == old.decode()
    assert credentials_key(chain, keyfile) == old

    # The file store keeps working across a restart, its key now only in the keychain.
    store = FileSecretStore(tmp_path / "credentials.enc", keychain=chain)
    store.put("default", ProviderAuth(provider="xai", kind="api_key", secret=SecretStr("xai-123")))
    reopened = FileSecretStore(tmp_path / "credentials.enc", keychain=chain)
    assert reopened.get("default", "xai") is not None and not (tmp_path / "credentials.enc.key").exists()

    # With no keychain, the key is a file only its owner can read, as before.
    lonely = tmp_path / "other.key"
    assert credentials_key(None, lonely) == lonely.read_bytes().strip()
    assert lonely.stat().st_mode & 0o777 == 0o600


class FakeMacKeyring:
    """Stands in for keyring's macOS backend (the module name is what Osmo goes by). Not a KeyringBackend subclass,
    so keyring never picks it up as this machine's backend for other tests."""

    priority = 5

    def __init__(self) -> None:
        self.items: dict[tuple[str, str], str] = {}

    def get_password(self, service: str, username: str) -> str | None:
        return self.items.get((service, username))

    def set_password(self, service: str, username: str, password: str) -> None:
        self.items[(service, username)] = password

    def delete_password(self, service: str, username: str) -> None:
        if self.items.pop((service, username), None) is None:
            raise keyring.errors.PasswordDeleteError(username)


FakeMacKeyring.__module__ = "keyring.backends.macOS"


class PlaintextKeyring(FakeMacKeyring):
    pass


PlaintextKeyring.__module__ = "keyrings.alt.file"


def test_the_os_keychain_is_used_only_when_it_is_a_real_one(monkeypatch: pytest.MonkeyPatch) -> None:
    mac = FakeMacKeyring()
    monkeypatch.setattr(keyring, "get_keyring", lambda: mac)
    found = os_keychain()
    assert found is not None and found.label == "macOS Keychain"
    found.set("login:x", PASSWORD)
    assert mac.items == {("Osmo", "login:x"): PASSWORD} and found.get("login:x") == PASSWORD
    found.delete("login:x")
    found.delete("login:x")  # gone already: no error
    # A plaintext file "keyring" (keyrings.alt) is no OS keychain: Osmo will not trust it with secrets.
    monkeypatch.setattr(keyring, "get_keyring", lambda: PlaintextKeyring())
    assert os_keychain() is None


def test_a_file_keychain_writes_nothing_until_used(tmp_path: Path) -> None:
    made: list[bool] = []

    def key() -> bytes:
        made.append(True)
        return Fernet.generate_key()

    chain = FileKeychain(tmp_path / "secrets.enc", key)
    assert chain.get("x") is None and not made
    chain.set("x", PASSWORD)
    assert chain.get("x") == PASSWORD and PASSWORD.encode() not in (tmp_path / "secrets.enc").read_bytes()


# ------------------------------------------------------------ saved logins


def test_logins_are_matched_to_their_own_site_only() -> None:
    assert origin_of("https://Shop.Example:443/login?next=/") == "https://shop.example"
    assert origin_of("http://localhost:8080/") == "http://localhost:8080"
    assert origin_of("javascript:alert(1)") is None
    assert same_site("https://shop.example", "https://www.shop.example")
    assert not same_site("https://accounts.shop.example", "https://shop.example")
    assert not same_site("https://shop.example", "https://shop.example.evil.test")
    assert not same_site("https://shop.example", "http://shop.example")


def test_a_login_keeps_its_password_in_the_keychain_only(tmp_path: Path) -> None:
    chain = MemoryKeychain()
    store = LoginStore(tmp_path / "logins.json", chain)
    login = store.save(SITE, "sam@example.com", SecretStr(PASSWORD))
    assert login.origin == "https://shop.example" and PASSWORD not in (tmp_path / "logins.json").read_text()
    assert chain.items[LOGIN_PREFIX + login.id] == PASSWORD
    assert [found.username for found in store.for_page("https://www.shop.example/account")] == ["sam@example.com"]
    assert store.for_page("https://evil.example/shop.example") == []
    again = store.save("https://shop.example/other", "sam@example.com", SecretStr("new one"))
    assert again.id == login.id and store.password(login.id).get_secret_value() == "new one"
    assert LoginStore(tmp_path / "logins.json", chain).all()[0].id == login.id
    assert store.delete(login.id) and chain.items == {} and store.all() == []
    with pytest.raises(LoginError):
        store.save("ftp://shop.example", "sam", SecretStr(PASSWORD))


def test_chromes_csv_export_is_imported(tmp_path: Path) -> None:
    export = tmp_path / "Chrome Passwords.csv"
    export.write_text(
        "name,url,username,password,note\n"
        "shop.example,https://shop.example/login,sam,s3cret,\n"
        "app,android://hash@com.example.app/,sam,other,\n"
        "blank,https://blank.example/,sam,,\n",
        encoding="utf-8",
    )
    store = LoginStore(None, MemoryKeychain())
    assert store.import_chrome_csv(export) == (1, 2)
    assert [(login.origin, login.source) for login in store.all()] == [("https://shop.example", "chrome_import")]


# ------------------------------------------------------------ filling a login in the agent browser


def login_page(params: dict[str, Any]) -> dict[str, Any]:
    if "location.href" in params["expression"]:
        return {"result": {"value": {"url": SITE, "title": "Sign in", "text": "Email Password Sign in"}}}
    return {"result": {"value": "complete" if params["expression"] == "document.readyState" else True}}


def sessions_with(chrome: FakeChrome, store: LoginStore) -> tuple[BrowserSessions, Shown]:
    sessions = BrowserSessions(str(chrome.executable), WidgetBoard(), logins=store)
    shown = Shown()
    sessions.show = shown.show
    return sessions, shown


def fill_answers(chrome: FakeChrome, filled: list[str]) -> None:
    chrome.answers["Runtime.evaluate"] = login_page
    chrome.answers["Page.getFrameTree"] = {"frameTree": {"frame": {"id": "F1"}}}
    chrome.answers["Page.createIsolatedWorld"] = {"executionContextId": 7}
    chrome.answers["Runtime.callFunctionOn"] = lambda params: {"result": {"value": {"filled": filled}}}


async def test_a_saved_login_is_filled_without_the_password_reaching_the_agent(chrome: FakeChrome) -> None:
    store = LoginStore(None, MemoryKeychain())
    store.save(SITE, "sam@example.com", SecretStr(PASSWORD))
    fill_answers(chrome, ["username", "password"])
    sessions, shown = sessions_with(chrome, store)
    RUN_BROWSER.set("thread-fill")
    await use(sessions, "browser_open", url=SITE)

    result = await use(sessions, "browser_fill_login", site="shop.example")
    assert result == {"filled": ["username", "password"], "account": "sam@example.com", "next": "submit the form (browser_click on its sign-in button)"}
    assert PASSWORD not in json.dumps(result) and PASSWORD not in json.dumps(shown.updates())
    call = chrome.params("Runtime.callFunctionOn")[-1]
    assert call["executionContextId"] == 7 and [argument["value"] for argument in call["arguments"]] == ["https://shop.example", "sam@example.com", PASSWORD]
    assert chrome.params("Page.createIsolatedWorld")[-1] == {"frameId": "F1", "worldName": "osmo-fill"}
    assert store.all()[0].last_used is not None

    # Only the page's own site, and only a saved login.
    assert "you are on shop.example, not bank.example" in (await use(sessions, "browser_fill_login", site="bank.example"))["error"]
    store.save(SITE, "work@example.com", SecretStr("other"))
    assert (await use(sessions, "browser_fill_login", site="shop.example"))["accounts"] == ["sam@example.com", "work@example.com"]
    chrome.answers["Runtime.callFunctionOn"] = lambda params: {"result": {"value": {"problem": "origin"}}}
    assert "not the saved login's site" in (await use(sessions, "browser_fill_login", site="shop.example", username="work@example.com"))["error"]
    await sessions.close_all()


async def test_no_saved_login_sends_the_agent_to_ask_the_user(chrome: FakeChrome) -> None:
    fill_answers(chrome, [])
    sessions, _ = sessions_with(chrome, LoginStore(None, MemoryKeychain()))
    RUN_BROWSER.set("thread-none")
    await use(sessions, "browser_open", url=SITE)
    result = await use(sessions, "browser_fill_login", site="shop.example")
    assert result["filled"] == [] and "browser_handoff" in result["next"]
    await sessions.close_all()


def test_every_fill_asks_the_user_whatever_the_site_rules() -> None:
    sessions = BrowserSessions(None, WidgetBoard())
    assert BrowserApprovalPolicy(sessions, "thread").decide("browser_fill_login", {"site": "shop.example"}) == "ask"


# ------------------------------------------------------------ saving the user's own sign-in


def submitted(username: str, password: str, origin: str = "https://shop.example") -> dict[str, Any]:
    return {"name": "osmoLoginSubmitted", "payload": json.dumps({"origin": origin, "username": username, "password": password}), "executionContextId": 3}


async def test_the_users_own_sign_in_is_offered_for_saving_and_saved_on_yes(chrome: FakeChrome) -> None:
    store = LoginStore(None, MemoryKeychain())
    chrome.answers["Runtime.evaluate"] = login_page
    sessions, shown = sessions_with(chrome, store)
    RUN_BROWSER.set("thread-save")
    await use(sessions, "browser_open", url=SITE)
    assert chrome.params("Page.addScriptToEvaluateOnNewDocument")[-1]["worldName"] == "osmo-logins"
    # While the agent browses, the watcher cannot reach Osmo (no binding, no Runtime domain for sites to notice).
    assert chrome.params("Runtime.addBinding") == [] and "Runtime.enable" not in chrome.methods()
    session = sessions.sessions["thread-save"]
    session.tabs[0].url = SITE

    # The agent's own sign-in (nobody took over) is never offered.
    chrome.push("Runtime.bindingCalled", submitted("sam", PASSWORD))
    await asyncio.sleep(0.1)
    assert session.offer is None

    await sessions.take_over("thread-save", True)
    for _ in range(100):
        if chrome.params("Runtime.addBinding"):
            break
        await asyncio.sleep(0.01)
    assert chrome.params("Runtime.addBinding") == [{"name": "osmoLoginSubmitted", "executionContextName": "osmo-logins"}]
    chrome.push("Runtime.bindingCalled", submitted("sam", PASSWORD, origin="https://evil.example"))
    await asyncio.sleep(0.1)
    assert session.offer is None  # not the tab's own site
    # A two-step sign-in: the user name first, the password on the next page.
    chrome.push("Runtime.bindingCalled", submitted("sam@example.com", ""))
    chrome.push("Runtime.bindingCalled", submitted("", PASSWORD))
    await settle(shown, "save_login", 1)
    offer = [patch["save_login"] for patch in shown.updates() if "save_login" in patch][-1]
    assert offer == {"id": session.offer.id if session.offer else "", "host": "shop.example", "username": "sam@example.com", "update": False}
    assert PASSWORD not in json.dumps(shown.updates())

    assert await sessions.answer_offer(offer["id"], True) == "saved"
    assert [login.username for login in store.all()] == ["sam@example.com"]
    assert store.password(store.all()[0].id).get_secret_value() == PASSWORD
    assert [patch["save_login"] for patch in shown.updates() if "save_login" in patch][-1] is None
    assert await sessions.answer_offer(offer["id"], True) == "gone"

    # The same login again is not offered; a no keeps nothing.
    chrome.push("Runtime.bindingCalled", submitted("sam@example.com", PASSWORD))
    await asyncio.sleep(0.1)
    assert session.offer is None
    chrome.push("Runtime.bindingCalled", submitted("other@example.com", "pw2"))
    await settle(shown, "save_login", 3)
    assert session.offer is not None and await sessions.answer_offer(session.offer.id, False) == "dismissed"
    assert len(store.all()) == 1
    await sessions.take_over("thread-save", False)
    for _ in range(100):
        if "Runtime.disable" in chrome.methods():
            break
        await asyncio.sleep(0.01)
    assert chrome.params("Runtime.removeBinding") == [{"name": "osmoLoginSubmitted"}] and "Runtime.disable" in chrome.methods()
    await sessions.close_all()


def test_the_logins_api_lists_without_passwords_and_answers_offers(tmp_path: Path) -> None:
    from conftest import make_client

    from symphony_server.settings import Settings

    chain = MemoryKeychain()
    settings = Settings(logins_file=tmp_path / "logins.json")
    with make_client(settings, keychain=chain) as client:
        assert client.get("/api/logins").json() == {"store": "memory", "logins": []}
        assert client.post("/api/logins/offers/nope", json={"save": True}).status_code == 410
        assert client.delete("/api/logins/nope").status_code == 404
    store = LoginStore(tmp_path / "logins.json", chain)
    login = store.save(SITE, "sam", SecretStr(PASSWORD))
    with make_client(settings, keychain=chain) as client:
        listed = client.get("/api/logins").json()
        assert listed["logins"][0]["username"] == "sam" and PASSWORD not in json.dumps(listed)
        assert client.delete(f"/api/logins/{login.id}").status_code == 204
        assert client.get("/api/logins").json()["logins"] == []


# ------------------------------------------------------------ the Web Bot Auth key


def test_the_web_bot_auth_key_can_live_in_the_keychain() -> None:
    chain = MemoryKeychain()
    made = keygen(None, chain)
    assert (chain.get(KEY_ACCOUNT) or "").startswith("-----BEGIN PRIVATE KEY-----")
    signer = load_bot_auth("keychain", "https://agent.osmo.example", chain)
    assert signer is not None and signer.keyid == made["keyid"]
    with pytest.raises(FileExistsError):
        keygen(None, chain)
    with pytest.raises(ValueError, match="no Web Bot Auth key"):
        load_bot_auth("keychain", "https://agent.osmo.example", MemoryKeychain())
