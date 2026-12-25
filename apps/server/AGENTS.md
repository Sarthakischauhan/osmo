# osmo-server

## What & why

The FastAPI server (`osmo_server`): it holds provider keys, proxies live voice sessions, runs tools, starts background agent runs on Symphony's `core_server`, and stores threads and runs in SQLite. `src/osmo_server/` keeps wiring and shared modules at the top level and one package per concern: `voice/`, `agent/`, `computer_use/`, `browser/`, `calendar/`, `notes/`, `music/`. `docs/architecture.md` maps each module.

## How

- Setup: `make install` (creates `.venv` here)
- Fast check: `.venv/bin/python -m pytest -q tests/test_<area>.py`
- Lint and types: `.venv/bin/ruff check src tests` and `.venv/bin/mypy` (strict)
- Everything: `make server-check server-test`

## Invariants

- Provider keys and tokens never leave the server: not in events, logs, or responses to the browser.
- `protocol.py` mirrors `packages/composer/src/protocol.ts` and `widgets.py` mirrors `packages/widgets/src/schema.ts`; change both sides in the same commit.
- Tests are hermetic: the fake realtime server in `tests/conftest.py`, the fake Chrome in `tests/fake_chrome.py`, no network, no keys.
- Imports are absolute (`from osmo_server.x import y`); ruff bans relative imports.
- An integration package owns its models, storage, tools and HTTP API; `app.py` wires them.

<important if="you are changing approvals, the browser agent, computer use or credentials">
Read `docs/configuration.md` (approvals, browser controls, secret stores) first; these are the trust boundaries.
</important>
