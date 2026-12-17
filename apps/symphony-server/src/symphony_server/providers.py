"""Model providers: the credentials the server holds, and core_ai's providers running on them.

Providers go by core_ai's ids (`grok`, `openai`, ...), the same ids its ModelRegistry namespaces and
voice catalog use; their endpoints, headers and token handling are core_ai's. Osmo only decides where a
credential lives: the SecretStore (credentials.py), never the environment. Keys are `SecretStr` in memory,
never logged or returned: `GET /providers` reports only whether a provider is connected.

A provider connects with an API key (checked with one cheap authenticated GET first), with OAuth that
mints its key or token (OpenRouter's PKCE key exchange; "Sign in with Vercel" when
OSMO_VERCEL_OAUTH_CLIENT_ID is set), or, for text only, with a subscription sign-in (subscriptions.py).

`ModelAccess.connect` registers the provider's core_ai text provider under its id on the shared
ModelRegistry, on the subscription when one is signed in (signing in is how a user asks for runs on their
plan) and else on the key; `open_voice` opens core_ai voice sessions on the key.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

import httpx
from core_ai import (
    AnthropicProvider,
    GeminiProvider,
    GrokProvider,
    ModelRegistry,
    OpenAIProvider,
    OpenRouterProvider,
    VercelProvider,
    get_provider,
)
from core_ai.oauth import OAuthToken
from core_ai.oauth.pkce import generate_pkce, generate_state
from core_ai.oauth.runtime import _runtime_from_token
from core_ai.providers.base import BaseProvider
from core_ai.types import Message, StreamEvent
from core_ai.voice import VoiceConfig, VoiceSession, open_voice_session, voice_model
from core_ai.voice.sarvam.realtime import SARVAM_BASE_URL
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from symphony_server.credentials import DEFAULT_OWNER, AuthKind, ProviderAuth, SecretStore, SecretStoreError
from symphony_server.settings import OAuthClient
from symphony_server.voice.catalog import VoiceModel, voice_models
from symphony_server.voice.compat import install_compat

if TYPE_CHECKING:
    from symphony_server.subscriptions import SubscriptionRefresher

log = logging.getLogger("symphony.providers")

# A started OAuth flow must come back within this many seconds.
OAUTH_TTL_S = 600.0
# Pending OAuth flows kept at once; the oldest are dropped first.
OAUTH_PENDING_MAX = 64
CHECK_TIMEOUT_S = 10.0
# An OAuth access token is refreshed when it has less than this many seconds left.
REFRESH_MARGIN_S = 120.0

# core_ai's text provider for each provider that runs text, in automatic agent-selection order.
# Sarvam serves voice only: core_ai has no Sarvam text provider.
TEXT_PROVIDERS: dict[str, Callable[..., BaseProvider]] = {
    "grok": GrokProvider,
    "openai": OpenAIProvider,
    "anthropic": AnthropicProvider,
    "gemini": GeminiProvider,
    "vercel": VercelProvider,
    "openrouter": OpenRouterProvider,
}

# `key_exchange`: OpenRouter's PKCE flow, whose code exchange returns a long-lived API key.
# `authorization_code`: OAuth 2 code + PKCE with a registered client (id and secret from the environment),
# returning an expiring access token and a refresh token.
OAuthStyle = Literal["key_exchange", "authorization_code"]


@dataclass(frozen=True)
class OAuthSpec:
    authorize_url: str
    token_url: str
    style: OAuthStyle = "key_exchange"
    scope: str = ""


@dataclass(frozen=True)
class Provider:
    id: str
    label: str
    # What a credential unlocks today. A connected provider is not necessarily a voice provider.
    capabilities: str
    # One cheap GET under the provider's base URL that succeeds only with a valid key, and how the key is sent.
    check_path: str
    key_header: str = "Authorization"
    key_prefix: str = "Bearer "
    check_headers: tuple[tuple[str, str], ...] = ()
    oauth: OAuthSpec | None = None

    @property
    def base_url(self) -> str:
        """The provider's API, as core_ai calls it."""
        return SARVAM_BASE_URL if self.id == "sarvam" else get_provider(self.id).default_base_url


def label(provider_id: str) -> str:
    """core_ai's display name for a provider."""
    return get_provider(provider_id).label


# Checked against each provider's docs (October 2026):
# - Anthropic: `GET /v1/models` takes the key in `x-api-key` with an `anthropic-version`.
# - Gemini: AI Studio keys only, in `x-goog-api-key`. Google OAuth works for the Gemini API, but core_ai's
#   Gemini text and Live clients send only the key.
# - Vercel: `GET /v1/credits` needs the key (`/v1/models` is public and would accept any key); "Sign in
#   with Vercel" access tokens authenticate AI Gateway model requests.
# - OpenRouter: OAuth PKCE that returns an API key (https://openrouter.ai/docs/use-cases/oauth-pkce).
# - Sarvam: `GET /v2/models` with the `api-subscription-key` header; no OAuth flow.
# - Grok, OpenAI and Anthropic subscriptions (SuperGrok, ChatGPT, Claude) are subscriptions.py's.
PROVIDERS: dict[str, Provider] = {
    p.id: p
    for p in (
        Provider("grok", "xAI", "Voice and background agents", "/models"),
        Provider("openai", label("openai"), "Vision and text models", "/models"),
        Provider(
            "anthropic", label("anthropic"), "Text models", "/v1/models",
            key_header="x-api-key", key_prefix="", check_headers=(("anthropic-version", "2023-06-01"),),
        ),
        Provider(
            "openrouter", label("openrouter"), "Text models", "/key",
            oauth=OAuthSpec("https://openrouter.ai/auth", "https://openrouter.ai/api/v1/auth/keys"),
        ),
        Provider(
            "vercel", "Vercel AI Gateway", "Text models", "/credits",
            oauth=OAuthSpec(
                "https://vercel.com/oauth/authorize", "https://api.vercel.com/login/oauth/token",
                style="authorization_code", scope="openid offline_access",
            ),
        ),
        Provider("gemini", label("gemini"), "Voice and text models", "/models", key_header="x-goog-api-key", key_prefix=""),
        Provider("sarvam", "Sarvam AI", "Voice", "/v2/models", key_header="api-subscription-key", key_prefix=""),
    )
}

# Credentials stored before Osmo took core_ai's provider ids, and the ids they move to.
LEGACY_IDS = {"xai": "grok", "xai-subscription": "grok-subscription"}


def uses_tokens(provider_id: str) -> bool:
    """Whether the provider's OAuth credential is an expiring token set (not a minted key)."""
    oauth = PROVIDERS[provider_id].oauth if provider_id in PROVIDERS else None
    return oauth is not None and oauth.style == "authorization_code"


class CredentialStore:
    """One owner's view of a `SecretStore`: the only source of provider keys."""

    def __init__(self, store: SecretStore, owner: str = DEFAULT_OWNER) -> None:
        self.store, self.owner = store, owner

    def stored(self, provider_id: str) -> ProviderAuth | None:
        try:
            return self.store.get(self.owner, provider_id)
        except SecretStoreError as exc:
            log.warning("could not read the %s credential: %s", provider_id, exc)
            return None

    def token(self, credential_id: str) -> OAuthToken | None:
        """An OAuth credential kept as a core_ai `OAuthToken` (a subscription, a Vercel sign-in), if one is stored."""
        stored = self.stored(credential_id)
        if stored is None or stored.kind != "oauth":
            return None
        try:
            payload = json.loads(stored.secret.get_secret_value())
        except ValueError:
            log.warning("the stored %s token is not valid JSON; sign in again", credential_id)
            return None
        token = OAuthToken.from_json(payload) if isinstance(payload, dict) else None
        return token if token is not None and token.access_token else None

    def save_token(self, credential_id: str, token: OAuthToken) -> None:
        self.save(ProviderAuth(provider=credential_id, kind="oauth", secret=SecretStr(json.dumps(token.to_json()))))

    def secret(self, provider_id: str) -> str | None:
        """The stored key (or current OAuth access token) to call `provider_id` with, if any."""
        if uses_tokens(provider_id):
            token = self.token(provider_id)
            if token is not None:
                return token.access_token
        stored = self.stored(provider_id)
        return stored.secret.get_secret_value() if stored is not None else None

    def connected(self, provider_id: str) -> bool:
        return bool(self.secret(provider_id))

    def save(self, auth: ProviderAuth) -> None:
        try:
            self.store.put(self.owner, auth)
        except SecretStoreError as exc:
            log.error("could not store the %s credential: %s", auth.provider, exc)
            raise HTTPException(502, "the credential store is unavailable") from None

    def remove(self, provider_id: str) -> None:
        try:
            self.store.delete(self.owner, provider_id)
        except SecretStoreError as exc:
            log.error("could not delete the %s credential: %s", provider_id, exc)
            raise HTTPException(502, "the credential store is unavailable") from None

    def migrate(self) -> None:
        """Move credentials stored under Osmo's old provider ids (`xai`) to core_ai's (`grok`)."""
        for old, new in LEGACY_IDS.items():
            auth = self.stored(old)
            if auth is None:
                continue
            if self.stored(new) is None:
                self.save(auth.model_copy(update={"provider": new}))
            self.remove(old)
            log.info("moved the %s credential to %s", old, new)


class TokenResponse(BaseModel):
    """An OAuth 2 token endpoint response (RFC 6749 section 5.1)."""

    access_token: SecretStr
    refresh_token: SecretStr | None = None
    expires_in: float = 3600.0

    def token(self, previous_refresh: str = "", issued_at: float | None = None) -> OAuthToken:
        """The response as a core_ai `OAuthToken`, keeping the previous refresh token when none was sent."""
        refresh = self.refresh_token.get_secret_value() if self.refresh_token is not None else previous_refresh
        expires_at = (time.time() if issued_at is None else issued_at) + self.expires_in
        return OAuthToken(access_token=self.access_token.get_secret_value(), refresh_token=refresh, expires_at=expires_at)


class TokenRefresher:
    """Refreshes `authorization_code` access tokens (Vercel's) shortly before they expire."""

    def __init__(self, store: CredentialStore, client: httpx.AsyncClient, clients: dict[str, OAuthClient]) -> None:
        self.store, self.client, self.clients = store, client, clients

    async def refresh_if_due(self, provider_id: str) -> None:
        token = self.store.token(provider_id) if uses_tokens(provider_id) else None
        registered = self.clients.get(provider_id)
        oauth = PROVIDERS[provider_id].oauth if provider_id in PROVIDERS else None
        if token is None or registered is None or oauth is None or not token.refresh_token:
            return
        if not token.is_expired(skew=REFRESH_MARGIN_S):
            return
        form = {"grant_type": "refresh_token", "refresh_token": token.refresh_token, **registered.form()}
        try:
            response = await self.client.post(oauth.token_url, data=form, timeout=CHECK_TIMEOUT_S)
        except httpx.HTTPError as exc:
            log.warning("could not reach %s to refresh its token: %s", provider_id, type(exc).__name__)
            return
        if response.status_code != 200:
            log.warning("%s refused the token refresh (HTTP %d); sign in again", provider_id, response.status_code)
            return
        self.store.save_token(provider_id, TokenResponse.model_validate_json(response.content).token(token.refresh_token))
        log.info("%s access token refreshed", provider_id)


# ------------------------------------------------------------------ the registry


def subscription_provider(
    provider: str, token: OAuthToken, refresher: SubscriptionRefresher, transport: httpx.AsyncBaseTransport | None = None
) -> BaseProvider:
    """core_ai's text provider on a subscription token, with the endpoint and headers core_ai's OAuth runtime gives
    that token. When the provider rejects the token, it asks `refresher` for a replacement once and retries (core_ai's
    `credential_refresher` hook)."""

    def runtime(current: OAuthToken) -> dict[str, Any]:
        resolved = _runtime_from_token(provider, current)
        if resolved is None:
            raise LookupError(f"core_ai has no subscription runtime for {provider}")
        return {"api_key": resolved.api_key, "base_url": resolved.base_url, "extra_headers": resolved.extra_headers}

    def refresh(current: Any) -> dict[str, Any] | None:
        replacement = refresher.current(provider, rejected=str(getattr(current, "api_key", "")))
        return runtime(replacement) if replacement is not None else None

    config = runtime(token)
    kwargs: dict[str, Any] = {"transport": transport, "extra_headers": config["extra_headers"], "credential_refresher": refresh}
    if config["base_url"]:
        kwargs["base_url"] = config["base_url"]
    if provider == "anthropic":
        kwargs["use_bearer"] = True
    return TEXT_PROVIDERS[provider](config["api_key"], **kwargs)


class ProviderNotConnected(LookupError):
    """A text call reached a provider that has no credential on the server."""


class Disconnected(BaseProvider):
    """What a provider's namespace holds while it has no credential: every call says to connect it."""

    def __init__(self, provider_id: str) -> None:
        self.provider_id = provider_id

    async def stream(
        self,
        model_name: str,
        messages: list[Message],
        tools: list[dict[str, Any]] = [],  # noqa: B006 - BaseProvider's signature
        max_output_tokens: int | None = None,
        reasoning_effort: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        raise ProviderNotConnected(f"{self.provider_id}: no key; connect its provider in the Providers panel")
        yield  # pragma: no cover - makes this an async generator


def key_digest(provider: str, key: str) -> str:
    """An API key's identity for caches, without keeping the key itself."""
    return hashlib.sha256(f"{provider}:{key}".encode()).hexdigest()


# What a provider says when a key's account cannot pay for the request: xAI ("used all available credits",
# "spending limit"), OpenAI ("insufficient_quota", "exceeded your current quota"), Anthropic ("credit balance is too low").
BILLING_ERRORS = ("used all available credits", "spending limit", "insufficient_quota", "exceeded your current quota", "credit balance is too low")


def billing_error(message: str) -> bool:
    """Whether a failed run's message says its API key's account is out of credits."""
    lowered = message.lower()
    return any(phrase in lowered for phrase in BILLING_ERRORS)


class ModelAccess:
    """Voice sessions and previews go through `open_voice`; harness text runs through `registry`. Keys can be
    connected or removed at runtime, so callers `prepare` a provider right before using it."""

    def __init__(
        self,
        registry: ModelRegistry,
        credentials: CredentialStore,
        refresher: TokenRefresher | None = None,
        subscriptions: SubscriptionRefresher | None = None,
        http: httpx.AsyncClient | None = None,
    ) -> None:
        self.registry, self.credentials = registry, credentials
        self.refresher, self.subscriptions, self.http = refresher, subscriptions, http
        # The text models each API key can run, where the provider lists them per key (xAI), by key digest.
        self.listed: dict[str, frozenset[str]] = {}
        # API keys (voice, and text without a subscription), by provider.
        self.keys: dict[str, str] = {}
        # The subscription access token each provider's text runs on, by provider.
        self.tokens: dict[str, str] = {}
        # Providers whose subscription sign-in expired and could not be refreshed: they wait for a new sign-in.
        self.signed_out: set[str] = set()
        # Digests of API keys a provider refused for billing (see `mark_out_of_credits`).
        self.spent: set[str] = set()
        for provider in TEXT_PROVIDERS:
            registry.register(provider, Disconnected(provider))
            self.connect(provider)

    def connect(self, provider: str, *, use_subscription: bool = True) -> bool:
        """Register `provider`'s core_ai text provider on its current credentials; whether it can run text now
        (an API key or a subscription). `voice_ready` says whether it can open voice."""
        key = self.credentials.secret(provider)
        token = self.subscriptions.store.token(provider) if self.subscriptions is not None and use_subscription else None
        access = token.access_token if token is not None else None
        if key == self.keys.get(provider) and access == self.tokens.get(provider):
            return key is not None or access is not None
        if provider in TEXT_PROVIDERS:
            text: BaseProvider = Disconnected(provider)
            if token is not None and self.subscriptions is not None:
                text = subscription_provider(provider, token, self.subscriptions)
            elif key is not None:
                text = TEXT_PROVIDERS[provider](key)
            self.registry.register(provider, text)
        for held, value in ((self.keys, key), (self.tokens, access)):
            if value is None:
                held.pop(provider, None)
            else:
                held[provider] = value
        return key is not None or access is not None

    async def key_text_models(self, provider: str) -> frozenset[str] | None:
        """The text model ids (and aliases) `provider`'s API key can run, when the provider lists them per key;
        None when unknown. An xAI key may be limited to voice: its team then lists no language models, and every
        text run fails with "does not exist or your team ...". Cached per key, so a new key is checked again."""
        key = self.keys.get(provider) if self.connect(provider) else None
        if provider != "grok" or key is None or self.http is None:
            return None
        digest = key_digest(provider, key)
        if digest in self.listed:
            return self.listed[digest]
        try:
            response = await self.http.get(
                f"{PROVIDERS[provider].base_url}/language-models", headers={"Authorization": f"Bearer {key}"}, timeout=CHECK_TIMEOUT_S
            )
            listed = response.json().get("models") if response.status_code == 200 else None
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("could not list the xAI key's text models: %s", type(exc).__name__)
            return None
        if not isinstance(listed, list):
            return None
        ids = frozenset(
            str(name) for model in listed if isinstance(model, dict) for name in (model.get("id"), *(model.get("aliases") or ())) if name
        )
        if not ids:
            log.warning("the xAI key has no text models (its team may be limited to voice); agents use another provider")
        self.listed[digest] = ids
        return ids

    def voice_ready(self, provider: str) -> bool:
        """Whether `provider` has the API key voice sessions need (a subscription is not enough)."""
        return self.connect(provider) and provider in self.keys

    async def prepare(self, provider: str, *, voice: bool = False) -> bool:
        """`connect` (or `voice_ready`, for `voice`), after refreshing the provider's OAuth access token and
        subscription token if they are about to expire."""
        if self.refresher is not None:
            await self.refresher.refresh_if_due(provider)
        if self.subscriptions is not None and not voice:
            if self.subscriptions.store.token(provider) is not None and await asyncio.to_thread(self.subscriptions.current, provider) is None:
                # Signed in, but the sign-in can no longer be refreshed. Never fall back to the API key: the user asked
                # for runs on their subscription, and the key may be a voice key or out of credits. They sign in again.
                self.signed_out.add(provider)
                return False
            self.signed_out.discard(provider)
            return self.connect(provider)
        return self.voice_ready(provider) if voice else self.connect(provider)

    def mark_out_of_credits(self, provider: str) -> None:
        """`provider`'s API key was refused for billing (no credits, spending limit): automatic agent model selection
        skips it until the key changes."""
        if (key := self.keys.get(provider)) is not None:
            self.spent.add(key_digest(provider, key))

    def has_credit(self, provider: str) -> bool:
        """Whether `provider`'s API key has not been refused for billing (see `mark_out_of_credits`)."""
        key = self.keys.get(provider)
        return key is None or key_digest(provider, key) not in self.spent

    def models(self) -> tuple[VoiceModel, ...]:
        """The picker's models, locked where the provider has no key."""
        return tuple(m.model_copy(update={"locked": not self.credentials.connected(m.provider)}) for m in voice_models())

    async def open_voice(self, model: VoiceModel, config: VoiceConfig) -> VoiceSession:
        """Open `model` on its provider's current key; `prepare` it first."""
        spec = voice_model(f"{model.provider}:{model.id}")
        if spec is None:
            raise LookupError(f"{model.id} is not in the core_ai voice catalog")
        return install_compat(await open_voice_session(spec, config, self.keys[model.provider]))


# ------------------------------------------------------------------ HTTP


class SubscriptionInfo(BaseModel):
    """A provider's subscription sign-in (subscriptions.py), offered next to its API key."""

    model_config = ConfigDict(extra="forbid")

    label: str
    connected: bool
    # What the subscription unlocks; less than an API key (no voice).
    capabilities: list[str]


class ProviderInfo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    label: str
    authKinds: list[AuthKind]
    # Whether the provider's API key (or OAuth key) is stored; a subscription does not count.
    connected: bool
    capabilities: list[str] = []
    subscription: SubscriptionInfo | None = None


class ProvidersResponse(BaseModel):
    providers: list[ProviderInfo]


class KeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: SecretStr = Field(min_length=1)


class OAuthKeyResponse(BaseModel):
    key: SecretStr


@dataclass(frozen=True)
class PendingOAuth:
    provider: str
    verifier: str
    started: float
    redirect_uri: str


class OAuthFlows:
    """Started OAuth flows by `state`; each state is single-use and expires after OAUTH_TTL_S."""

    def __init__(self) -> None:
        self.pending: dict[str, PendingOAuth] = {}

    def start(self, provider: str, redirect_uri: str) -> tuple[str, str]:
        """A new flow's (state, S256 challenge)."""
        now = time.monotonic()
        self.pending = {s: p for s, p in self.pending.items() if now - p.started < OAUTH_TTL_S}
        while len(self.pending) >= OAUTH_PENDING_MAX:
            del self.pending[next(iter(self.pending))]
        state, (verifier, challenge) = generate_state(), generate_pkce()
        self.pending[state] = PendingOAuth(provider, verifier, now, redirect_uri)
        return state, challenge

    def finish(self, provider: str, state: str) -> PendingOAuth | None:
        flow = self.pending.pop(state, None)
        if flow is None or flow.provider != provider or time.monotonic() - flow.started >= OAUTH_TTL_S:
            return None
        return flow


def provider_or_404(provider_id: str) -> Provider:
    spec = PROVIDERS.get(provider_id)
    if spec is None:
        raise HTTPException(404, f"unknown provider {provider_id!r}")
    return spec


def create_provider_router(
    store: CredentialStore,
    client: httpx.AsyncClient,
    clients: dict[str, OAuthClient],
    subscription: Callable[[str], SubscriptionInfo | None],
    on_change: Callable[[str], object],
) -> APIRouter:
    router = APIRouter(prefix="/providers")
    flows = OAuthFlows()

    def oauth_ready(spec: Provider) -> OAuthSpec | None:
        """The provider's OAuth flow, when it can run here (a registered client for `authorization_code`)."""
        if spec.oauth is None or (spec.oauth.style == "authorization_code" and spec.id not in clients):
            return None
        return spec.oauth

    def require_oauth(spec: Provider) -> OAuthSpec:
        oauth = oauth_ready(spec)
        if oauth is None:
            raise HTTPException(400, f"{spec.label} OAuth is not available here; use an API key")
        return oauth

    def save(auth: ProviderAuth) -> None:
        store.save(auth)
        on_change(auth.provider)

    @router.get("")
    async def list_providers() -> ProvidersResponse:
        return ProvidersResponse(
            providers=[
                ProviderInfo(
                    id=p.id,
                    label=p.label,
                    authKinds=["api_key", "oauth"] if oauth_ready(p) is not None else ["api_key"],
                    connected=store.connected(p.id),
                    capabilities=[p.capabilities],
                    subscription=subscription(p.id),
                )
                for p in PROVIDERS.values()
            ]
        )

    @router.post("/{provider_id}/key", status_code=204)
    async def connect_key(provider_id: str, body: KeyRequest) -> None:
        spec = provider_or_404(provider_id)
        try:
            response = await client.get(
                spec.base_url + spec.check_path,
                headers={spec.key_header: spec.key_prefix + body.key.get_secret_value(), **dict(spec.check_headers)},
                timeout=CHECK_TIMEOUT_S,
            )
        except httpx.HTTPError as exc:
            log.warning("could not reach %s to validate a key: %s", spec.id, type(exc).__name__)
            raise HTTPException(502, f"could not reach {spec.label} to check the key") from None
        if response.status_code != 200:
            log.info("%s rejected a key (HTTP %d)", spec.id, response.status_code)
            raise HTTPException(400, f"{spec.label} rejected this key")
        save(ProviderAuth(provider=spec.id, kind="api_key", secret=body.key))
        log.info("%s connected with an API key", spec.id)

    @router.delete("/{provider_id}", status_code=204)
    async def disconnect(provider_id: str) -> None:
        spec = provider_or_404(provider_id)
        store.remove(spec.id)
        on_change(spec.id)

    @router.get("/{provider_id}/oauth/start")
    async def oauth_start(provider_id: str, request: Request) -> RedirectResponse:
        spec = provider_or_404(provider_id)
        oauth = require_oauth(spec)
        callback = str(request.url_for("oauth_callback", provider_id=spec.id))
        state, challenge = flows.start(spec.id, callback)
        pkce = {"code_challenge": challenge, "code_challenge_method": "S256", "state": state}
        if oauth.style == "key_exchange":
            query = httpx.QueryParams(callback_url=callback, **pkce)
        else:
            query = httpx.QueryParams(
                client_id=clients[spec.id].client_id, redirect_uri=callback, response_type="code", scope=oauth.scope, **pkce
            )
        return RedirectResponse(f"{oauth.authorize_url}?{query}", status_code=302)

    @router.get("/{provider_id}/oauth/callback", name="oauth_callback")
    async def oauth_callback(provider_id: str, code: str = "", state: str = "", error: str = "") -> RedirectResponse:
        spec = provider_or_404(provider_id)
        oauth = require_oauth(spec)
        flow = flows.finish(spec.id, state)
        if flow is None:
            log.warning("%s OAuth callback with an unknown or expired state", spec.id)
            raise HTTPException(400, "OAuth state mismatch; start the connection again")
        if error or not code:
            raise HTTPException(400, f"{spec.label} did not authorize Osmo" if error else "OAuth callback without a code")
        try:
            if oauth.style == "key_exchange":
                response = await client.post(
                    oauth.token_url,
                    json={"code": code, "code_verifier": flow.verifier, "code_challenge_method": "S256"},
                    timeout=CHECK_TIMEOUT_S,
                )
            else:
                form = {
                    "grant_type": "authorization_code",
                    "code": code,
                    "code_verifier": flow.verifier,
                    "redirect_uri": flow.redirect_uri,
                    **clients[spec.id].form(),
                }
                response = await client.post(oauth.token_url, data=form, timeout=CHECK_TIMEOUT_S)
        except httpx.HTTPError as exc:
            log.warning("could not reach %s to finish OAuth: %s", spec.id, type(exc).__name__)
            raise HTTPException(502, f"could not reach {spec.label}") from None
        if response.status_code != 200:
            log.info("%s refused the OAuth code (HTTP %d)", spec.id, response.status_code)
            raise HTTPException(400, f"{spec.label} refused the authorization")
        if oauth.style == "key_exchange":
            save(ProviderAuth(provider=spec.id, kind="oauth", secret=OAuthKeyResponse.model_validate_json(response.content).key))
        else:
            store.save_token(spec.id, TokenResponse.model_validate_json(response.content).token())
            on_change(spec.id)
        log.info("%s connected with OAuth", spec.id)
        return RedirectResponse(f"/#connected={spec.id}", status_code=303)

    return router
