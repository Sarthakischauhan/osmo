# Osmo

## What & why

A voice-first assistant: a [Bun](https://bun.sh/) workspace of TypeScript apps and packages, plus a Python server managed with [uv](https://docs.astral.sh/uv/). Agent execution comes from Symphony (`core_ai`, `core_harness`, `core_server` from PyPI); conversation rendering from Chat SDK (`@sarchauhan/chat`).

| Directory | Package | What it is |
| --- | --- | --- |
| `clients/web/` | `@osmo/web` | Vite + React UI: conversation, canvas, Tasks, notes, calendar, providers; also the orb, overlay, audio and capture windows the desktop app loads |
| `clients/desktop/` | `@osmo/desktop` | Electron host: orb window, audio bridge, consent-gated computer support (Python helpers in `python/`) |
| `server/` | `osmo-server` (`osmo_server`) | FastAPI server: provider keys, live voice, tools, background agent runs, SQLite storage, integrations |
| `packages/composer/` | `@osmo/composer` | Microphone capture and playback, the orb, the browser-side session and its wire protocol |
| `packages/widgets/` | `@osmo/widgets` | Widget schemas and renderers for Chat SDK |
| `packages/action-overlay/` | `@osmo/action-overlay` | three.js overlay that draws the agent's actions and annotations on the screen |
| `clients/clients/landing/` | — | Standalone Next.js site (npm, deployed from `clients/clients/landing/`) |

Packages never import apps, and a workspace imports only what its `package.json` declares (`scripts/check-architecture.ts` enforces both). The server's wire shapes mirror `packages/composer/src/protocol.ts` and `packages/widgets/src/schema.ts`; change both sides together.

## How

- `make check` runs the architecture check, oxlint, every typecheck and test, then ruff, mypy and pytest for the server. It prints one line per step and the output only of a step that fails (`VERBOSE=1` shows everything).
- Never call a live provider API from a test: the server's tests use a fake realtime server and a fake Chrome.
- Use Conventional Commits (`fix(server): ...`, `refactor(web): ...`). Run `make hooks` once to enable the commit-msg hook; CI checks every non-merge commit of a pull request.

## Standing principles

- **Fix root causes:** Trace a failure to the first wrong decision. Never hide an illegal state with a guard, a retry or a swallowed error; fix every instance of the pattern.
- **Prove it works:** Verify against the real artifact (run the test or the app, read the actual output, inspect the diff), never from proxies or "it compiles". Say plainly what you could not run, such as anything that needs a real Mac.
- **Top-of-file comments only:** Only concise top-of-file module headers are allowed in code; no inline or mid-file comments or docstrings. Types, names, tests and docs carry the contract. Model-facing tool descriptions are `description=` strings, not docstrings.
- **Delete what nothing uses:** no unused exports kept alive by their own tests, no styles for elements nobody renders, no one-off scripts.

## Progressive disclosure

Read only what the task needs:

<important if="you are editing a specific app or package">
Read `<directory>/AGENTS.md` first for its boundaries, fast checks and invariants.
</important>

<important if="you are running builds, checks or installs, or committing">
Read `.agents/skills/repo-commands/SKILL.md`.
</important>

<important if="you are adding modules, tools, widgets, protocol events or restructuring code">
Read `.agents/skills/repo-conventions/SKILL.md`.
</important>

<important if="you are opening or describing a pull request">
Read `.agents/skills/write-pull-requests/SKILL.md`.
</important>

Canonical docs: `README.md`, `server/README.md`, `docs/configuration.md`, `README.md`, `<directory>/README.md`.
