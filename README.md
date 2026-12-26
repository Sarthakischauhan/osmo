<p align="center">
  <img src="docs/osmo-orb.svg" alt="Osmo" width="180" />
</p>

<h1 align="center">Osmo</h1>

<p align="center">Voice-first AI workspace built on <a href="https://github.com/Sarthakischauhan/symphony">Symphony</a> and <a href="https://github.com/Sarthakischauhan/chat-sdk">Chat SDK</a>.</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="server/README.md">Server</a> ·
  <a href="clients/README.md">Clients</a> ·
  <a href="packages/README.md">Packages</a> ·
  <a href="docs/configuration.md">Configuration</a>
</p>

## Repository map

| Directory | Responsibility | Map |
| --- | --- | --- |
| `server/` | Domain-driven FastAPI backend: voice proxy, Symphony agent runs, browser/desktop tools, SQLite persistence, credentials, vaults, calendar, music | [server/README.md](server/README.md) |
| `clients/` | User-facing applications: web workspace (`@osmo/web`), Electron desktop host (`@osmo/desktop`), and Next.js landing site | [clients/README.md](clients/README.md) |
| `packages/` | Reusable TypeScript libraries: voice/audio/orb composer, widget schemas & renderers, WebGL action overlay | [packages/README.md](packages/README.md) |
| `docs/` | Runtime configuration, macOS desktop code signing, and brand assets | [docs/configuration.md](docs/configuration.md) |
| `scripts/` | Architecture boundary enforcement (`check-architecture.ts`) and commit-message verification | — |

## Quick start

Prerequisites: [Bun](https://bun.sh/), [uv](https://docs.astral.sh/uv/) (installs Python 3.12 via `make install`), and an xAI API key for default live voice. Tests require no provider keys or network access.

```sh
git clone https://github.com/Sarthakischauhan/osmo.git
cd osmo
make install
```

Start the server and web client in separate terminals:

```sh
make dev-server   # FastAPI server on 127.0.0.1:8787
make dev-web      # Vite client on http://localhost:5173
```

Open `http://localhost:5173`, connect xAI in **Providers**, and start a session from the orb.

- Provider keys are stored server-side only; `XAI_API_KEY` in the environment is not read.
- Vite proxies `/ws`, `/api`, `/voice-models`, `/agent-model`, and `/providers` to `127.0.0.1:8787`.
- Threads, runs, calendar, and automations persist in `~/.config/osmo/osmo.db` (override with `OSMO_DATABASE_FILE`).
- Run `make check` for the full CI suite (architecture, oxlint, typecheck, workspace tests, ruff, mypy, pytest).

**Security note:** Browser automation and desktop computer support act on live websites and your primary display. Review [configuration & approvals](docs/configuration.md#approvals-and-status) and [desktop controls](clients/desktop/README.md) before enabling them; approvals do not roll back completed actions.
