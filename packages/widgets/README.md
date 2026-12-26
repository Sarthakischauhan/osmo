# @osmo/widgets

Zod widget schemas and Chat SDK renderers for structured interactive canvas cards.

## Feature map (`src/`)

| Module | Responsibility |
| --- | --- |
| `schema.ts` | Zod schemas for all widget types (mirrors `server/src/osmo_server/widgets.py`) |
| `registry.tsx` | Chat SDK widget renderer registry and dispatch |
| `frame.tsx`, `controls.ts` | Shared widget chrome and interactive action controls |
| `kit/` | Shared widget CSS utility kit (validated against server `widgets.py` in `test/html.test.tsx`) |
| `agenda.tsx`, `chart.tsx`, `browser.tsx`, `asciiArt.tsx` | Built-in structured widget renderers |
| `html.tsx` | CSP-sandboxed iframe renderer for model-authored HTML widgets |

## Commands

```sh
bun run --filter @osmo/widgets test
bun run --filter @osmo/widgets typecheck
```
