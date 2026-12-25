---
name: repo-commands
description: Install, run, check, build and commit in the Osmo repository using its standard commands.
---

# Repository commands

```sh
make install                              # bun install + the server's .venv in apps/server
make hooks                                # enable the Conventional Commits commit-msg hook
make check                                # everything CI checks, one line per step, output only on failure
make dev-server                           # the Python server on 127.0.0.1:8787
make dev-web                              # Vite on :5173, proxied to the server
make dev-desktop                          # the Electron app against the dev server
make build                                # the web build the server and the desktop app ship
bun run --filter @osmo/<name> test        # one workspace's tests (vitest; node --test for desktop)
bun run --filter @osmo/<name> typecheck   # one workspace's types
cd apps/server && .venv/bin/python -m pytest -q tests/test_<area>.py
cd landing && npm ci && npm run build     # the landing site is its own npm project
```

## Testing

- Tests need no provider keys and no network. Server tests use the fake realtime server (`tests/conftest.py`) and the fake Chrome (`tests/fake_chrome.py`); web and package tests use jsdom.
- Run the narrowest check while you work, then `make check` before you push.
- The desktop typecheck needs the Electron package installed; packaging is proven only by the `Desktop app` workflow on macOS. Say when a change was not tried on a real Mac.
- Lint rules are oxlint's correctness set (`.oxlintrc.json`) and ruff's correctness set (`apps/server/pyproject.toml`). Fix violations rather than adding ignores.

## Commits

- Subjects use Conventional Commits: `type(scope): description`, with types `feat fix docs style refactor perf test build ci chore revert` and scopes such as `web`, `desktop`, `server`, `composer`, `widgets`, `action-overlay`. Mark breaking changes with `!` and a `BREAKING CHANGE:` footer.
- One logical change per commit, with every check passing at each commit.
- Commits and pull requests carry only the author: no co-author trailers and no tool attribution.
- Never push to `main`; work on a branch and open a pull request.
