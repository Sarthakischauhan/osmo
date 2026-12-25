"""Where provider credentials live: the `SecretStore` protocol and its local file store (infisical.py has the other).

The `SecretStore` protocol: one set of credentials per owner.

Every credential is addressed as `/osmo/<owner>/<provider>`. The owner is always `DEFAULT_OWNER`
until Osmo has users; it is a parameter so per-user keys need no protocol change.
Implementations never log or return a secret anywhere but `get`.

`FileSecretStore`: the local default. One Fernet-encrypted JSON file holds every owner's credentials.

- `OSMO_CREDENTIALS_FILE`: the encrypted file (default `~/.config/osmo/credentials.enc`).
- `OSMO_CREDENTIALS_KEY`: a Fernet key. When unset, the key lives in the OS keychain (keychain.py: the macOS
  Keychain, Windows Credential Manager, the Secret Service), moved there from an older `<OSMO_CREDENTIALS_FILE>.key`
  file the first time; on a machine with no OS keychain it is generated once into that file (mode 0600).
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path
from typing import Literal, Protocol

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, ConfigDict, SecretStr, TypeAdapter

from osmo_server.credentials.keychain import Keychain, KeychainError, credentials_key

AuthKind = Literal["api_key", "oauth"]

DEFAULT_OWNER = "default"
ROOT_FOLDER = "osmo"


class ProviderAuth(BaseModel):
    """One provider's credential. `secret` is a `SecretStr`, so it never shows in a repr or log."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    provider: str
    kind: AuthKind
    secret: SecretStr


class SecretStoreError(Exception):
    """A store could not be read or written. The message never contains a secret."""


def owner_path(owner: str) -> str:
    return f"/{ROOT_FOLDER}/{owner}"


def secret_path(owner: str, provider: str) -> str:
    return f"{owner_path(owner)}/{provider}"


class SecretStore(Protocol):
    def get(self, owner: str, provider: str) -> ProviderAuth | None: ...

    def put(self, owner: str, auth: ProviderAuth) -> None: ...

    def delete(self, owner: str, provider: str) -> None: ...

    def list_providers(self, owner: str) -> list[str]: ...


log = logging.getLogger("symphony.secrets.file")

_stored_adapter: TypeAdapter[dict[str, dict[str, ProviderAuth]]] = TypeAdapter(dict[str, dict[str, ProviderAuth]])


class FileSecretStore:
    """Credentials by owner, encrypted at rest in `path` (memory only when `path` is None)."""

    def __init__(self, path: Path | None, key: str | None = None, keychain: Keychain | None = None) -> None:
        self.path, self.keychain = path, keychain
        self.lock = threading.RLock()
        self.fernet = Fernet(key.encode() if key else self.keyfile_key())
        self.owners: dict[str, dict[str, ProviderAuth]] = self.load()

    def keyfile_key(self) -> bytes:
        if self.path is None:
            return Fernet.generate_key()
        try:
            return credentials_key(self.keychain, self.path.with_name(self.path.name + ".key"))
        except KeychainError as exc:
            raise SecretStoreError(str(exc)) from None

    def load(self) -> dict[str, dict[str, ProviderAuth]]:
        if self.path is None or not self.path.is_file():
            return {}
        try:
            return _stored_adapter.validate_json(self.fernet.decrypt(self.path.read_bytes()))
        except InvalidToken:
            log.error("credentials file %s could not be decrypted with the configured key; ignoring it", self.path)
            return {}

    def save(self) -> None:
        if self.path is None:
            return
        plain = {
            owner: {pid: {"provider": a.provider, "kind": a.kind, "secret": a.secret.get_secret_value()} for pid, a in auths.items()}
            for owner, auths in self.owners.items()
        }
        token = self.fernet.encrypt(json.dumps(plain).encode())
        self.path.parent.mkdir(parents=True, exist_ok=True)
        staging = self.path.with_name(self.path.name + ".tmp")
        descriptor = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(token)
        staging.replace(self.path)

    def get(self, owner: str, provider: str) -> ProviderAuth | None:
        with self.lock:
            return self.owners.get(owner, {}).get(provider)

    def put(self, owner: str, auth: ProviderAuth) -> None:
        with self.lock:
            self.owners.setdefault(owner, {})[auth.provider] = auth
            self.save()

    def delete(self, owner: str, provider: str) -> None:
        with self.lock:
            if self.owners.get(owner, {}).pop(provider, None) is not None:
                self.save()

    def list_providers(self, owner: str) -> list[str]:
        with self.lock:
            return sorted(self.owners.get(owner, {}))
