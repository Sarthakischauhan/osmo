# Configuration

`server` owns provider credentials, tools, background runs, and persistence. See [README.md](../README.md) for local setup and [server/README.md](../server/README.md) for system boundaries.

## Provider keys: file or Infisical

Keys added in **Connect provider** stay server-side behind `SecretStore` (`server/src/osmo_server/credentials/store.py`). `OSMO_SECRET_STORE` selects the backend:

- `file` (default): Fernet-encrypted file at `OSMO_CREDENTIALS_FILE` (default `~/.config/osmo/credentials.enc`). Key comes from `OSMO_CREDENTIALS_KEY` or the OS keychain (legacy `<OSMO_CREDENTIALS_FILE>.key` is migrated to the keychain on first start; kept as mode `0600` when no keychain exists).
- `infisical`: [Infisical](https://infisical.com) via `infisicalsdk` machine-identity universal auth.

`GET /providers` reports only connection status; keys are never returned or logged. `XAI_API_KEY` is not read from the environment.

### Infisical setup

Create a machine identity with read/create/edit/delete access under `/osmo` in your Infisical project, then set:

| Variable | Value |
| --- | --- |
| `OSMO_SECRET_STORE` | `infisical` |
| `INFISICAL_CLIENT_ID` | Machine identity Client ID |
| `INFISICAL_CLIENT_SECRET` | Machine identity Client Secret |
| `INFISICAL_PROJECT_ID` | Infisical project ID |
| `INFISICAL_ENV` | Environment slug (e.g. `prod`) |
| `INFISICAL_CACHE_TTL_S` | Optional read cache TTL in seconds (default `60`) |
| `INFISICAL_SITE_URL` | Optional (default `https://app.infisical.com`) |

Tokens refresh automatically before `expiresIn` (and retry once on 401; a second failure returns 502). Cache clears on connect/disconnect. Each credential is stored at `/osmo/<owner>/<provider>/KEY` (owner is currently `default`) with auth kind (`api_key` or `oauth`) in the secret comment.

### Provider sign-in and OAuth

- **Subscription sign-in:** Grok, ChatGPT, and Claude support `core_ai` subscription sign-in for background-agent text runs (tokens stored in `~/.symphony/oauth/` or `$SYMPHONY_HOME/oauth/`). Live voice still requires an API key.
- **OAuth:** OpenRouter uses PKCE (`/providers/openrouter/oauth/callback`). Vercel AI Gateway supports OAuth when `OSMO_VERCEL_OAUTH_CLIENT_ID` and `OSMO_VERCEL_OAUTH_CLIENT_SECRET` are set.

## Tools, browser, and computer use

`OSMO_TOOLS` is a comma-separated list of enabled tool categories (default: all). `OSMO_AGENT_MODEL` sets the default background-agent model.

### Computer-use pilot

| Variable | Purpose |
| --- | --- |
| `OSMO_COMPUTER_DRIVERS` | Ordered drivers tried per step (default `jev,model`); an unsure driver hands off to the next. |
| `TYPESAFE_API_KEY` | Enables the `jev` driver (TypeSafe Jev control-based decision model). Off when unset. |
| `OSMO_JEV_MODEL` | Jev model name (default `jev-1.16.0`). |
| `OSMO_COMPUTER_MODEL` | Model for the `model` driver (`provider:model`); falls back to `OSMO_DESKTOP_VISION_MODEL`, then the run's model. Receives a screenshot/clip when fewer than 8 readable controls exist or pixels changed without a control change. |
| `OSMO_COMPUTER_REVIEW_S` | Countdown seconds before a confirmed send/buy/post/delete runs; moving the mouse cancels it. Default `3`, `0` disables, max `30`. |
| `OSMO_SCREEN_STREAM` | Desktop app: `0` disables the screen stream. |
| `OSMO_SCREEN_STREAM_FPS` | Desktop app: change-probe sample rate, `1`–`30` (default `8`). Only changed frames are sent. |
| `OSMO_SCREEN_STREAM_KEYFRAME_MS` | Desktop app: still-screen keyframe interval in ms (default `2000`). |
| `OSMO_SCREEN_STREAM_MAX_WIDTH` | Desktop app: max frame width in px (default `1280`). |
| `OSMO_SCREEN_STREAM_QUALITY` | Desktop app: JPEG quality `0.3`–`0.95` (default `0.6`). |

### Agent browser

Osmo auto-detects Chrome, Chromium, Edge, or Brave (`OSMO_BROWSER_PATH` overrides).

| Setting | Behavior |
| --- | --- |
| `OSMO_BROWSER_VISIBLE=1` | Opens a visible browser window in addition to streaming (default: headless). |
| `OSMO_BROWSER_PROFILE=1` | Uses persistent profile at `~/.config/osmo/browser-profile` (or a custom directory path). |
| `OSMO_BROWSER_RULES` | Per-site rules, e.g. `github.com=allow,news.example=ask,bank.example=deny`. |
| `OSMO_BROWSER_CONNECT=chrome` | Drives your running Chrome in its own window (enable `chrome://inspect/#remote-debugging` in Chrome 144+). Also accepts `ws://`, `wss://`, or `http://host:port` DevTools URLs. |
| `OSMO_WEB_BOT_AUTH_KEY`, `OSMO_WEB_BOT_AUTH_AGENT` | Signs requests with [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/) (both required): Ed25519 key file (or `keychain`) and `https://` origin serving `/.well-known/http-message-signatures-directory`. |

Each thread gets one CDP-driven browser in its own process group, streamed into a widget. Tools: `browser_open`, `browser_read`, `browser_click`, `browser_type`, `browser_scroll`, `browser_back`, `browser_forward`, `browser_press`, `browser_select`, `browser_wait` (up to 10 s). Browsers close on **Close**, server shutdown, or 30 min idle (when no run is active); startup reaps orphaned processes.

### Bot checks and handoff

Osmo uses no stealth patches, fake fingerprints, or CAPTCHA solvers:

- **Detection:** After each step, Osmo detects bot challenges and block pages (403/429, CAPTCHA frames). The tool returns `blocked` and refuses to click/type into challenges.
- **Handoff:** `browser_handoff` asks the user to complete the check or sign in (up to 10 min wait), resuming automatically once cleared or when the user taps Done / hands back control.
- **Trusted sessions & identity:** Use `OSMO_BROWSER_CONNECT=chrome` or `OSMO_BROWSER_VISIBLE=1` + `OSMO_BROWSER_PROFILE=1` for fewer challenges. For Web Bot Auth, generate a key with `uv run python -m osmo_server.browser.botauth keygen ~/.config/osmo/web-bot-auth.pem` (or `keychain`) and serve `BotAuth.directory_response`.

### Secrets and saved logins

Secrets are stored in the OS keychain via `keyring` under service `Osmo` (credentials file key, saved login passwords, Web Bot Auth key). A GitHub token the user gives a task with **Remember** ticked goes there too; any other secret given to a task stays in memory until the task or Osmo ends. Without a keychain (or with `OSMO_KEYCHAIN=0`), they fall back to Fernet-encrypted `secrets.enc` beside the credentials file.

Saved logins never expose passwords to the model:

- **Fill:** `browser_fill_login` always requires user approval regardless of site rules, verifies exact origin (same scheme/host/port, `www.` normalized, never plain `http`), and injects credentials in an isolated script world. `browser_read` never returns field values.
- **Save:** Only offered when the user submits a sign-in form during Take over or `browser_handoff` (held in memory only, expires in 5 min).
- **Import & manage:** Export Chrome CSV manually and run `python -m osmo_server.logins import-chrome "Chrome Passwords.csv"` (then delete the CSV). Manage with `python -m osmo_server.logins list|delete ID` or `GET /api/logins`, `DELETE /api/logins/{id}`. Metadata lives at `OSMO_LOGINS_FILE` (default `~/.config/osmo/logins.json`).

### Takeover, profiles, and site rules

In fullscreen, **Take over** blocks all agent browser tools until **Hand back**. `browser_type` refuses sensitive fields (passwords, OTPs, payment cards). Only one thread holds the persistent profile at a time; others use throwaway profiles. On a site where the user took over, `allow` rules no longer skip approval.

Site rules match subdomains (`*.site` matches subdomains only; longest pattern wins): `allow` (no prompt unless taken over), `ask` (always prompt), `deny` (blocks navigation, redirects, and tools).

### Approvals and status

`OSMO_APPROVAL_TOOLS` lists tools that pause for **Approve / Deny** (`POST /api/inputs/{id}`; see [event-stream.md](event-stream.md#waiting-for-the-user)). Defaults: `browser_click`, `browser_type`, `browser_press`, `browser_dialog`, `browser_do`, `browser_fill_login`, `vault_write`, `automation_create`, `github_write`. Both voice and background-agent calls enforce this list.

## Persistence and recovery

Threads, their events, runs, calendar events, and automations live in SQLite at `OSMO_DATABASE_FILE` (default `~/.config/osmo/osmo.db`). Runs execute in-process; if the server stops mid-run, the next startup marks them **Interrupted when Osmo restarted**, closes what they were waiting for, and drops notes they had not read.

A conversation is its saved events ([event-stream.md](event-stream.md)); conversations from before the event log are copied into it on first start. The old `messages` table is left in place.

Thread API: `GET/POST /api/threads`, `GET/PATCH/DELETE /api/threads/{id}`, `POST /api/threads/{id}/fork`.

## Notes and vaults

`OSMO_VAULTS` is a comma-separated `name=path` list of Markdown folders (default `notes=~/Osmo/Notes`; empty disables). The SQLite FTS5 index lives at `OSMO_VAULT_INDEX_FILE` (default `~/.config/osmo/vault-index.db`), refreshes by mtime on startup, and tracks external edits via `watchfiles`.

Paths must be vault-relative Markdown files (no `..`, hidden folders, escaping symlinks, or multi-hard-link files; opened component-by-component with `O_NOFOLLOW`). API: `GET /api/vault/notes`, `GET /api/vault/search`, `GET/PUT /api/vault/note`. While `vault_write` requires approval, `PUT /api/vault/note` is restricted to the desktop app's per-launch token so the agent cannot bypass approval.

## Calendar and automations

Events store an IANA time zone and optional RRULE (expanded in wall-clock time across DST). `OSMO_TIMEZONE` sets the tool time zone (default: system). Import/export: `POST /api/calendar/import`, `GET /api/calendar/export.ics`.

Automations trigger on schedule or event start/end offset to start a background run, send a notification, or append to a note. Overdue jobs (>10 min) are skipped; **Pause all** creates no backlog. Task links: `GET /api/automations/tasks`. Voice tools: `calendar_events`, `calendar_add_event`, `automation_create`.

## Music

`OSMO_MUSIC_DIRS` sets local audio folders (default `~/Music`; tags/covers via `mutagen`, Range-request serving confined to those folders). Voice tools: `music_play`, `music_control`, `music_status`. Local playback ducks to 25% over 150 ms during speech and restores over 400 ms.

Spotify control uses server-side **Spotify Connect** against your existing Spotify client (no Widevine/CDM or Web Playback SDK in the renderer; see [docs/architecture.md#spotify-integration](architecture.md#spotify-integration)). Requires Spotify Premium and your own developer app:

1. Create an app at developer.spotify.com with redirect `http://127.0.0.1:<port>/api/music/spotify/callback`.
2. Connect via **Connect Spotify** in the sidebar, or set `OSMO_SPOTIFY_CLIENT_ID` (takes precedence and locks the UI value).
3. PKCE needs no client secret; tokens stay encrypted on the server. Changing the Client ID clears the previous sign-in.
