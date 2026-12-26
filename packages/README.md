# Osmo Packages

Reusable TypeScript libraries shared across Osmo clients. Packages never import from `clients/` (enforced by `make architecture`).

## Feature map

| Package | Directory | Responsibility | Map |
| --- | --- | --- | --- |
| `@osmo/composer` | `composer/` | 24 kHz PCM16 audio pipeline, echo guard, local Silero VAD, WebGL orb, radial picker, and wire protocol | [composer/README.md](composer/README.md) |
| `@osmo/widgets` | `widgets/` | Zod widget schemas, Chat SDK renderers, widget CSS kit, and CSP-sandboxed HTML frame | [widgets/README.md](widgets/README.md) |
| `@osmo/action-overlay` | `action-overlay/` | three.js click-through overlay for agent cursor actions, annotations, and sanitized model SVGs | [action-overlay/README.md](action-overlay/README.md) |

## Commands

```sh
make architecture
make lint
make typecheck
make test
```
