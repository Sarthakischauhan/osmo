# Configuration

Osmo's Python server owns provider credentials, tools, background runs, and persistence.
For local setup, start with [getting started](getting-started.md). See [architecture](architecture.md) for implementation boundaries.

## Provider keys: file or Infisical

Provider keys entered in **Connect provider** live only on the server, behind a `SecretStore`
(`apps/server/src/osmo_server/credentials/store.py`). `OSMO_SECRET_STORE` picks one:

- `file` (default, for local use): one Fernet-encrypted file, `OSMO_CREDENTIALS_FILE`
  (default `~/.config/osmo/credentials.enc`), with the key from `OSMO_CREDENTIALS_KEY` or, when that is
  unset, the OS keychain (see "Secrets and saved logins" below). An older `<OSMO_CREDENTIALS_FILE>.key` file is moved
  into the keychain and removed on the first start; on a machine with no keychain the key stays in that file (mode 0600).
- `infisical`: an [Infisical](https://infisical.com) project, through the official Python SDK
  (`infisicalsdk`) with machine-identity universal auth.

The API never returns a key: `GET /providers` reports only whether each provider is connected, and
no key is ever logged. The `XAI_API_KEY` environment variable is not read; connect xAI in the app.

### Infisical setup

1. Create a project in Infisical (Secrets Management) and note its project ID (Project Settings) and
   the environment slug to use, for example `prod`.
2. Create a machine identity: Organization > Access Control > Machine Identities > Create. Universal
   Auth is configured by default; under it, select Add Client Secret and copy the Client ID and Client Secret.
3. Add the identity to the project (Project > Access Control > Machine Identities > Add Machine
   Identity to Project) with a role that can read, create, edit and delete secrets and folders under `/osmo`.
4. Run the server with:

   | Variable | Value |
   | --- | --- |
   | `OSMO_SECRET_STORE` | `infisical` |
   | `INFISICAL_CLIENT_ID` | the identity's Client ID |
   | `INFISICAL_CLIENT_SECRET` | its Client Secret |
   | `INFISICAL_PROJECT_ID` | the project ID |
   | `INFISICAL_ENV` | the environment slug, e.g. `prod` |
   | `INFISICAL_CACHE_TTL_S` | optional; seconds to cache reads, default `60` |
   | `INFISICAL_SITE_URL` | optional; default `https://app.infisical.com` (EU cloud: `https://eu.infisical.com`, or your self-hosted URL) |

The server logs in on first use and tracks the token's lifetime (`expiresIn`): it logs in again
60 seconds (or 10% of the lifetime, if shorter) before the token expires. If Infisical still
answers 401, it logs in again and retries the call once; a second failure returns 502. No restart is
needed when tokens expire, but the Client Secret itself must stay valid (TTL 0 means it never expires).

Each owner's credentials are cached in memory for `INFISICAL_CACHE_TTL_S` seconds (default 60),
and the cache is dropped on every connect or disconnect. A key changed directly in Infisical shows
up within that window.

### Folder layout

Each credential is a folder `/osmo/<owner>/<provider>` holding one secret, `KEY`, whose comment is the
auth kind (`api_key` or `oauth`); for example `/osmo/default/openrouter/KEY`. The owner is always
`default` today; it is a parameter of the store so per-user keys can come later. The folders are
created on first use, and disconnecting a provider deletes its folder.

### Provider sign-in

Grok, ChatGPT, and Claude offer core_ai subscription sign-in for background-agent text runs. Voice still requires an API key. Subscription model availability depends on the provider and account.

When `OSMO_AGENT_MODEL` is unset, Osmo selects a connected subscription (Grok, then ChatGPT, then Claude), falling back to a connected text-provider API key and core_ai's default model for that provider. An API key its provider refused for billing (out of credits, spending limit) is skipped until it changes. A subscription whose sign-in expired is never replaced by that provider's API key: Osmo asks you to sign in again. Subscription sign-ins live in core_ai's token files, `~/.symphony/oauth/<provider>.json` (or under `$SYMPHONY_HOME`), shared with Symphony: signing in or out in either app does it in both. Set `OSMO_AGENT_MODEL` to choose explicitly. Connecting a provider unlocks only its supported capabilities: xAI is the default voice and agent path; other providers may support text, voice, or vision only. Providers go by core_ai's ids (`grok`, `openai`, `anthropic`, `gemini`, `vercel`, `openrouter`, plus `sarvam` for voice), and their endpoints are core_ai's; a key saved under Osmo's old `xai` id moves to `grok` on start.

OpenRouter uses its documented PKCE key exchange. Vercel uses Sign in with Vercel (OAuth authorization code + PKCE) once an app is registered: set `OSMO_VERCEL_OAUTH_CLIENT_ID` and `OSMO_VERCEL_OAUTH_CLIENT_SECRET`, with callback `{origin}/providers/vercel/oauth/callback` and scopes `openid offline_access`.

## Tools and models

| Variable | Purpose |
| --- | --- |
| `OSMO_TOOLS` | Comma-separated categories: `search`, `osmo`, `vault`, `calendar`, `music`, `github`, `browser`, `desktop`. All except `browser` and `desktop` are enabled by default (the desktop app adds both when it starts its own server). |
| `OSMO_GH_PATH` | The GitHub CLI the agent's `github_read` and `github_write` run (default: `gh` on `PATH`, else Homebrew's). They use its own sign-in (`gh auth login`); `github_write` waits for approval. |
| `EXA_API_KEY` | Lifts Exa's shared rate limit for web search. |
| `OSMO_AGENT_MODEL` | Explicit background-agent model; when unset, uses the connected-provider selection above. |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | Optional tracing of each spoken turn to Langfuse. |
| `LANGFUSE_BASE_URL` | Langfuse URL for a non-EU host. |

See [desktop setup](../apps/desktop/README.md) for desktop tools and vision-model configuration.

## Background agents and browser use

The voice model handles quick answers, notes, the calendar, music and voice changes. It delegates work with `run_agent`, which returns a run ID immediately; `agent_status` and `cancel_agent` follow or cancel it. Talking over Osmo stops its speech, not the background run. See [architecture](architecture.md) for audio interruption handling.

The voice model answers quick questions with `web_search`, reads and writes notes and the calendar, plays music and changes its voice; it hands longer work, anything to show on screen and anything on the computer to the background agent with `run_agent` and keeps talking while the agent works. The agent shares `web_search`, the notes and the calendar tools, and adds the widget tools (`render_widget`, `update_widget`), `computer` and `screen_draw` (with `desktop` in `OSMO_TOOLS` and computer support on in the desktop app; `screen_draw` points at and explains things on the screen with the action overlay, without touching it, whenever a picture helps more than words and not only when asked; the menu's overlay switch or `OSMO_ACTION_OVERLAY=0` turns drawings off) and, with `browser` in `OSMO_TOOLS`, the browser tools, and with `github`, `github_read` and `github_write`. The voice model also has `open_on_screen`, which opens a web page or an app on the user's screen with one desktop request, and a `run_agent` in `computer` mode starts on the computer-use pilot (with no run model call before or after) when Jev is set up or the task names a page, handing over to a full computer run only when the pilot stops short. Every model call's tokens and price, and each task's total, are logged on `symphony.usage`; the agent settings show list prices and the last 30 days' cost. `computer` reads screenshots with `OSMO_DESKTOP_VISION_MODEL` when it is set and otherwise with the run's own model, so an image-capable agent model (Grok, GPT, Claude) needs no extra setting.

Computer use is layered: voice takes the request, the background agent plans it, and the agent hands the on-screen part to `computer` `do`, one goal or a whole plan of goals (`steps`) that run back to back and stop at the first that is not done. The `computer_use` package in the server drives it to the end. Each step it reads the front app's controls through macOS Accessibility (about 0.1 s, no screenshot), asks its drivers for the next step in order, acts only on the app that was in front (the desktop app refuses input once another app is in front, so a window switch never gets an old click), and waits for the screen to settle before it looks again. A step that would send, post, buy or delete stops the run and comes back as `needs_confirmation`; once the user has confirmed it, it still waits a short review window with a countdown on the screen. A run that finds another run on the screen waits its turn (up to 30 s) before it is told the screen is busy.

**The screen stream.** As in OpenAI's Skydive, the pilot watches the screen continuously instead of polling it: while computer support is on, the desktop app streams the primary display and sends a frame whenever it changes (and a keyframe of a still screen every 2 s), and the server keeps the last few seconds in memory only. The pilot waits for the pixels to go still after each step (so it also sees pages, canvases and spinners that change without changing their controls), tells Jev and the `model` driver whether the screen is still moving and whether the last step changed anything, and gives the `model` driver a short clip of the last step (before, during, now) in place of a screenshot. `observe` reads the newest frame instead of taking a screenshot. When the user moves the mouse, the pilot stops at once (`paused_by_user`) and the screen is theirs. Without the stream (`OSMO_SCREEN_STREAM=0`, or before the first frame) everything works as before, with polling and screenshots. Drivers are pluggable (`computer_use.drivers.register`):

**Acting through Accessibility.** A step on a control is done on the control itself when the app allows it, the way screen readers and accessibility-driven agents (Vimac, Vercel's agent-desktop) work: each look names its controls (`look`), and a click or typing names the one it is for, so the desktop app presses a button (`AXPress`, `AXShowMenu` for a right click), focuses a field and inserts the text at the caret (`AXSelectedText`), with no pointer travel and no keystrokes. That works on a control that another window partly covers and never moves the user's pointer. A cell, a row or a piece of text, a field that ignores the insert, a ref from an older look, or another app in front falls back to the pointer at the control's centre and to keystrokes, as before; the pilot's report says which steps went through Accessibility (`via`). Jev can type into the field it names in one step (no click first), and is offered only the operations the goal allows (no typing without text, no app or page that was not named). Looks are faster too: every attribute a control needs comes in one Accessibility call instead of one call each, and the part of a window that is off the screen is not walked. Chromium browsers and Electron apps (Chrome, Arc, Slack, VS Code) build their web content's tree only once something asks: the first look at one sets `AXManualAccessibility`, so their pages' links, buttons and fields are read like any other app's.

**Web pages in Osmo's browser (`browser_do`).** The agent can hand a whole goal on a page ("search the site for X", "fill the contact form with this text") to the same pilot, on Osmo's own browser instead of the user's screen: nothing moves the user's mouse, and they watch it in the browser widget. Each look is the page's accessibility tree joined to one DOM snapshot (two CDP calls side by side, whatever the page's size): every control with its ref, role, name, states (checked, expanded, has text; never the text in a field) and place in the viewport, and the start of the page's text. Each step acts on a control by its ref (scrolled into view, refused when covered or disabled), so a control below the fold needs no scrolling first. The browser tools' rules hold for every step: site rules (a denied site is left at once), the network guard, no typing into password, code or card fields, no clicking through a bot check, a dialog stops the run for `browser_dialog`, and the run acts only on the site it was approved on and the page its goal names (a site your rules allow aside). `browser_do` waits for approval once per goal, like a click. `browser_read`, `browser_find` and `browser_screenshot` read pages through the same snapshot, so a long form no longer costs one DevTools call per field.

| Variable | Purpose |
| --- | --- |
| `OSMO_COMPUTER_DRIVERS` | Drivers tried in order for each step; default `jev,model`. A driver that is unsure hands the step to the next. |
| `TYPESAFE_API_KEY` | Turns on the `jev` driver: TypeSafe's Jev decision model picks each step from the controls on screen in about 0.25 s, and only types the text the agent handed over. Without a key `jev` is off. |
| `OSMO_JEV_MODEL` | The Jev model; default `jev-1.16.0`. |
| `OSMO_COMPUTER_MODEL` | The model the `model` driver asks (`provider:model`, for example `gemini:gemini-3.8-flash`); else `OSMO_DESKTOP_VISION_MODEL`, else the run's model. It also gets a screenshot (or, with the stream, a clip) when an app shows fewer than 8 readable controls, or when the last step changed pixels but no control. |
| `OSMO_COMPUTER_REVIEW_S` | Seconds a confirmed send, buy, post or delete waits, with a countdown on the screen, before it runs; moving the mouse cancels it. Default `3`, `0` turns it off, at most `30`. |
| `OSMO_SCREEN_STREAM` | Desktop app: `0` turns the screen stream off. |
| `OSMO_SCREEN_STREAM_FPS` | Desktop app: how often the screen is sampled for changes; default `8` (1 to 30). Only changed samples are sent. |
| `OSMO_SCREEN_STREAM_KEYFRAME_MS` | Desktop app: how often a still screen is sent anyway; default `2000`. |
| `OSMO_SCREEN_STREAM_MAX_WIDTH` | Desktop app: the widest frame sent, in pixels; default `1280`. |
| `OSMO_SCREEN_STREAM_QUALITY` | Desktop app: JPEG quality of the frames, `0.3` to `0.95`; default `0.6`. |

Osmo detects Google Chrome, Chromium, Edge, or Brave (macOS app bundles, then PATH); `OSMO_BROWSER_PATH` overrides detection.

| Setting | Behavior |
| --- | --- |
| `OSMO_BROWSER_VISIBLE=1` | Opens a real browser window as well as streaming it; otherwise headless. |
| `OSMO_BROWSER_PROFILE=1` | Uses Osmo's persistent profile at `~/.config/osmo/browser-profile`. A folder path selects a different location. |
| `OSMO_BROWSER_RULES` | Per-site rules, for example `github.com=allow,news.example=ask,bank.example=deny`. |
| `OSMO_BROWSER_CONNECT=chrome` | Drives your own running Chrome instead of launching one: the agent works in a window of its own there, with your sign-ins, and closing it closes only that window. Turn on remote debugging once at `chrome://inspect/#remote-debugging` (Chrome 144+) and allow Osmo when Chrome asks. A `ws://`/`wss://` DevTools address or an `http://host:port` DevTools server (another running browser, a cloud browser) works too. |
| `OSMO_WEB_BOT_AUTH_KEY`, `OSMO_WEB_BOT_AUTH_AGENT` | Signs the agent browser's requests with [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/) (both or neither): an Ed25519 key file and the `https://` origin that serves its key directory. See below. |

Each session (thread) gets one browser, driven over CDP in its own process group and shown in a live widget. Later runs reuse the page; streaming continues between runs and the widget returns on reconnect. Tools include `browser_open`, `browser_read`, `browser_click`, `browser_type`, `browser_scroll`, `browser_back`, `browser_forward`, `browser_press` (one named key), `browser_select` (a dropdown option), and `browser_wait` (up to 10 seconds for text).

The browser closes on the widget's **Close** button, server shutdown, or after 30 minutes without use unless a run is active. Tool calls, fullscreen input, opening the thread, and a run ending count as use. Ending a session closes the browser after any active run finishes and stores its result; reconnecting on that thread before then keeps it open. Startup reaps browser processes left by a killed server.

### When a site blocks the agent browser

Sites behind Cloudflare, Akamai, DataDome, HUMAN (PerimeterX), Imperva or AWS WAF challenge browsers that look automated, and a headless Chrome on a fresh profile is the easiest to spot. Osmo does not try to hide that it is automated: no stealth patches, faked fingerprints or user agents, and no CAPTCHA-solving services. It does what Operator and Claude in Chrome do instead:

- **It notices.** After each browser step Osmo checks the page for a bot check ("Just a moment...", "Press & Hold", a CAPTCHA frame) or a block page (403, 429, "Access denied"). The tool result says `blocked`, with who put it up and why, and the widget shows it. Clicking or typing into a check is refused.
- **It hands the step to you.** `browser_handoff` asks you, out loud and on screen ("Needs you in the browser", with Done and Skip it), to get past the check or to sign in, and waits up to 10 minutes. It carries on by itself once the check is gone, you hand the browser back after Take over, or you tap Done. The agent's result says plainly when a site refused it.
- **It can use a browser sites already know.** The fewest checks come with `OSMO_BROWSER_CONNECT=chrome` (your own Chrome and sign-ins), then `OSMO_BROWSER_VISIBLE=1` with `OSMO_BROWSER_PROFILE=1` (a real window that keeps its sign-ins), then the headless default.
- **It can say who it is.** With Web Bot Auth set up, every request carries `Signature-Agent`, `Signature-Input` and `Signature` headers that Cloudflare, Akamai, HUMAN and Vercel can check, as ChatGPT agent and Browserbase sign theirs. Make a key with `uv run python -m osmo_server.browser.botauth keygen ~/.config/osmo/web-bot-auth.pem`, serve its key directory at `<origin>/.well-known/http-message-signatures-directory` (`BotAuth.directory_response` builds the body and its signed headers), and register the origin with Cloudflare's bot submission form. A signature only identifies the agent; a site still decides whether to let it in.

### Secrets and saved logins

Osmo keeps its secrets in the operating system's own store, through [keyring](https://pypi.org/project/keyring/): the macOS Keychain, Windows Credential Manager, or the Secret Service (GNOME Keyring, KWallet) on Linux. Every item is under the service name `Osmo`. That covers the key of the credentials file, the passwords of logins you save, and the Web Bot Auth key (`OSMO_WEB_BOT_AUTH_KEY=keychain`, made with `python -m osmo_server.browser.botauth keygen keychain`). With no OS keychain (a server, a container) they go to a Fernet-encrypted `secrets.enc` beside the credentials file instead; `OSMO_KEYCHAIN=0` forces that.

Saved logins work like a password manager's agent autofill (1Password's for Browserbase and Claude): the model never sees a password.

- **Filling:** at a sign-in page the agent calls `browser_fill_login` with the page's host. You approve every fill, whatever the site rules. Osmo checks that the page is that login's own site (same scheme, host and port, `www.` aside; never a parent or sibling domain, never plain http) and puts the user name and password into the page's fields from a separate script world. The tool result names the account and the fields filled, nothing more; `browser_read` never shows field values, and a password field shows dots in the stream.
- **Saving:** only from your own sign-in. While you have the browser (Take over, or a `browser_handoff`), a watcher in Osmo's own script world notices a sign-in form being sent and the widget offers **Save** (or **Update**) and **Not now**. The offer shows the site and user name, holds the password in memory only, and lapses after 5 minutes. The agent's own fills are never offered.
- **Importing from Chrome:** export your passwords from Chrome yourself (Settings, Passwords, Export), then run `python -m osmo_server.logins import-chrome "Chrome Passwords.csv"` and delete the CSV. Osmo never reads Chrome's password database or cookies: they are locked to Chrome (on macOS by Chrome's own Keychain item), and reading them would be reaching around Chrome's own protection.
- **Managing:** `python -m osmo_server.logins list` and `delete ID`, or `GET /api/logins` and `DELETE /api/logins/{id}`. No route or tool returns a password. The list of logins (sites and user names) is `OSMO_LOGINS_FILE`, default `~/.config/osmo/logins.json`.

Subscription sign-in tokens stay in core_ai's token files (`~/.symphony/oauth/`), which the Symphony app reads too; moving them into the keychain needs a change in core_ai.

### Takeover, profiles, and site rules

In fullscreen you can click, scroll, and type yourself. **Take over** stops every agent browser tool until **Hand back**. `browser_read` lists controls without their values and marks password, one-time-code, and card fields sensitive; `browser_type` refuses those fields so you handle logins and payments.

The persistent profile is Osmo's, never your everyday Chrome profile. While one thread holds it, others get throwaway profiles. Logins you make persist for the agent too, including future runs. On a site you took over on, an `allow` rule no longer skips approval.

Rules cover subdomains; `*.site` covers only subdomains, and the longest matching pattern wins:

- `allow`: clicks, typing, and key presses can proceed without asking, subject to the takeover exception above.
- `ask`: always asks for those actions.
- `deny`: prevents opening the site, leaves redirects there immediately, and refuses browser tools on the page.

The widget shows Trusted or Blocked status.

### Approvals and status

Tools named in `OSMO_APPROVAL_TOOLS` wait for **Approve / Deny** in the app (`POST /api/approvals/{id}`). Defaults are `browser_click`, `browser_type`, `browser_press`, `browser_dialog`, `browser_do`, `browser_fill_login`, `vault_write`, `automation_create` and `github_write`. Voice tool calls use the same approval list. Your own fullscreen input needs no approval; agent browser actions also follow site rules.

The voice model is notified and interrupted when the agent needs approval, finishes, or fails. The current step appears in the widget and `agent_status`'s `phase`.

## Persistence and recovery

Threads, messages, agent runs, and provider connections are kept in SQLite at `OSMO_DATABASE_FILE`, default `~/.config/osmo/osmo.db`. Records survive restart. Provider keys live separately in the secret store.

Agent runs execute inside the server process. If the server stops mid-run (a crash, kill, or upgrade), that run is lost: the next start marks it **Interrupted when Osmo restarted**, and you can start it again.

Thread API: `GET/POST /api/threads`, `GET/PATCH/DELETE /api/threads/{id}`, and `POST /api/threads/{id}/fork`.

## Notes and vaults

`OSMO_VAULTS` is a comma-separated list of `name=path` Markdown folders. By default, Osmo creates `notes` at `~/Osmo/Notes`; an empty value disables notes. The SQLite FTS5 index lives at `OSMO_VAULT_INDEX_FILE` (default `~/.config/osmo/vault-index.db`), refreshes by mtime on startup, and stays current through a file watcher, including edits from other editors.

The voice model gets `vault_search`, `vault_read`, and `vault_write` in the `vault` category; the background agent does not. Writes require approval by default. Paths must be relative to the vault: absolute paths, `..`, hidden folders, non-Markdown files, and escaping symlinks are refused. Reads and writes open each path component from the vault root with `O_NOFOLLOW` and reject notes with multiple hard links, protecting against symlink swaps after validation.

The Notes screen lists, searches, and edits files with CodeMirror. APIs are `GET /api/vault/notes`, `GET /api/vault/search`, and `GET/PUT /api/vault/note`. Your own saves need no approval. While `vault_write` requires approval, only the desktop app holding the per-launch token can save through the API; the agent cannot bypass its tool approval via the route.

## Calendar and automations

Events and automations share the thread database. Events carry an IANA time zone and optional RRULE; recurrence expands in wall-clock time so weekly times stay consistent across DST. `OSMO_TIMEZONE` sets the tools' time zone (default: the machine's). Import and export `.ics` at `POST /api/calendar/import` and `GET /api/calendar/export.ics`.

Automations fire at a time, optionally repeating, or at an event start/end plus an offset. They can start a background task, raise a notification, or append to a note. Agent tasks are background runs on threads named after the automation. Tasks links back to the automation and event in Calendar and supports stopping runs; the automation panel lists recent tasks. The automation run stays `started` until completion, then becomes `ok` or `error`. `GET /api/automations/tasks` lists task links.

The server scheduler skips jobs more than 10 minutes overdue instead of running them late. **Pause all** creates no backlog. The desktop tray shows current and upcoming work, notifies runs, and pauses/resumes automations. Closing the window leaves the app and automations running; Osmo does not add itself to login items.

The voice model gets `calendar_events` (`show` renders a Today agenda), `calendar_add_event`, and approval-gated `automation_create`.

## Music

`OSMO_MUSIC_DIRS` selects local audio folders (default `~/Music`). Mutagen reads tags and covers; file serving supports Range requests and cannot leave those folders. `music_play` searches local files and Spotify and sends a queue to the app; `music_control` pauses, resumes, skips, or changes volume; `music_status` reports playback.

Playback happens in the client, with a sidebar mini player and shared state. During speech, volume ducks to one quarter over 150 ms and returns over 400 ms.

Spotify requires Premium and your own Spotify developer app:

1. Create an app at developer.spotify.com and register `http://127.0.0.1:<port>/api/music/spotify/callback` as a redirect.
2. In the desktop app, choose **Connect Spotify** in the sidebar, paste the app's Client ID and choose **Save & connect**. Or set `OSMO_SPOTIFY_CLIENT_ID`; it takes precedence and cannot be changed from the app.
3. PKCE needs no client secret; tokens remain in Osmo's database. Changing the Client ID forgets the previous sign-in.

Spotify requires Widevine and plays only in the desktop app, built on castLabs Electron for Content Security. Local files also play in a plain browser. See [music and Widevine](../apps/desktop/README.md#music-and-widevine).
