# Osmo desktop

Electron hosts the existing Osmo voice UI, with an isolated preload bridge for opt-in computer
support. Symphony still owns the tool loop. The native app operates the **primary display**;
it does not automate the server's desktop.

## Run from source

Install the repository's prerequisites (Bun, uv, Python 3.12), then:

```sh
make install
cd apps/server
uv pip install -p .venv 'pyautogui>=0.9.54,<1'
cd ../..
make build
bun run desktop
```

The app starts a loopback Python server, serves the built web UI, and stops its server on quit.
It generates a secret token per launch and hands it to that process on stdin (never in its environment,
never logged). A server already running on the port is reused only when it echoes that same token; another
healthy local server is not trusted with native access. The server then answers only requests carrying the
token: the windows get it as an HttpOnly, SameSite=Strict session cookie set before they load, main's voice
socket as a WebSocket subprotocol and its tray requests as the `X-Osmo-Desktop-Token` header. So neither a web
page, a page in the agent's browser nor a script the agent runs can call the API. With `OSMO_DESKTOP_URL` the
app uses `OSMO_DESKTOP_TOKEN` if you set it for both.
Connect the voice and agent providers through the existing Providers UI. No keys go into Electron.
The agent reads screenshots with its own model when that model takes images (the default Grok, GPT and
Claude models do). Set `OSMO_DESKTOP_VISION_MODEL` (for example `openai:gpt-4.1`) to use another connected
image-capable model. A realtime voice model is not a vision model.

For hot reload, run the backend separately with desktop tools enabled, then:

```sh
# Terminal 1 (from repository root)
OSMO_TOOLS=search,osmo,vault,calendar,music,desktop make dev-server
# Terminal 2
bun run dev:desktop
```

## Sidebar and appearance

Electron uses the same persistent thread sidebar as the web app: create, reopen, rename, fork
and delete threads. The footer adds provider connections, native computer support, and Day/Night
appearance. Collapsing the sidebar keeps computer support available in the header.

Models and voices are chosen by hovering or keyboard-focusing the orb. There is no separate
model picker pill. The home screen follows the local time through dawn, morning, midday,
dusk, evening and night, with shared monospace artwork and reduced-motion support.

Changing threads ends the active voice session and revokes native control. Stored threads and
background runs keep PR #14's persistence and approval behavior.

## Two windows, one session

The app has the full window and a small always-on-top **orb** window (`/#orb` of the same page). Only
one shows at a time, and the orb is what the app opens to. Main owns the voice session (the one
Symphony WebSocket, and its audio); both windows only ask for it and listen, over one typed IPC
contract (`src/session-contract.js`, mirrored in `src/preload.cjs`). Switching windows, or reloading
one, never ends or duplicates the session.

- Minimizing or closing the full window, or **Cmd/Ctrl+Shift+O**, hides it and shows the orb.
  Closing also revokes computer support; **Quit** in the Osmo menu quits.
- Double-clicking the orb, or the same shortcut, shows the full window and hides the orb.
- The orb starts 24 px in from the lower right of the work area. Hovering it opens the agent log
  below it, or above it when there is no room below.
- While you talk to it, the orb shows a live caption in the same place: your question, read in word
  by word as its transcript arrives, then each step Osmo takes (tools, widgets, background runs and
  approvals) as it starts and finishes, then the end of what it is saying. The caption stays for a
  few seconds after the turn ends; hovering it opens the full agent log. Speech is transcribed once
  you stop talking, because core-ai reports the user's transcript only when it is complete.

- The bar beside the orb shows one thing at a time: the tool Osmo is calling while it runs, otherwise the end of
  what it is saying, and while a task waits for your OK, a black bar with a yellow trim labelled **Needs you**, with
  the app's Approve and Deny buttons.
  The answer and the status are a pill while they hold one line and take the app's 3px corners once they wrap;
  **Needs you** keeps 3px corners throughout.
- The orb has moods, so it says what is going on without a transcript: a satellite circles it while a background
  task runs, a ring beats while a task waits for your OK, it hops when a task finishes,
  shakes and turns rose when one fails or the call errors, and dims into slow breathing after ten quiet minutes.
  While Osmo speaks it moves to a made-up voice, since the call's audio level never reaches this window. Hovering it
  shows what it is doing in a tooltip. The moods are `orbMood` (`apps/web/src/orb/orbMood.ts`) and the presets in
  `packages/composer/src/orbVisual.ts`; `apps/web/e2e/orb-moods-shots.ts` screenshots each one.
- A single click on the orb starts the session only after the double-click window has passed, so a
  double-click only expands. No platform API reports the double-click interval (the DOM has none, and
  Electron has none), so `apps/web/src/lib/singleClick.ts` uses a fixed 500 ms.
- The orb adopts the thread the workspace has open (reported over `workspace:thread`); the workspace
  window is the only sender. With no thread open, the session starts a new one.

**Audio.** Electron's main process has no way to capture a microphone or play sound (no
`getUserMedia`, no Web Audio, no Node audio API), so main keeps a third, hidden window (`/#audio` of
the same page, `show: false`) whose only job is audio. It reuses the composer's `MicCapture` and
`PcmPlayer`, and talks to main over the same typed contract: `audio:start`/`audio:stop` and
`audio:play`/`audio:flush` come from main, `audio:started` and `audio:frame` (PCM16 mic frames) go
back. Main implements `AudioPort` (`src/audio-port.js`) over those messages; the socket and session
stay in main, so the call survives switching windows. Only that window may use the microphone
(`allowMicrophone` in `src/policy.js`, checked against its web contents). If it crashes, the call
ends and the page reloads. Output levels and previews do not cross the contract, so the orb's level
stays flat in Electron.

## Use

1. Start a voice session with the orb.
2. Click **Computer support**, then approve the native dialog.
3. Ask, for example, “Look at my screen and help me find the browser settings.”
4. Stop with **Stop computer support**, the Osmo menu, or **Ctrl/Cmd+Shift+Escape** globally.
   Ending the voice session in the app, disconnecting, reloading, or closing the window also revokes control,
   so keep the session open while the agent works on the screen.

`computer` with `do` hands a whole goal to the server's computer-use pilot (`osmo_server.computer_use`). It
reads the front app's controls with `observe` (`python/screen.py`: macOS Accessibility, read-only, about 0.1 s, no
pixels), opens apps by name with `open` (NSWorkspace, never a path), and sends each click, type, key and scroll with
`expect: {pid}`, the app it saw in front: `input.py` refuses the input when another app is in front by then, so a
window switch never receives a click meant for the old screen. Accessibility permission is required for this; the
`desktop` extra installs `pyobjc-framework-ApplicationServices` for it.

`computer` with `observe` takes a fresh screenshot and asks the vision model (`OSMO_DESKTOP_VISION_MODEL`, or the
run's own model) a specific question. Every click, type, key and scroll comes back with such a look at the result
unless the agent passes `observe: false` to chain steps. Only the textual observation is passed back to the model. Images are sent to the
vision provider and are not added to conversation history by this tool. The `computer` tool belongs to
the background agent: the voice model hands screen work to it with run_agent, and the agent observes,
clicks, types, presses keys and scrolls. A run acts only through the desktop app that has its thread open with computer support on (looked up on
every action, so a reconnect or a server restart does not strand a run); disconnecting or revoking consent stops
pending native work without granting another thread control.

**The screen stream.** While computer support is on, a fifth, hidden window (`/#capture` of the same page, preload
`src/capture-preload.cjs`) streams the primary display, the way OpenAI's Skydive watches the screen instead of taking
a screenshot per step. It opens the display with `getDisplayMedia` (main's display-media handler hands that window the
primary display with no picker, and no other window may capture), samples it 8 times a second into a 96×54 grey
probe, and sends a JPEG frame (at most 1280 px wide) only when the probe changed, with how much of the screen moved,
plus a keyframe of a still screen every 2 s (`apps/web/src/desktop/captureRenderer.ts`). Main forwards frames to Symphony as
`desktop.frame` only while computer support is on; the server keeps a few seconds in memory and never stores them
(`osmo_server.computer_use.stream`). Main also watches the pointer (`src/stream.js`): when it moves while no agent
input is running (and not just after one), main sends `desktop.user`, and the pilot stops and leaves the screen to
you. If capture fails, computer support carries on with screenshots. `OSMO_SCREEN_STREAM=0` turns the stream off; see
[docs/configuration.md](../../docs/configuration.md) for its other settings. The stream may show the overlay (it is
not taken off the screen for it); the drivers are told to ignore it.

**Seeing what the agent does.** While computer support is on, a transparent, click-through overlay window
(`/#overlay` of the same page, drawn by `@osmo/action-overlay` with three.js) covers the primary display and shows
each action as it happens: the agent's cursor gliding to the target and clicking, the text it types, the keys it
presses, its scrolls, and a brief look when it takes a screenshot, with the agent's own short name for the target
(`label`, for example "the Send button") beside it. Main tells the overlay just before each action and waits a
moment (420 ms before a click, 120 ms before typing, keys or a scroll) so the cursor arrives before the real
input does (`src/overlay.js`). The overlay never takes the mouse or the focus, so typing still goes where the agent
aimed it, and it is taken off the screen for each screenshot (and excluded from captures where the OS supports
it), so the vision model never sees it. Its preload (`src/overlay-preload.cjs`) only listens: the page cannot
reach the session or computer support. If the overlay fails or crashes, the action runs anyway and the page
reloads. To turn it off, uncheck **Show agent actions on screen** in the Osmo menu, or launch with
`OSMO_ACTION_OVERLAY=0`. Without WebGL it draws nothing.

**Drawing to explain.** The agent can also show the user something without touching the screen (`annotate`, the
server's `screen_draw` tool): point at a control (the cursor flies there with a speech bubble), ring or underline a
region, draw an arrow, a sketch or anything the model writes as SVG code, or lay a diagram or a chart over the page. The
code is read and painted by the overlay package alone, never by the page as HTML, so it cannot run or load anything. Main checks only its shape
(a known `kind`, at most 64 KB as JSON) and passes it to the overlay, which parses and draws it
(`parseAnnotation` in `@osmo/action-overlay`). It runs no input, takes no screenshot and waits for no lead, so it
neither waits for nor blocks the action in progress, and a screenshot still takes the overlay (and its drawings) off
the screen. The result says whether it was shown, and if not why: `overlay_off`, `computer_support_off` or
`overlay_unavailable`.

The app rejects requests unless native consent is active, validates each input, serializes native
operations, rejects iframe IPC, and invalidates in-flight operations when control stops. The stop
shortcut also kills a running input subprocess. Moving the pointer to a screen corner triggers
PyAutoGUI's failsafe. These mechanisms do not roll back input already sent.

## OS setup and limits

- **macOS:** grant Screen Recording and Accessibility to a signed Osmo build, then quit (Cmd+Q)
  and reopen it. Unsigned builds lose the grants; in development, grant your terminal instead. See
  [docs/desktop-signing.md](../../docs/desktop-signing.md).
- **Windows:** use a Python interpreter with PyAutoGUI installed.
- **Linux:** X11 is required for input. Wayland input is not supported in this first version.
- Primary display only. Click coordinates are normalized relative to the full screenshot,
  mapped to logical display bounds so Retina scaling does not double the coordinates.
- Typing currently supports ASCII, newline and tab. Dragging, secondary monitors, arbitrary
  scripts, shell execution, and background wake-word listening are not implemented.
- The first version uses visual grounding, not an accessibility tree. Observe after each action
  and confirm the outcome. The tool instructs the model to ask before consequential actions;
  it does not enforce a per-action approval dialog.

## Build installers

```sh
bun run dist:desktop
# Or create an unpacked app for testing:
bun run --filter @osmo/desktop pack
```

Build on the target OS. Electron Builder emits DMG, NSIS, or AppImage under `apps/desktop/release`.
Web assets, Python server source, and a uv-managed CPython 3.12 runtime with the server and
PyAutoGUI dependencies are included. The packaged app uses that runtime unless
`OSMO_DESKTOP_PYTHON` overrides it. On macOS, run `bun run --filter @osmo/desktop signing:create`
once so local builds are signed with a stable self-signed identity
([docs/desktop-signing.md](../../docs/desktop-signing.md)). Developer ID signing, notarization, and
automatic updates are still follow-up release work.

### CI

`.github/workflows/desktop.yml` builds the production DMG on a macOS (Apple silicon) runner for every
push to `main` and every pull request, installs `Osmo.app` from it and runs
`node scripts/smoke-packaged.js <Osmo.app/Contents/MacOS/Osmo>`: the bundled server must start and
prove the launch's token, and the workspace, orb, audio and overlay windows must render the web app (the
overlay with WebGL or, on a runner without a GPU, without it; the log says which). The DMG is
kept as a run artifact for 7 days. CI has no signing secrets, so its build is unsigned
(`CSC_IDENTITY_AUTO_DISCOVERY=false`) and not VMP-signed (`OSMO_VMP_SIGN=skip`). A signed release would
need a Developer ID certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`), notarization credentials
(`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) and a castLabs EVS account on the runner.

### Music and Widevine

The app runs on castLabs' [Electron for Content Security](https://github.com/castlabs/electron-releases)
(`v45.2.1+wvcus`, the `electron` dependency points at its release), which adds the Widevine CDM that
Spotify's Web Playback SDK needs. The CDM downloads on first start; the app waits for it before opening
the window, and only grants the protected-media permission to Spotify's player in Osmo's own window.

Widevine also wants the packed app VMP-signed by castLabs EVS, which `scripts/vmp-sign.cjs` does as
electron-builder's `afterPack` hook, after packing and before codesign. Once per machine:

```sh
python3 -m pip install --upgrade castlabs-evs
python3 -m castlabs_evs.account signup   # or: reauth, for an existing account
```

EVS keeps its tokens in its own config, never in this repository. Linux has no VMP and skips the step;
`OSMO_VMP_SIGN=skip` packs without it for a local test build (Widevine may then refuse Spotify), and
`OSMO_VMP_PYTHON` picks the Python that has `castlabs-evs`. A dev run (`bun run dev`) is unsigned too:
local files play, Spotify may not.

`OSMO_DESKTOP_URL` attaches to an already-running loopback HTTP origin and disables managed server
startup; remote origins are rejected. `OSMO_DESKTOP_PYTHON` overrides the Python used for both
managed server startup and input. `OSMO_DESKTOP_VISION_MODEL` is read by the server, not the renderer.
