# Osmo desktop

Electron host for the Osmo workspace and floating orb, with an isolated preload bridge for opt-in primary-display computer support. Symphony owns the tool loop; the desktop app operates only the local **primary display**.

## Feature map

| Path | Responsibility |
| --- | --- |
| `src/main.js`, `src/app.js` | Electron lifecycle, single-instance lock, workspace & orb windows |
| `src/server.js` | Spawns loopback Python `server/`, passes per-launch token via stdin |
| `src/session-controller.js`, `src/session-contract.js` | Single voice WebSocket ownership and renderer IPC contract |
| `src/audio-port.js`, `src/stream.js`, `src/overlay.js` | Audio bridge, screen streaming, and WebGL action-overlay window |
| `src/desktop-worker.js`, `python/` | Consent-gated primary-display accessibility, screen capture, and input worker |
| `src/policy.js`, `src/tray.js`, `src/window-mode.js`, `src/window-state.js` | Security policy, tray menu, and orb/workspace window geometry |
| `scripts/` | Python bundling, macOS code signing, and packaged smoke tests |

## Run from source

Prerequisites: Bun, uv, Python 3.12.

```sh
make install
cd server && uv pip install -p .venv 'pyautogui>=0.9.54,<1' && cd ../..
make build
bun run desktop
```

The app spawns a loopback Python server, serves `clients/web/dist`, and stops the server on quit. It generates a per-launch secret token passed to the server over stdin (never env/logs). Requests are authenticated via an `HttpOnly; SameSite=Strict` cookie (renderer windows), WebSocket subprotocol (main voice socket), or `X-Osmo-Desktop-Token` header (tray). Set `OSMO_DESKTOP_URL` + `OSMO_DESKTOP_TOKEN` to attach to an existing loopback server (remote origins are rejected).

For hot reload against a separate server:

```sh
OSMO_TOOLS=search,osmo,vault,calendar,music,desktop make dev-server
bun run dev:desktop
```

## Windows, session, and audio

- **Workspace & Orb (`/#orb`):** Only one is visible at a time (opens to the orb). Main owns the single voice WebSocket and audio bridge; both windows communicate over the typed IPC contract (`src/session-contract.js`, `src/preload.cjs`), so switching or reloading windows preserves the session. That socket carries audio and session state; each window follows the conversation itself on `GET /api/events` ([docs/event-stream.md](../../docs/event-stream.md)). **Cmd/Ctrl+Shift+O** toggles between workspace and orb; closing the workspace hides to the orb and revokes computer support (**Quit** exits). Changing threads ends the voice session and revokes native control.
- **Hidden audio renderer (`/#audio`):** Electron's main process has no Web Audio / `getUserMedia`, so a hidden window runs `MicCapture` and `PcmPlayer` over IPC (`AudioPort` in `src/audio-port.js`). Only this window is granted microphone permission (`allowMicrophone` in `src/policy.js`).
- **Orb moods:** Driven by `clients/web/src/orb/orbMood.ts` and `packages/composer/src/orbVisual.ts` (screenshotted in CI by `clients/web/e2e/orb-moods-shots.ts`). Single-click waits 500 ms (`clients/web/src/lib/singleClick.ts`) so double-click expands without starting a call.

## Use

1. Start a voice session from the orb.
2. Enable **Computer support** and approve the native consent dialog.
3. Stop anytime via **Stop computer support**, the Osmo menu, or global **Ctrl/Cmd+Shift+Escape** (also kills any running input subprocess). Ending the session, disconnecting, reloading, or closing the window revokes control.

### Computer support mechanics

- **Pilot & Accessibility (`computer` tool):** `do` invokes `osmo_server.computer_use`. On macOS, `python/screen.py` / `python/ax.py` reads the front app's controls via read-only macOS Accessibility (~0.1 s, no pixels; installed via the `desktop` extra's `pyobjc-framework-ApplicationServices`), opens apps by name via `NSWorkspace`, and sends input with `expect: {pid}` so `python/input.py` refuses input if another app came to front. `observe` takes a screenshot and queries `OSMO_DESKTOP_VISION_MODEL` (or the run's model); only text observations return to conversation history.
- **Screen stream (`/#capture`, `src/capture-preload.cjs`):** While computer support is active, a hidden window captures the primary display via `getDisplayMedia`, probes for changes (default 8 fps), and streams changed JPEGs (plus 2 s keyframes) as `desktop.frame` (held briefly in server memory, never persisted). Moving the pointer manually while no agent input is running sends `desktop.user` and stops the pilot. Set `OSMO_SCREEN_STREAM=0` to disable (see [docs/configuration.md](../../docs/configuration.md) for tuning vars).
- **Action & annotation overlay (`/#overlay`, `src/overlay-preload.cjs`):** Transparent, click-through three.js window (`@osmo/action-overlay`) showing agent actions before they fire (420 ms lead before click, 120 ms before type/key/scroll) and read-only annotations (`screen_draw`: points, highlights, arrows, sketches, sanitized SVG code, diagrams, charts). Hidden during screenshots so the vision model never sees it. Disable via the Osmo menu or `OSMO_ACTION_OVERLAY=0`.
- **Security boundaries:** Every IPC handler checks `authorize` against allowed windows; iframe IPC is rejected; native operations are serialized and require active consent; moving the pointer to a screen corner triggers PyAutoGUI's failsafe. Approvals/stops do not roll back input already sent.

## OS setup and limits

- **macOS:** Grant Screen Recording and Accessibility to a signed Osmo build, then quit (`Cmd+Q`) and reopen. Unsigned builds lose grants; in dev, grant your terminal. See [docs/desktop-signing.md](../../docs/desktop-signing.md).
- **Windows:** Requires a Python interpreter with `pyautogui`.
- **Linux:** X11 required for input (Wayland input unsupported).
- Primary display only; click coordinates are normalized and mapped to logical display bounds.
- Typing supports ASCII, newline, and tab. Dragging, secondary monitors, arbitrary shell execution, and wake-word listening are not implemented.

## Build installers & CI

```sh
bun run dist:desktop                      # DMG / NSIS / AppImage under clients/desktop/release
bun run --filter @osmo/desktop pack       # unpacked app for local testing
```

Builds bundle web assets, server source, and a uv-managed CPython 3.12 runtime (override at runtime with `OSMO_DESKTOP_PYTHON`). On macOS, run `bun run --filter @osmo/desktop signing:create` once for a stable local self-signed identity ([docs/desktop-signing.md](../../docs/desktop-signing.md)).

- **CI (`.github/workflows/desktop.yml`):** Builds an unsigned DMG on Apple Silicon, installs `Osmo.app`, and runs `node scripts/smoke-packaged.js` (verifies bundled server token auth and workspace/orb/audio/overlay rendering). Signed releases require `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, and a castLabs EVS account.
- **castLabs Electron & VMP signing:** `package.json` uses castLabs Electron (`v45.2.1+wvcus`) and `scripts/vmp-sign.cjs` (`afterPack`). Set `OSMO_VMP_SIGN=skip` for unsigned local/CI builds (`OSMO_VMP_PYTHON` selects the Python with `castlabs-evs`). Note: Spotify control now uses server-side Spotify Connect rather than Widevine Web Playback SDK.
