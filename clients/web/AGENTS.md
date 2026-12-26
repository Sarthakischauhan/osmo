# @osmo/web

## What & why

The Vite + React UI. `src/main.tsx` picks the window from the URL hash: the workspace (`App.tsx`), or, inside the desktop app, the floating orb (`#orb`), the click-through overlay (`#overlay`), and the hidden audio (`#audio`) and screen-capture (`#capture`) renderers.

| Folder | Holds |
| --- | --- |
| `src/app/` | The workspace shell: topbar, chat feed, dialogs and its hooks |
| `src/feed/` | The conversation feed: reducing server events into turns, compact agent activity, sound cues |
| `src/orb/` | The floating orb window: placement, drag, mood, caption |
| `src/desktop/` | Bridges to the Electron host and the overlay, audio and capture renderers |
| `src/providers/` | Provider connection, sign-in and the model catalogs |
| `src/components/` | Workspace screens (calendar, notes, workbench, dialogs); `ui/` is shadcn |
| `src/lib/` | API clients with zod schemas, and small shared helpers |
| `src/music/` | Local playback (ducked while Osmo speaks) and Spotify Connect remote control |

## How

- Fast check: `bun run --filter @osmo/web test` and `bun run --filter @osmo/web typecheck`
- Build: `make build` (the server serves `dist/`; the desktop app packages it)
- Dev: `make dev-server` and `make dev-web`; Vite proxies `/ws`, `/api`, `/providers`, `/voice-models` and `/agent-model` to the server.

## Invariants

- Render structured server events; never parse prose or scrape output. Parse every API response with its zod schema in `src/lib/` or `src/providers/`.
- Every scrolling container carries `osmo-scroll`, and buttons use `--radius-button`: `test/previewBox.test.ts` and `test/radius.test.ts` read the sources and `styles.css` to hold this.

<important if="you are changing the orb, its moods or the floating window">
CI screenshots every mood (`e2e/orb-moods-shots.ts`); read `clients/desktop/README.md` for how the orb window is placed.
</important>
