# @osmo/web

Vite + React frontend for the Osmo workspace and Electron desktop renderer windows.

## Feature map (`src/`)

| Folder | Responsibility |
| --- | --- |
| `app/` | Root app shell, navigation, workspace state, and route composition |
| `components/` | Feature dialogs, home workspace (`home/`), and shared UI primitives (`ui/`) |
| `desktop/` | Electron IPC bridges and dedicated renderer windows (audio, capture, overlay, desktop support) |
| `feed/` | Conversation timeline as a view of the event stream, Chat SDK integration, and live widget rendering |
| `hooks/` | Reusable React hooks for session, media, and workspace state |
| `lib/` | Feature-agnostic utilities and API helpers |
| `music/` | Now-playing bar and local/Spotify music controls |
| `orb/` | Floating orb window and orb mood/transcript presentation |
| `providers/` | Provider connection, OAuth/subscription sign-in, and model/voice picker UI |
| `stream/` | The one connection to `GET /api/events`, and hooks that keep a view current from it ([docs](../../docs/event-stream.md)) |

## Commands

```sh
bun run --filter @osmo/web dev
bun run --filter @osmo/web test
bun run --filter @osmo/web typecheck
bun run --filter @osmo/web build
```
