# Osmo Clients

User-facing applications that consume `server/` and `packages/`.

## Feature map

| Client | Package | Stack | Responsibility | Map |
| --- | --- | --- | --- | --- |
| `web/` | `@osmo/web` | Vite + React + TypeScript | Main workspace UI (voice, canvas, Tasks, notes, calendar, providers) and desktop renderer windows | [web/README.md](web/README.md) |
| `desktop/` | `@osmo/desktop` | Electron + Python worker | Always-on-top orb host, audio/capture bridges, consent-gated primary-display computer support | [desktop/README.md](desktop/README.md) |
| `landing/` | — (standalone npm) | Next.js 16 static export | Public Osmo landing page with embedded interactive sample workspace | [landing/README.md](landing/README.md) |

## Commands

```sh
make dev-web       # Vite dev server on :5173
make build         # Build @osmo/web into clients/web/dist
make dev-desktop   # Electron host against dev server
cd clients/landing && npm ci && npm run build
```
