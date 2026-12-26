# Architecture

Osmo combines a voice-first client, a FastAPI session server, Symphony agent execution, and Chat SDK. See [README.md](../README.md) for setup and [configuration.md](configuration.md) for runtime settings and trust boundaries.

## Responsibilities

| Part | Responsibility |
| --- | --- |
| `apps/web` | Workspace UI (conversation, canvas, Tasks, notes, calendar, providers) and desktop renderer windows (orb, overlay, audio, capture). |
| `apps/desktop` | Electron host, orb window, audio bridge, screen stream, and consent-gated native computer support (`python/`). |
| `apps/server` | Provider credentials, live voice proxy, tools, background runs, SQLite persistence, and integrations. |
| `packages/composer` | 24 kHz PCM16 mic capture, playback, echo guard, local Silero VAD, orb, and browser session transport. |
| `packages/widgets` | Zod widget schemas and Chat SDK renderers. |
| `packages/action-overlay` | three.js click-through overlay for agent actions and annotations. |
| Symphony (`core_ai`, `core_harness`, `core_server`) | Model providers, OAuth, voice sessions, tool loop, approval port, and background run lifecycle. |
| Chat SDK (`@sarchauhan/chat`) | Protocol-aware conversation and widget rendering. |

Packages never import apps, and each workspace imports only declared dependencies (`scripts/check-architecture.ts`).

### Web app folders (`apps/web/src`)

| Folder | Holds |
| --- | --- |
| `app/` | Workspace shell: topbar, chat feed, dialogs, hooks |
| `feed/` | Server events reduced into turns, compact agent activity, sound cues |
| `orb/` | Floating orb window |
| `desktop/` | Electron host bridges and overlay, audio, capture renderers |
| `providers/` | Provider connection, sign-in, and model catalogs |
| `components/` | Workspace screens; `ui/` is shadcn |
| `lib/`, `music/` | Zod API clients and shared helpers; local audio and Spotify Connect engines |

### Server packages (`apps/server/src/osmo_server`)

| Package | Holds |
| --- | --- |
| top level | `app` (wiring), `settings`, `protocol` (wire events), `turn_events` (harness events, activity labels), `local_access` (API access guard), `providers`, `subscriptions`, `storage` (SQLite + thread API), `observability` (usage/cost/Langfuse), `web_search`, `github`, `widgets` |
| `credentials/` | `store` (`SecretStore` + encrypted file), `infisical`, `keychain` |
| `logins/` | `store` (saved site logins + CLI), `api` (HTTP routes) |
| `voice/` | `bridge` (socket, voice switching, previews), `turns` (answers, transcript, quick tool calls), `catalog`, `compat` |
| `agent/` | `runs`, `modes` (run presets), `approvals`, `computer`, `drawing`, `svg_code` |
| `computer_use/` | Screen-operating pilot, drivers (`jev`, `model`), and screen stream |
| `browser/`, `calendar/`, `notes/`, `music/` | Integration packages: models, storage, tools, HTTP API |

## Voice and session flow

The client streams 100 ms 24 kHz PCM16 frames to the server's `/ws` session endpoint. The server's default voice path connects directly to xAI Realtime (separate from background-agent model selection). Server events drive tool execution, validated widget payloads, transcripts, audio, and activity state; widget actions return over the session socket.

The wire protocol mirrors `packages/composer/src/protocol.ts` <-> `apps/server/src/osmo_server/protocol.py` and `packages/widgets/src/schema.ts` <-> `apps/server/src/osmo_server/widgets.py`. The separate `/api` text-run interface is built on Symphony's `core_server`.

## Interruptions, echo guard, and local Silero VAD

Talking over Osmo stops speech playback without cancelling background runs. After ~150 ms of detected speech, the client cuts playback locally, sends an interrupt, and discards stale audio until the server confirms.

- `packages/composer/src/echoGuard.ts` holds mic frames during assistant playback unless speech stands out from playback, and replaces music-only frames with silence during local music playback. It never suppresses the first words after playback stops.
- **Local Silero VAD v5** shares the single `getUserMedia` stream using bundled ONNX/WASM/worklet assets under `/vad/` (no CDN fetches, no audio uploaded for VAD).
  - *Osmo silent:* audio streams continuously; provider VAD decides turn boundaries.
  - *Osmo speaking:* echo guard buffers pre-roll; Silero-positive frames that clear the acoustic-level check trigger barge-in.
  - *Local music playing:* Silero-positive speech passes with pre-roll; music-only frames become silence.
  - *Unavailable WASM/model:* falls back to the RMS echo guard without stopping the session.
- **Audio diagnostics:** Open the web app with `?debugAudio=1` (or set `OSMO_AUDIO_DEBUG=1` in desktop) to log frame counters (captured/forwarded/held; no PCM or transcripts).

## Spotify integration

Osmo **does not stream Spotify audio or create a DRM-protected playback device**. Local files play in the embedded audio engine (ducked during speech). Connected Spotify mode sends play, pause, resume, skip, and volume requests to the user's *existing Spotify client* via server-side Spotify Web API calls; OAuth PKCE tokens stay encrypted on the server and never reach the browser.

- Without a connected account or playable result, `music_play` emits `music.command(action="handoff", query=...)`, showing a clickable Spotify search link.
- Connected control requires Spotify Premium, an active Spotify device, and a Spotify developer app (development-mode apps are limited to five authorized users).
- Playback is reported accepted only after the local engine or Spotify Connect succeeds. External Spotify audio cannot be ducked by Osmo.

## Notes

The voice model gets `vault_search`, `vault_read`, and approval-gated `vault_write`; the background agent has no notes or calendar tools. Notes support YAML frontmatter tags and explicit reference links (`[[chat:THREAD_ID]]`, `[[automation:AUTOMATION_ID]]`, `[[event:EVENT_ID]]`) rendered as navigable chips. Referenced content is treated as untrusted data.

## Background work

The voice model delegates via `run_agent` with one of three `core_server` run modes:

- `default`: full background agent. Does not drive the screen directly; delegates on-screen steps to a `core_harness` subagent via `spawn_agent` (inherits run approvals and screen lock; steps appear as the run's phase).
- `computer`: screen-only tasks (`computer` + `screen_draw` tools and a short prompt).
- `draw`: visual explanation beside a spoken answer (`screen_draw` only).

All three share status tracking, approvals, cancellation, and Tasks UI cards.
