<p align="center">
  <img src="docs/osmo-orb.svg" alt="Osmo" width="180" />
</p>

<h1 align="center">Osmo</h1>

<p align="center"><strong>Think out loud. Put ideas to work.</strong></p>

<p align="center">A voice-first AI assistant for your conversations, research, notes, and everyday tasks.<br />Talk naturally, see results on an interactive canvas, and keep going while Osmo works in the background.</p>

<p align="center">
  <a href="#get-started"><strong>Get started</strong></a> ·
  <a href="clients/desktop/README.md">Desktop app</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="#repository-map">Repository map</a>
</p>

## An assistant to think with—and work alongside

Osmo is building toward a **Muse**: an assistant that feels like part of your workspace, not another prompt box. Start with a conversation. Turn it into research, a note, a scheduled task, or a change to your code. Hear the answer when that is enough; open the canvas when you need to see and interact with the work.

### Speak naturally. Keep your train of thought.

Have a live voice conversation and interrupt when you want to change direction. Osmo pairs spoken answers with transcripts and interactive widgets, so useful results do not disappear when the audio ends.

### Delegate the work, not the conversation.

Send research and browser tasks to a background agent while you keep talking. Follow progress in the chat or in Tasks, add a note while it works, and answer when it needs a decision, an approval or a token. Take over the browser yourself at any time. A run cut off by a server restart is marked interrupted, never silently lost.

### Bring your day into the same workspace.

Search and edit local Markdown notes. Keep events in a calendar and schedule automations that start a task, send a notification, or append to a note. Play local music—or connect Spotify in the desktop app—with playback that quiets down while Osmo speaks.

### Stay close, without taking over your screen.

Use Osmo in the browser or as a desktop app with a compact, always-on-top orb. When you explicitly enable computer support, it can inspect your primary screen and help with mouse and keyboard actions. You stay in control of when that access starts and stops.

## Try a conversation

> “Research this topic while we talk through the options.”
>
> “Find my notes about the launch and help me draft the next steps.”
>
> “Open a PR on owner/repo that fixes the typo in the README.”
>
> “Look at my screen and help me find the browser settings.”

Available actions depend on the providers and optional tools you connect. Computer support requires native consent and a vision model. Spotify playback requires Premium and desktop setup.

## One workspace, several ways to work

```mermaid
flowchart LR
  You[Your voice] --> Osmo[Osmo]
  Osmo <--> Canvas[Conversation and interactive canvas]
  Osmo <--> Tasks[Research and browser tasks]
  Osmo <--> Day[Notes, calendar and automations]
  Osmo <--> Desktop[Opt-in computer support]
```

## Get started

Osmo currently runs from source. You will need **[Bun](https://bun.sh/)**, **[uv](https://docs.astral.sh/uv/)** (installs Python 3.12 via `make install`), and a provider connection; an **xAI API key** is the default path for live voice.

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

Open `http://localhost:5173`, connect xAI in **Providers**, and start a session from the orb. Provider keys are stored server-side only; threads, runs, calendar, and automations persist in `~/.config/osmo/osmo.db`.

**[Set up the desktop app →](clients/desktop/README.md)** — launch the orb, configure computer support, and review OS permissions and packaging limits.

## Built on Symphony and Chat SDK

[Symphony](https://github.com/Sarthakischauhan/symphony) powers agent execution and tools. [Chat SDK](https://github.com/Sarthakischauhan/chat-sdk) brings the conversation and interactive UI together. Osmo makes them a voice-first workspace.

## Repository map

| Directory | Responsibility | Map |
| --- | --- | --- |
| `server/` | Domain-driven FastAPI backend: voice proxy, Symphony agent runs, browser/desktop tools, SQLite persistence, credentials, vaults, calendar, music | [server/README.md](server/README.md) |
| `clients/` | User-facing applications: web workspace (`@osmo/web`), Electron desktop host (`@osmo/desktop`), and Next.js landing site | [clients/README.md](clients/README.md) |
| `packages/` | Reusable TypeScript libraries: voice/audio/orb composer, widget schemas & renderers, WebGL action overlay | [packages/README.md](packages/README.md) |
| `docs/` | Runtime configuration, macOS desktop code signing, and brand assets | [docs/configuration.md](docs/configuration.md) |
| `scripts/` | Architecture boundary enforcement (`check-architecture.ts`) and commit-message verification | — |

**Before enabling tools:** browser actions and computer support can affect real websites and your desktop. Review [approvals and browser controls](docs/configuration.md#approvals-and-status) and [desktop controls and limits](clients/desktop/README.md) before enabling them; approval prompts do not undo actions already taken.
