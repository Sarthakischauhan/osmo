# @osmo/composer

## What & why

The browser side of a voice session: microphone capture (24 kHz PCM16), playback, the echo guard and local Silero VAD, the orb and its radial model picker, and the session client. `src/protocol.ts` is the wire contract with the server.

## How

- Fast check: `bun run --filter @osmo/composer test` and `bun run --filter @osmo/composer typecheck`

## Invariants

- `src/protocol.ts` changes together with `apps/server/src/osmo_server/protocol.py`.
- The echo guard never suppresses the first words after playback stops (`src/echoGuard.ts`, covered by its test).
- The VAD model and ONNX runtime are bundled by `apps/web/vite.config.ts` from this package's dependencies; nothing is fetched from a CDN.
