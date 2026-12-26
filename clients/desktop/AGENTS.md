# @osmo/desktop

## What & why

The Electron host: the workspace and orb windows, the hidden audio and capture windows, the overlay, the tray, and computer support. Main-process code is plain ES modules in `src/` typechecked from JSDoc (`checkJs`); preloads are `src/*-preload.cjs`. The Python that reads the screen and sends input lives in `python/` and runs as one kept-alive worker (`python/desktop_worker.py`).

## How

- Fast check: `bun run --filter @osmo/desktop test` (`node --test`, with a fake pyautogui under `test/support/`)
- Typecheck: `bun run --filter @osmo/desktop typecheck` (needs the Electron package installed)
- Packaging is proven only on macOS: the `Desktop app` workflow builds the DMG, installs it and smoke-tests it.

## Invariants

- Every IPC handler calls `authorize` with the windows allowed to use it.
- Computer support acts only while the user's consent is active, on the primary display, and input aimed at an app that is no longer in front is refused (`python/input.py`).
- `DEFAULT_TOOLS` in `src/server.js` matches `DEFAULT_TOOL_CATEGORIES` in `apps/server/src/osmo_server/settings.py`; `test/server.test.js` checks it.
- Files under `python/` are copied to the packaged app's resources by name (`package.json` `build.extraResources`); keep both in step.

<important if="you are changing consent, input, the overlay or packaging">
Read `README.md` in this directory first; it is the user-facing description of these controls.
</important>
