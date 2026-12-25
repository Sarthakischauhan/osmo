# Contributing

Thanks for contributing to Osmo. The project pairs Symphony's durable agent harness with a first-class chat SDK that speaks the harness protocol. Keep changes aligned with that separation: the harness owns agent execution and tools; the SDK owns protocol-aware interaction and presentation.

## Prerequisites

- [Bun](https://bun.sh/) and [uv](https://docs.astral.sh/uv/)
- Python 3.11 or newer and [uv](https://docs.astral.sh/uv/)
- An xAI API key for live voice sessions, added in the app's Providers panel (tests do not require one)

## Setup

From the repository root:

```sh
make install
```

## Run locally

Start the Python server from the repository root with `make dev-server` (then add your xAI key under Providers). It listens on `127.0.0.1:8787` by default. In a separate terminal, start the web client with `make dev-web` (or `make dev`):

```sh
make dev-web
```

Vite serves the client on port `5173` and proxies `/ws`, `/api`, `/voice-models` and `/providers` to the local server. You can override the proxy targets with `SYMPHONY_URL` (WebSocket) and `SYMPHONY_HTTP_URL` (HTTP).

## Provider credentials

Models of a provider without a credential arrive `locked`; picking one in the radial ring opens
"Connect provider". Keys are validated with one cheap authenticated request (xAI and OpenAI
`GET /v1/models`, OpenRouter `GET /api/v1/key`, Vercel AI Gateway `GET https://ai-gateway.vercel.sh/v1/credits`) and then kept only on the server:

- `OSMO_CREDENTIALS_FILE`: Fernet-encrypted credentials file (default `~/.config/osmo/credentials.enc`).
- `OSMO_CREDENTIALS_KEY`: Fernet key for that file. When unset, one is generated once into
  `<OSMO_CREDENTIALS_FILE>.key` (mode 0600); losing it makes the stored keys unreadable.
- Keys come only from this store: the `XAI_API_KEY` environment variable is not read.
- `OSMO_SECRET_STORE=infisical` stores them in Infisical instead; see
  [provider storage configuration](docs/configuration.md#provider-keys-file-or-infisical).

OAuth is offered only for OpenRouter, whose documented PKCE flow mints an API key for the user
(the callback is `/providers/openrouter/oauth/callback` on this server). xAI and OpenAI issue keys
only from their consoles, so they are API key only.

## Checks

Run everything CI runs from the repository root; each step prints one line, and only a failing step prints its output:

```sh
make check
```

While you work, run the narrowest check, such as `bun run --filter @osmo/web test` or, from `apps/server`, `.venv/bin/python -m pytest -q tests/test_session.py`. Server tests use a local fake realtime WebSocket, a fake Chrome and mocked HTTP; they need no network connection or API key.

## Standards

The coding standard comes from Symphony, and the layout and agent docs follow HumanLayer:

- `AGENTS.md` (also read through `CLAUDE.md`) maps the repository; each app and package has its own `AGENTS.md` with its checks and invariants.
- `.agents/skills/` holds the longer guides: `repo-commands`, `repo-conventions` (layout, contracts, TypeScript and Python file shape) and `write-pull-requests`.
- Linters do the style work: oxlint for TypeScript and JavaScript, ruff and strict mypy for Python, and `scripts/check-architecture.ts` for package boundaries.
- Commit subjects use [Conventional Commits](https://www.conventionalcommits.org/) (`fix(server): ...`). Run `make hooks` once to check them locally; CI checks every commit of a pull request.

## Architecture notes

- `apps/server` connects its voice session directly to the provider's realtime API. Keys stay server-side.
- The separate `/api` text-run API is built on Symphony's `core_server` (the `symphony-server` package on PyPI).
- `packages/composer` owns microphone capture/playback, the orb, and the browser-side session transport.
- `packages/widgets` defines Osmo widget schemas and renderers and integrates them with the chat SDK.
- `apps/web` composes the browser UI with the chat SDK and Osmo packages.

Keep credentials out of source control and never expose provider keys in browser code.
