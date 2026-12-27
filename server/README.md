# Osmo Server

Domain-driven FastAPI backend (`osmo_server`) built on Symphony (`core_ai`, `core_harness`, `core_server`).

## Feature map (`src/osmo_server/`)

### Core

| File | Responsibility |
| --- | --- |
| `app.py` | FastAPI composition root: wires dependencies, middleware, domain routers, and static web mount |
| `__main__.py`, `serve.py` | CLI entrypoint (`python -m osmo_server`) and the server that closes event streams before it stops |
| `settings.py` | Environment config, tool categories, and defaults |
| `local_access.py` | Loopback host check, desktop token cookie/header/subprotocol auth |
| `protocol.py` | Shared wire protocol event schemas (mirrors `packages/composer/src/protocol.ts`) |
| `turn_events.py` | Shared voice/agent turn event builders |
| `observability.py` | Langfuse tracing and `/usage` router |
| `widgets.py` | Server-side widget validation and `WidgetBoard` (mirrors `packages/widgets/src/schema.ts`) |

### Domains

| Domain | Responsibility | Key entrypoints |
| --- | --- | --- |
| `agent/` | Background runs, execution modes, waits for the user, secrets, notes to a run, computer & SVG drawing tools | `runs.py`, `inputs.py`, `secrets.py`, `board.py`, `approvals.py`, `modes.py`, `drawing.py`, `svg_code.py` |
| `browser/` | CDP Chrome automation, session pool, autopilot, network guard, botauth, snapshots | `sessions.py`, `tools.py`, `cdp.py`, `guard.py` |
| `calendar/` | Local calendar, RRULE recurrence, `.ics` import/export, scheduled automations | `router.py`, `store.py`, `scheduler.py`, `models.py` |
| `computer_use/` | Primary-display desktop pilot, drivers (`jev`, `model`), actions, screen stream | `pilot.py`, `actions.py`, `screen.py`, `stream.py` |
| `credentials/` | Encrypted secret storage (Fernet file, OS keychain, Infisical) | `store.py`, `keychain.py`, `infisical.py` |
| `integrations/` | External tools: GitHub API and Exa web search | `github.py`, `web_search.py` |
| `logins/` | Saved website logins for browser automation | `router.py`, `store.py` |
| `music/` | Local audio library (Mutagen tags) and Spotify Connect playback | `tools.py`, `library.py`, `spotify.py` |
| `notes/` | Markdown note vaults with SQLite FTS5 search and file watcher | `router.py`, `index.py` |
| `providers/` | Model provider credentials, API-key/OAuth connect, and subscription sign-in | `credentials.py`, `subscriptions.py` |
| `stream/` | The one event stream: publish, save, follow, `GET /api/events`, transcript ([docs](../docs/event-stream.md)) | `hub.py`, `router.py`, `transcript.py` |
| `threads/` | SQLite persistence for threads, events, runs, and usage; thread HTTP API | `storage.py`, `router.py` |
| `voice/` | Duplex voice WebSocket proxy, model/voice catalog, preview cache, turn management | `router.py`, `bridge.py`, `catalog.py`, `turns.py` |

## Commands

```sh
# From repo root
make dev-server
make server-check   # ruff + mypy strict
make server-test    # full pytest suite

# Targeted pytest (from server/)
.venv/bin/python -m pytest -q tests/test_<area>.py
```
