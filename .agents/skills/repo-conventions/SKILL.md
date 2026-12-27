---
name: repo-conventions
description: Follow Osmo's folder layout, module boundaries, wire contracts and TypeScript and Python file shape.
---

# Repository conventions

## Layout

- `server/` holds the FastAPI backend; `clients/` holds user-facing apps (`web`, `desktop`, `landing`); `packages/` holds libraries the apps share. A package directory is its name without the scope (`packages/widgets` is `@osmo/widgets`).
- Packages never import apps; a workspace imports only what its `package.json` declares. `make architecture` enforces both.
- `clients/web/src/` is grouped by feature (`app/`, `feed/`, `orb/`, `desktop/`, `providers/`, `components/`, `lib/`, `music/`, `stream/`). A new file goes in the folder of the feature it serves; `lib/` is for code with no feature of its own.
- `server/src/osmo_server/` keeps shared modules at the top and one package per integration or concern; the package owns its models, storage, tools and HTTP API, and `app.py` wires it.
- Tests live in each workspace's `test/` (TypeScript) or `tests/` (Python), named after what they cover.

## Contracts

- The browser and server speak `packages/composer/src/protocol.ts` and `server/src/osmo_server/protocol.py`; widget props are `packages/widgets/src/schema.ts` and `server/src/osmo_server/widgets.py`. Change both sides in one commit.
- Anything that happens in a conversation is published on `EventStream` (`docs/event-stream.md`): a new event, not a new route to poll, and a screen is a pure function of a snapshot plus events. Anything that waits for the user is an `InputDesk` wait.
- UIs render structured events; they never parse prose or scrape output.
- Approvals, browser controls, computer support and credential storage are trust boundaries. Changes there are behavioural, not cosmetic: describe them in the pull request and update `docs/configuration.md` or `clients/desktop/README.md` when a guarantee changes.
- Docs describe what is in the tree today, with paths that exist.

## TypeScript shape

- Named exports only; no `any`; parse anything from the network or another process with zod at the boundary.
- A React component per `PascalCase.tsx` file, hooks as `useThing.ts`, other modules `camelCase.ts`.
- Pure logic (reducers, geometry, parsing) stays out of components so tests can call it directly.
- Do not hand-edit `clients/web/src/components/ui/` beyond Osmo's radius and scroll classes (it is shadcn), or `landing/public/app/` (a recorded build; see `landing/scripts/README.md`).

## Python shape

- **File:** `from __future__ import annotations`, standard library, third-party, then absolute `osmo_server` imports (no relative imports). Constants next, then public types and functions, then `_private` helpers. Split a module only when it owns two unrelated jobs.
- **Function:** one job; return values rather than mutating distant state; pass inputs as arguments; prefer module-level functions.
- **Class:** when data and behaviour stay together, when callers need a replaceable `Protocol`, or for a small stateful parser. Not a bag of functions; no boolean mode flags that hide a second class.
- Types are strict (`mypy --strict`); pydantic models validate everything that crosses the wire.

## Comments

Only concise top-of-file module header comments are allowed. Do not add inline or mid-file comments or docstrings. Names, types, tests and docs carry the contract. Model-facing tool text is a `description=` string, not a docstring.
