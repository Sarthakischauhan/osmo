"""Seed a sample Osmo workspace (threads, notes, calendar) for landing-page captures.
Run with the server's venv: OSMO_DATABASE_FILE=... .venv/bin/python seed.py"""
import json, os, time, urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from symphony_server.storage import SQLiteStorage, AgentRunRecord

db = SQLiteStorage(Path(os.environ["OSMO_DATABASE_FILE"]))

threads = [
    ("Latency budget for the voice loop", [
        ("user", "What's eating the most time between me finishing a sentence and hearing you?"),
        ("assistant", "Mostly end-of-turn detection. Server VAD waits about 500 ms of silence before it commits the turn; first audio from the model lands roughly 300 ms after that. Dropping the silence window to 350 ms saves the most, at the cost of cutting you off mid-pause more often."),
        ("user", "Try 400 and keep a note of what changed."),
        ("assistant", "Done. I set the silence window to 400 ms and added the change to Voice tuning.md so we can compare tomorrow."),
    ]),
    ("Research: WebRTC vs WebSocket for realtime audio", [
        ("user", "Look into whether we should move the audio transport to WebRTC. I'll keep going on the composer."),
        ("assistant", "Started a background task for that. I'll put the comparison on the canvas when it's ready."),
        ("agent", "Compared jitter handling, NAT traversal and server cost. WebRTC wins on packet loss; WebSocket is simpler to run behind the existing proxy. Recommendation: stay on WebSocket for desktop, revisit for mobile."),
    ]),
    ("Plan the Osmo launch post", [
        ("user", "Find my launch notes and draft the next steps."),
        ("assistant", "Found Launch.md. Three things are open: record the demo, write the README tour, and get two people to try the desktop orb. I added them as a checklist at the bottom of the note."),
    ]),
    ("Morning: what's on today", [
        ("user", "What do I have today?"),
        ("assistant", "Two things: design review at 11 and a focus block from 2 to 5 for the composer. Your 9:30 automation already appended yesterday's summary to Daily.md."),
    ]),
]
now = time.time()
for i, (title, msgs) in enumerate(threads):
    t = db.create_thread(title)
    for role, text in msgs:
        db.add_message(t.id, role, text)
    if i == 1:
        db.save_run(AgentRunRecord(runId=f"run-{t.id[:8]}", threadId=t.id,
            task="Compare WebRTC and WebSocket for realtime voice audio", status="completed",
            result=msgs[-1][1], createdAt=now - 900, updatedAt=now - 600))

vault = Path(os.path.expanduser("~/Osmo/Notes"))
vault.mkdir(parents=True, exist_ok=True)
notes = {
    "Launch.md": "# Osmo launch\n\nShip the landing page with the real app in the hero.\n\n## Open\n- [ ] Record a 20s demo of the orb\n- [ ] README tour pass\n- [ ] Two people try the desktop orb\n\n## Done\n- [x] Split tools between voice proxy and background agent\n",
    "Voice tuning.md": "# Voice tuning\n\n| Setting | Before | Now |\n|---|---|---|\n| Silence window | 500 ms | 400 ms |\n| Interrupt threshold | 0.6 | 0.6 |\n\nNotes: fewer false cut-offs after lowering input gain.\n",
    "Daily.md": "# Daily\n\n## Yesterday\n- Theme sync across the orb window and workspace\n- Fixed approval prompt focus\n",
    "Ideas/Orb composer.md": "# Orb composer\n\nThe orb is the only input. Widgets appear on the canvas when there's something to look at.\n",
}
for name, body in notes.items():
    p = vault / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(body)

tz = ZoneInfo("America/Los_Angeles")
today = datetime.now(tz).replace(minute=0, second=0, microsecond=0)
def ev(title, h, dur, day=0, **kw):
    s = today.replace(hour=h) + timedelta(days=day)
    body = {"title": title, "start": s.isoformat(), "end": (s + timedelta(minutes=dur)).isoformat(),
            "timezone": "America/Los_Angeles", **kw}
    req = urllib.request.Request("http://127.0.0.1:8787/api/calendar/events", data=json.dumps(body).encode(),
                                 headers={"content-type": "application/json"}, method="POST")
    print(urllib.request.urlopen(req).status, title)
ev("Design review", 11, 45, location="Zoom")
ev("Focus: composer", 14, 180)
ev("Gym", 18, 60, rrule="FREQ=WEEKLY;BYDAY=MO,WE,FR")
ev("1:1 with Maya", 10, 30, day=1)
ev("Demo recording", 15, 60, day=2)
print("seeded")
