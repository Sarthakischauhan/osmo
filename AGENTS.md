# Osmo

## What & why

Voice-first AI workspace built on [Symphony](https://github.com/Sarthakischauhan/symphony) (`core_ai`, `core_harness`, `core_server`) and [Chat SDK](https://github.com/Sarthakischauhan/chat-sdk) (`@sarchauhan/chat`). TypeScript workspaces run on [Bun](https://bun.sh/); the Python FastAPI server runs on [uv](https://docs.astral.sh/uv/).

| Directory | Package | Responsibility |
| --- | --- | --- |
| `server/` | `osmo-server` | Domain-driven FastAPI backend: live voice, Symphony runs, tools, SQLite, integrations |
| `clients/web/` | `@osmo/web` | Vite + React UI and desktop orb/overlay/audio/capture windows |
| `clients/desktop/` | `@osmo/desktop` | Electron host, orb window, audio bridge, opt-in computer support |
| `clients/landing/` | — | Standalone Next.js marketing site |
| `packages/composer/` | `@osmo/composer` | Mic capture/playback, orb, browser session, wire protocol |
| `packages/widgets/` | `@osmo/widgets` | Chat SDK widget schemas and renderers |
| `packages/action-overlay/` | `@osmo/action-overlay` | WebGL overlay for agent actions and annotations |

Server wire shapes mirror `packages/composer/src/protocol.ts` and `packages/widgets/src/schema.ts`; update both sides together. Package boundaries are enforced by `scripts/check-architecture.ts`.

## How

- `make check` runs architecture boundaries, oxlint, typechecks, workspace tests, ruff, mypy, and pytest (`VERBOSE=1` for full logs).
- Never call live provider APIs in tests (use the fake realtime server and fake Chrome).
- Use Conventional Commits (`fix(server): ...`, `refactor(web): ...`); CI checks every non-merge commit.
- Fix root causes rather than adding guards or retries, verify against real outputs, and delete unused code.

## Progressive disclosure

Read only what the current task needs:

<important if="you are editing a specific server domain, client app, or package">
Read `<directory>/README.md` first for its feature map, boundaries, and local commands.
</important>

<important if="you are running builds, checks, installs, or commits">
Read `.agents/skills/repo-commands/SKILL.md`.
</important>

<important if="you are adding modules, tools, widgets, protocol events, or restructuring code">
Read `.agents/skills/repo-conventions/SKILL.md`.
</important>

<important if="you are opening or describing a pull request">
Read `.agents/skills/write-pull-requests/SKILL.md`.
</important>

Docs: `README.md`, `docs/event-stream.md`, `docs/configuration.md`, and `<directory>/README.md`.
