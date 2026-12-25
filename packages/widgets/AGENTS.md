# @osmo/widgets

## What & why

Widget schemas (`src/schema.ts`, zod) and their renderers for Chat SDK: agenda, chart, options, browser, html frame and the rest. The server validates the same shapes in `apps/server/src/osmo_server/widgets.py`.

## How

- Fast check: `bun run --filter @osmo/widgets test` and `bun run --filter @osmo/widgets typecheck`

## Invariants

- A schema change lands in `src/schema.ts` and the server's `widgets.py` together; `test/html.test.tsx` reads the server file to check that every class it offers the model exists in the widget kit's CSS.
- The html widget runs model-written markup in a sandboxed frame under `CSP_POLICY`; only actions it declares reach the conversation.
