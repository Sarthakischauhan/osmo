"""The operating system's own secret store, for what Osmo must keep secret on this machine.

Osmo keeps secrets (the key its encrypted credentials file is locked with, the passwords of logins the user saved,
the Web Bot Auth signing key) in the OS keychain through `keyring`: the macOS Keychain, Windows Credential Manager,
or the Secret Service (GNOME Keyring, KWallet) on Linux. The OS encrypts them with the user's login, and other apps
cannot read them without the user's say-so. Every item is under the service name `Osmo`, one account per secret.

Where there is no OS keychain (a server, a container, CI), `FileKeychain` keeps them in a Fernet-encrypted file
instead, as Osmo did before, and says so in the log. `MemoryKeychain` is for tests. A keychain never logs a secret,
and its errors never contain one.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from cryptography.fernet import Fernet, InvalidToken

log = logging.getLogger("symphony.keychain")

SERVICE = "Osmo"


class KeychainError(Exception):
    """The keychain could not be read or written (the message names the account, never the secret)."""


class Keychain(Protocol):
    """Secrets by account name, in one store."""

    # What the store is, for the user ("macOS Keychain", "an encrypted file").
    label: str

    def get(self, account: str) -> str | None: ...

    def set(self, account: str, secret: str) -> None: ...

    def delete(self, account: str) -> None: ...


class OSKeychain:
    """The OS keychain, through one of keyring's OS backends."""

    def __init__(self, backend: object, service: str = SERVICE) -> None:
        from keyring.errors import KeyringError, PasswordDeleteError

        self.backend: Any = backend
        self.errors, self.missing = KeyringError, PasswordDeleteError
        self.service = service
        self.label = OS_LABELS.get(type(backend).__module__, type(backend).__name__)

    def get(self, account: str) -> str | None:
        try:
            value: str | None = self.backend.get_password(self.service, account)
        except self.errors as exc:
            raise KeychainError(f"could not read {account!r} from the {self.label} ({type(exc).__name__})") from None
        return value

    def set(self, account: str, secret: str) -> None:
        try:
            self.backend.set_password(self.service, account, secret)
        except self.errors as exc:
            raise KeychainError(f"could not save {account!r} to the {self.label} ({type(exc).__name__})") from None

    def delete(self, account: str) -> None:
        try:
            self.backend.delete_password(self.service, account)
        except self.missing:
            return
        except self.errors as exc:
            raise KeychainError(f"could not delete {account!r} from the {self.label} ({type(exc).__name__})") from None


# keyring's OS backends, by module, as the user knows them. Others (a plaintext file from keyrings.alt, the null
# backend) are not an OS keychain and are never used.
OS_LABELS = {
    "keyring.backends.macOS": "macOS Keychain",
    "keyring.backends.Windows": "Windows Credential Manager",
    "keyring.backends.SecretService": "Secret Service (GNOME Keyring or KWallet)",
    "keyring.backends.libsecret": "Secret Service (libsecret)",
    "keyring.backends.kwallet": "KWallet",
}


def os_keychain(service: str = SERVICE) -> OSKeychain | None:
    """The OS keychain when this machine has one keyring can use (None on a server or in a container)."""
    try:
        import keyring
    except ImportError:
        return None
    try:
        chosen = keyring.get_keyring()
    except Exception:  # a broken keyring configuration: treat it as none
        return None
    candidates = getattr(chosen, "backends", None) or [chosen]
    for backend in candidates:
        if type(backend).__module__ in OS_LABELS and getattr(backend, "priority", 0) > 0:
            return OSKeychain(backend, service)
    return None


class MemoryKeychain:
    """Secrets in memory only (tests, and nowhere else)."""

    label = "memory"

    def __init__(self) -> None:
        self.items: dict[str, str] = {}

    def get(self, account: str) -> str | None:
        return self.items.get(account)

    def set(self, account: str, secret: str) -> None:
        self.items[account] = secret

    def delete(self, account: str) -> None:
        self.items.pop(account, None)


class FileKeychain:
    """Secrets in one Fernet-encrypted file (mode 0600), for machines with no OS keychain. Its key comes from `key`,
    called on first use (so a FileKeychain nobody uses writes nothing)."""

    label = "an encrypted file"

    def __init__(self, path: Path, key: Callable[[], bytes]) -> None:
        self.path, self.key, self.lock = path, key, threading.RLock()
        self.fernet: Fernet | None = None

    def cipher(self) -> Fernet:
        if self.fernet is None:
            self.fernet = Fernet(self.key())
        return self.fernet

    def load(self) -> dict[str, str]:
        if not self.path.is_file():
            return {}
        try:
            items = json.loads(self.cipher().decrypt(self.path.read_bytes()))
        except (InvalidToken, ValueError):
            raise KeychainError(f"{self.path} could not be decrypted with the configured key") from None
        return {str(account): str(secret) for account, secret in items.items()}

    def save(self, items: dict[str, str]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        staging = self.path.with_name(self.path.name + ".tmp")
        descriptor = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(self.cipher().encrypt(json.dumps(items).encode()))
        staging.replace(self.path)

    def get(self, account: str) -> str | None:
        with self.lock:
            return self.load().get(account)

    def set(self, account: str, secret: str) -> None:
        with self.lock:
            items = self.load()
            items[account] = secret
            self.save(items)

    def delete(self, account: str) -> None:
        with self.lock:
            items = self.load()
            if items.pop(account, None) is not None:
                self.save(items)


# The account of the key that locks Osmo's encrypted credentials file.
CREDENTIALS_KEY_ACCOUNT = "credentials-key"


def credentials_key(keychain: Keychain | None, keyfile: Path) -> bytes:
    """The key of Osmo's credentials file: from the OS keychain when there is one, moved there from the old key file
    (which is then removed) the first time; otherwise from the key file, made once (mode 0600)."""
    if keychain is not None:
        stored = keychain.get(CREDENTIALS_KEY_ACCOUNT)
        if stored:
            return stored.encode()
        key = keyfile.read_bytes().strip() if keyfile.is_file() else Fernet.generate_key()
        keychain.set(CREDENTIALS_KEY_ACCOUNT, key.decode())
        if keychain.get(CREDENTIALS_KEY_ACCOUNT) != key.decode():
            raise KeychainError(f"the {keychain.label} did not keep the credentials key")
        if keyfile.is_file():
            keyfile.unlink()
            log.info("moved the credentials key from %s into the %s", keyfile, keychain.label)
        return key
    if keyfile.is_file():
        return keyfile.read_bytes().strip()
    keyfile.parent.mkdir(parents=True, exist_ok=True)
    key = Fernet.generate_key()
    descriptor = os.open(keyfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(key)
    log.warning("no OS keychain here: the credentials key is in %s (readable by this user only)", keyfile)
    return key


def machine_keychain(os_store: Keychain | None, fallback_file: Path) -> Keychain:
    """Where Osmo keeps its secrets on this machine: the OS keychain, else an encrypted file (`fallback_file`, its
    key beside it in `<fallback_file>.key`)."""
    if os_store is not None:
        return os_store
    return FileKeychain(fallback_file, lambda: credentials_key(None, fallback_file.with_name(fallback_file.name + ".key")))
