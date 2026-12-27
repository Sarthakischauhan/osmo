# @osmo/composer

Browser voice session transport, audio pipeline, local VAD, and WebGL orb primitives.

## Feature map (`src/`)

| Module | Responsibility |
| --- | --- |
| `useOsmoSession.ts` | React hook managing duplex WebSocket voice sessions, barge-in, and turn state |
| `client.ts` | Low-level WebSocket client and reconnect/subprotocol handling |
| `protocol.ts` | Wire protocol types: the event stream and the voice session (mirrors `server/src/osmo_server/protocol.py`) |
| `pcm.ts` | 24 kHz PCM16 microphone capture and audio playback worklets |
| `sileroVad.ts` | Local ONNX Silero VAD turn detection (bundled by Vite, no CDN fetch) |
| `echoGuard.ts` | Playback-aware echo suppression and barge-in gating |
| `orbGl.ts`, `orbVisual.ts` | WebGL orb shader renderer and visual state mapping |
| `radial-picker/` | Radial voice/mode selector component |

## Commands

```sh
bun run --filter @osmo/composer test
bun run --filter @osmo/composer typecheck
```
