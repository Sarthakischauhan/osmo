"""Web Bot Auth: signing the agent browser's requests so sites can tell it is Osmo's agent (opt-in).

Web Bot Auth (an IETF draft built on HTTP Message Signatures, RFC 9421) lets an agent say who it is with a signature
rather than by pretending to be a person. Cloudflare, Akamai, HUMAN and Vercel check it; ChatGPT agent, Browserbase
and Cloudflare's own browsers sign this way. Each request gets three headers:

    Signature-Agent: "https://osmo.example"
    Signature-Input: sig1=("@authority" "signature-agent");created=...;expires=...;keyid="...";alg="ed25519";nonce="...";tag="web-bot-auth"
    Signature: sig1=:<Ed25519 signature, base64>:

A signature on its own grants nothing. Sites trust it once the operator publishes the public key at
`<Signature-Agent>/.well-known/http-message-signatures-directory` (`directory_response` builds that response) and,
for Cloudflare, registers it with Cloudflare's bot submission form. Until then, signing is harmless but unrecognised.
It identifies the agent: it never makes the browser look like a person, and Osmo does not try to.

Keys: `python -m symphony_server.browser.botauth keygen keychain` makes a new Ed25519 private key in the OS keychain
(keychain.py) and prints its public JWK and key id; `keygen KEY_FILE` writes it to a PEM file instead (only the owner
can read it). OSMO_WEB_BOT_AUTH_KEY is `keychain` or that file, and OSMO_WEB_BOT_AUTH_AGENT the https:// origin that
will serve the key directory.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from symphony_server.keychain import Keychain, os_keychain

# How long a signature is good for: short, as Cloudflare checks no nonces (a minute is plenty for one request).
SIGNATURE_SECONDS = 60
DIRECTORY_SECONDS = 300
LABEL = "sig1"
DIRECTORY_PATH = "/.well-known/http-message-signatures-directory"
DIRECTORY_TYPE = "application/http-message-signatures-directory+json"
# The keychain account of the signing key, when it is kept there (OSMO_WEB_BOT_AUTH_KEY=keychain).
KEY_ACCOUNT = "web-bot-auth-key"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def public_jwk(key: Ed25519PublicKey) -> dict[str, str]:
    """The public key as an OKP JSON Web Key (only kty, crv and x: never the private part)."""
    raw = key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {"kty": "OKP", "crv": "Ed25519", "x": b64url(raw)}


def thumbprint(jwk: dict[str, str]) -> str:
    """The key's JWK thumbprint (RFC 7638 over crv, kty and x, as RFC 8037 does for OKP keys): its `keyid`."""
    canonical = json.dumps({name: jwk[name] for name in ("crv", "kty", "x")}, separators=(",", ":"), sort_keys=True)
    return b64url(hashlib.sha256(canonical.encode()).digest())


def authority(url: str) -> str:
    """The `@authority` of a request: its host in lower case, with the port only when it is not the scheme's default."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if ":" in host:
        host = f"[{host}]"
    default = {"http": 80, "https": 443}.get(parts.scheme)
    return host if parts.port in (None, default) else f"{host}:{parts.port}"


class BotAuth:
    """Signs requests for Web Bot Auth with one Ed25519 key, as the agent whose key directory is at `agent`."""

    def __init__(self, key: Ed25519PrivateKey, agent: str) -> None:
        parts = urlsplit(agent)
        if parts.scheme != "https" or not parts.hostname or parts.path not in ("", "/") or parts.query or parts.fragment:
            raise ValueError(f"OSMO_WEB_BOT_AUTH_AGENT must be an https:// origin (like https://osmo.example), not {agent!r}")
        self.key, self.agent = key, f"https://{parts.netloc}"
        self.jwk = public_jwk(key.public_key())
        self.keyid = thumbprint(self.jwk)

    @classmethod
    def load(cls, key_file: Path, agent: str) -> BotAuth:
        key = serialization.load_pem_private_key(key_file.expanduser().read_bytes(), password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError(f"{key_file} is not an Ed25519 private key (make one with: python -m symphony_server.browser.botauth keygen FILE)")
        return cls(key, agent)

    def parameters(self, components: str, created: int, expires: int, tag: str, nonce: str | None) -> str:
        nonce_part = f';nonce="{nonce}"' if nonce is not None else ""
        return f'({components});created={created};expires={expires};keyid="{self.keyid}";alg="ed25519"{nonce_part};tag="{tag}"'

    def sign(self, lines: list[str], parameters: str) -> str:
        base = "\n".join([*lines, f'"@signature-params": {parameters}'])
        return base64.b64encode(self.key.sign(base.encode())).decode()

    def headers(self, url: str, now: float | None = None, nonce: str | None = None) -> dict[str, str]:
        """The Signature-Agent, Signature-Input and Signature headers for a request to `url`."""
        created = int(time.time() if now is None else now)
        agent_header = f'"{self.agent}"'
        parameters = self.parameters('"@authority" "signature-agent"', created, created + SIGNATURE_SECONDS, "web-bot-auth", nonce or b64url(secrets.token_bytes(32)))
        signature = self.sign([f'"@authority": {authority(url)}', f'"signature-agent": {agent_header}'], parameters)
        return {"Signature-Agent": agent_header, "Signature-Input": f"{LABEL}={parameters}", "Signature": f"{LABEL}=:{signature}:"}

    def directory_response(self, now: float | None = None) -> tuple[str, dict[str, str]]:
        """The key directory to serve at `agent` + DIRECTORY_PATH: its JSON body and the headers it must carry (the
        directory signs itself, over the authority it was requested at, as Cloudflare checks)."""
        created = int(time.time() if now is None else now)
        parameters = self.parameters('"@authority";req', created, created + DIRECTORY_SECONDS, "http-message-signatures-directory", None)
        signature = self.sign([f'"@authority";req: {authority(self.agent)}'], parameters)
        body = json.dumps({"keys": [self.jwk]})
        return body, {"Content-Type": DIRECTORY_TYPE, "Signature-Input": f"{LABEL}={parameters}", "Signature": f"{LABEL}=:{signature}:"}


def load_bot_auth(key_file: str | None, agent: str | None, keychain: Keychain | None = None) -> BotAuth | None:
    """OSMO_WEB_BOT_AUTH_KEY (`keychain`, or a key file) and OSMO_WEB_BOT_AUTH_AGENT: both set turns signing on,
    neither leaves it off."""
    if not key_file and not agent:
        return None
    if not key_file or not agent:
        raise ValueError("Web Bot Auth needs both OSMO_WEB_BOT_AUTH_KEY (keychain, or a key file) and OSMO_WEB_BOT_AUTH_AGENT (an https:// origin)")
    if key_file == "keychain":
        pem = keychain.get(KEY_ACCOUNT) if keychain is not None else None
        if pem is None:
            raise ValueError("OSMO_WEB_BOT_AUTH_KEY=keychain, but the keychain has no Web Bot Auth key: run botauth keygen keychain")
        key = serialization.load_pem_private_key(pem.encode(), password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError("the keychain's Web Bot Auth key is not an Ed25519 private key")
        return BotAuth(key, agent)
    return BotAuth.load(Path(key_file), agent)


def keygen(path: Path | None, keychain: Keychain | None = None) -> dict[str, str]:
    """Make a new Ed25519 private key in `keychain` (when `path` is None) or the file `path` (readable by its owner
    only), and return its public JWK and key id. An existing key is never overwritten."""
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    jwk = public_jwk(key.public_key())
    if path is None:
        if keychain is None:
            raise ValueError("there is no keychain to keep the key in")
        if keychain.get(KEY_ACCOUNT) is not None:
            raise FileExistsError(f"the {keychain.label} has a Web Bot Auth key already (a key is never overwritten)")
        keychain.set(KEY_ACCOUNT, pem.decode())
        return {"keyid": thumbprint(jwk), "jwk": json.dumps(jwk)}
    if path.exists():
        raise FileExistsError(f"{path} exists: pick another file (a key is never overwritten)")
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as file:
        file.write(pem)
    return {"keyid": thumbprint(jwk), "jwk": json.dumps(jwk)}


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] != "keygen":
        print("usage: python -m symphony_server.browser.botauth keygen keychain|KEY_FILE", file=sys.stderr)
        return 2
    if argv[1] == "keychain":
        store = os_keychain()
        if store is None:
            print("this machine has no OS keychain: pass a key file instead", file=sys.stderr)
            return 1
        made = keygen(None, store)
    else:
        made = keygen(Path(argv[1]).expanduser())
    print(f"key id: {made['keyid']}\npublic key (JWK): {made['jwk']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
