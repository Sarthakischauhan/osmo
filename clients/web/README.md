# @osmo/web

Vite + React frontend for the Osmo workspace and Electron desktop renderer windows.

## Feature map (`src/`)

| Folder | Responsibility |
| --- | --- |
| `app/` | Root app shell, navigation, workspace state, and route composition |
| `components/` | Feature dialogs, home workspace (`home/`), and shared UI primitives (`ui/`) |
| `desktop/` | Electron IPC bridges and dedicated renderer windows (audio, capture, overlay, desktop support) |
| `feed/` | Conversation timeline, Chat SDK integration, and live widget rendering |
| `hooks/` | Reusable React hooks for session, media, and workspace state |
| `lib/` | Feature-agnostic utilities and API helpers |
| `music/` | Now-playing bar and local/Spotify music controls |
| `orb/` | Floating orb window and orb mood/transcript presentation |
| `providers/` | Provider connection, OAuth/subscription sign-in, and model/voice picker UI |

## Commands

```sh
bun run --filter @osmo/web dev
bun run --filter @osmo/web test
bun run --filter @osmo/web typecheck
bun run --filter @osmo/web build
```
