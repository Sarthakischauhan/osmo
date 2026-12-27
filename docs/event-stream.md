# The event stream

Everything that happens in Osmo is an event on one stream. The chat, the orb and Tasks are views of it, and so is the voice model's idea of what its background tasks are doing. The transcript you scroll back through is the same events read again from the log.

```mermaid
flowchart LR
  Voice[Voice session] --> Stream
  Runs[Background runs] --> Stream
  Waits[Waits and answers] --> Stream
  Notes[Notes to a run] --> Stream
  Stream[EventStream] --> Log[(events in SQLite)]
  Stream -->|GET /api/events| Screens[Chat, orb, Tasks]
  Stream --> Narrator[What the voice model is told]
  Log -->|GET /api/threads/id, GET /api/runs| Screens
```

| Part | File |
| --- | --- |
| Publish, number, save, hand out | `server/src/osmo_server/stream/hub.py` |
| `GET /api/events` | `server/src/osmo_server/stream/router.py` |
| Events to chat history, and to what the voice model hears | `server/src/osmo_server/stream/transcript.py` |
| Open waits, plans and notes per run | `server/src/osmo_server/agent/board.py` |
| Waits | `server/src/osmo_server/agent/inputs.py` |
| Secrets | `server/src/osmo_server/agent/secrets.py` |
| The browser's one connection | `clients/web/src/stream/source.ts` |
| Snapshot plus events | `clients/web/src/stream/follow.ts`, `useFollow.ts` |
| Event shapes | `packages/composer/src/protocol.ts`, `server/src/osmo_server/protocol.py` |

## Reading it

`GET /api/events` is a server-sent event stream of every conversation. `?thread=` narrows it to one.

- **Saved events** carry a `seq`, which is also the SSE `id`. They are in the log for as long as the conversation is.
- **Live events** have no `seq`: partial words, reasoning, state, thread titles, cost, browser frames. They are only worth something while they happen; what they add up to is saved as one finished event.
- **Reconnecting:** the browser sends `Last-Event-ID` and gets everything saved since, then what is new. A screen also reads its snapshot again, so live events missed in between leave nothing stale.
- **Snapshots:** `GET /api/threads/{id}` and `GET /api/runs` return a `cursor`. Apply events with a higher `seq` on top.
- **A slow reader is never waited for.** Past 1,000 queued events its queue is dropped and it catches up from the log.

## Steering a run

`POST /api/runs/{id}/message` with `{"text": "...", "delivery": "steer" | "queue"}`. A spoken note goes the same way, through the voice model's `message_agent`.

The note is on the stream as `agent.steer` from the moment it is given. Symphony's session inbox (`harness.send`) takes it to the run, which reads it between two steps, also when it was just about to finish. Every note ends in one of three ways:

| State | Meaning |
| --- | --- |
| `queued` | Given, not read yet |
| `delivered` | The run has it (`steer`) |
| `carried` | The run ended first, or the note was meant for after it (`queue`). A new run starts with it, named in `nextRunId`. Notes behind it wait for that run: they stay `queued`, with its `runId` |
| `dropped` | The run was cancelled, failed, or Osmo restarted |

Two things differ from Symphony's own queue, on purpose:

- **A note for afterwards starts a fresh run.** Symphony would continue the same session. In Osmo each task has its own card, and gets earlier results as background only, so that an old ask is not taken for a new one.
- **Inboxes are in memory only** (`RunInboxes` in `server/src/osmo_server/agent/collab.py`), one per run, from before it starts until it ends. The event log is the only record on disk, so nothing in an inbox can come back after a restart.

A secret the user was asked for is blanked in a note before the note is saved or sent.

## Barge-in

Talking over Osmo, or tapping the orb, publishes two events in order: the part of the answer that had been said, saved as final, then `barge_in` with who did it (`voice` or `tap`). The chat shows "You cut in here", now and when it is read back. Osmo's memory of the conversation holds what was heard, not what was going to be said.

## Waiting for the user

Anything that pauses until the user answers is `input.requested`, and ends with `input.resolved`. There is one route: `POST /api/inputs/{id}`.

| Kind | Asks for | Body | Ends as |
| --- | --- | --- | --- |
| `approval` | A yes to one step | `{"approved": true}` | `approved`, `denied` |
| `question` | An answer only the user has | `{"answer": "..."}` | `answered` |
| `handoff` | A step in the browser that is theirs | `{"answer": "..."}` | `answered` |
| `secret` | A token, a code or a password | `{"secret": "...", "remember": false}` or `{"declined": true}` | `provided`, `declined` |

Any wait can also end as `expired` (no answer in time) or `cancelled` (its run stopped, or Osmo restarted). A run is `waiting` while one is open.

## Secrets

The stream records that a secret was asked for, and whether it was given. The value goes from the box on screen to `SecretDesk` in the server's memory and is in no event, transcript, prompt or log.

- A secret is tied to what it was asked for. A `github` token reaches `gh` only through its environment (`GH_TOKEN`), for that conversation. A `website` secret is typed once into a field on that site over HTTPS, then forgotten.
- **Remember** (GitHub only) keeps the token in the OS keychain.
- If a page or a command echoes the value back, it is replaced with `[secret]` before the event is published and before the model reads it.
- What the user *says out loud* is speech and lands in the transcript like any other sentence. The voice model is told to use the box instead.

## What is not on the stream

| Left out | Why |
| --- | --- |
| Microphone and speaker audio | Continuous sound, not events. It stays on the voice WebSocket (`/ws`) with session state |
| The user's own clicks and keys in the shared browser | They can hold passwords. What the page then shows is on the stream, live only |
| Desktop frames, requests and results | Calls to the user's own computer, with screenshots that are never saved. Each step still shows as a tool step |
| Voice previews, the model list, music commands | They concern one window, not the conversation |
| Provider and model settings | Not part of a conversation |
| `core_server`'s own `/api/runs` routes | Symphony's library API, mounted as is. Osmo's screens don't use it |

## Taken from Symphony

- One numbered session stream, split into what is journalled and what only happens live.
- A snapshot with a cursor, then events after it; `Last-Event-ID` to resume.
- Approvals and questions as one kind of wait.
- Steering: its session inbox delivers notes (harness 0.0.19). Queueing for after follows its rules, a steering note first.
- Streams closed first when the server stops, so a screen never holds up a shutdown.

Runs live in the server's process, so they do not survive a restart. What was open then is closed on the next start: runs become `failed` with "Interrupted when Osmo restarted", waits `cancelled`, notes `dropped`.
