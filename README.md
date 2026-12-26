<p align="center">
  <img src="docs/osmo-orb.svg" alt="Osmo" width="180" />
</p>

<h1 align="center">Osmo</h1>

<p align="center">Voice-first AI workspace built on <a href="https://github.com/Sarthakischauhan/symphony">Symphony</a> and <a href="https://github.com/Sarthakischauhan/chat-sdk">Chat SDK</a>.</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="apps/desktop/README.md">Desktop app</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

## Capabilities

- **Live voice + canvas:** Duplex voice sessions with interruption/barge-in, transcripts, and structured interactive widgets (`@osmo/composer`, `@osmo/widgets`).
- **Background agent runs:** Delegate research, browser automation, GitHub, and screen tasks to Symphony `core_server` runs while continuing the voice conversation. Approval-gated tools pause for user confirmation; runs cut off by a server restart are marked interrupted.
- **Workspace tools:** Local Markdown note vaults (FTS5 search + file watcher), calendar with RRULE recurrence and `.ics` import/export, scheduled automations, and local/Spotify Connect music playback.
- **Desktop app (`@osmo/desktop`):** Electron host with an always-on-top orb window, consent-gated primary-display computer support, screen streaming, and a WebGL action/annotation overlay (`@osmo/action-overlay`).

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
- Vite proxies `/ws`, `/api`, `/voice-models`, `/agent-model`, and `/providers` to `127.0.0.1:8787` (override with `SYMPHONY_URL` and `SYMPHONY_HTTP_URL`).
- Threads, runs, calendar, and automations persist in `~/.config/osmo/osmo.db` (override with `OSMO_DATABASE_FILE`).

## Documentation

- [Architecture](docs/architecture.md) — workspace layout, voice/audio pipeline, background run modes, and wire boundaries.
- [Configuration](docs/configuration.md) — secret stores, provider sign-in, tools, browser/computer-use controls, approvals, vaults, calendar, and music.
- [Desktop app](apps/desktop/README.md) — Electron windows, IPC/token security, computer support, OS permissions, and packaging.
- [Contributing](CONTRIBUTING.md) — checks, commit conventions, and coding standards.

**Security note:** Browser automation and desktop computer support act on live websites and your primary display. Review [approvals and browser controls](docs/configuration.md#approvals-and-status) and [desktop controls](apps/desktop/README.md#use) before enabling them; approvals do not roll back completed actions.
