# Contributing

Osmo pairs Symphony's agent harness (execution and tools) with Chat SDK (protocol-aware interaction and UI). Keep changes aligned with that boundary.

## Setup

Follow [Quick start](README.md#quick-start) (`make install`, `make dev-server`, `make dev-web`). Enable the commit message hook once:

```sh
make hooks
```

## Checks

Run the full CI check suite from the repository root (prints one line per step, output only on failure; pass `VERBOSE=1` for full logs):

```sh
make check
```

While iterating, run the narrowest target:

- `bun run --filter @osmo/<name> test` / `typecheck`
- `cd apps/server && .venv/bin/python -m pytest -q tests/test_<area>.py`
- `make architecture` (workspace import boundaries and `AGENTS.md` caps)

All tests are hermetic (fake realtime WebSocket, fake Chrome, mocked HTTP); never call live provider APIs from tests.

## Standards

- `AGENTS.md` (also linked via `CLAUDE.md`) maps the repo; each app and package has its own `AGENTS.md` with local checks and invariants.
- `.agents/skills/` holds detailed guides: `repo-commands`, `repo-conventions`, and `write-pull-requests`.
- Linters enforce style and correctness: `oxlint` (TS/JS), `ruff` + strict `mypy` (Python), and `scripts/check-architecture.ts`.
- Commits must use [Conventional Commits](https://www.conventionalcommits.org/) (`fix(server): ...`); CI checks every non-merge commit on a PR.
- Keep credentials out of source control and never expose provider keys in browser code. See [docs/configuration.md](docs/configuration.md) for secret-store and trust-boundary details.
