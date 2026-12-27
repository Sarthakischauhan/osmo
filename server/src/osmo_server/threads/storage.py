"""Osmo's durable state: threads, their event log, agent runs, model usage and app settings.

`events` is the append-only log behind the event stream (osmo_server/stream): one row per saved event, numbered by one
sequence across all threads. The transcript is read from it; `runs` is an index of the same history by run.
Databases from before the log kept a `messages` table: it is copied into the log once and then left alone.

Callers use the `Storage` protocol; `SQLiteStorage` is the one implementation today, so a
Postgres store can replace it without touching them. Provider secrets never come here: they
stay in the SecretStore.

One SQLite connection shared by the server's threads, and closing it while they may still be using it.

The vault index and the calendar each keep one connection that the event loop and worker threads (a vault sync, the
file watcher's reindex, an .ics import) share under a lock. Closing it is the risky part: closing a connection while
another thread is inside a statement on it crashes the process. So `close` signals background jobs to stop, waits
for them to return, and then closes the connection while holding the same lock every transaction holds. After that
`transaction` raises `DbClosed` instead of touching SQLite, and background writers end on it without writing.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict

AgentRunStatus = Literal["running", "waiting", "completed", "failed", "cancelled"]
LIVE_STATUSES: frozenset[AgentRunStatus] = frozenset({"running", "waiting"})
UsageSource = Literal["voice", "agent"]
DEFAULT_THREAD_TITLE = "New conversation"


class _Row(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ThreadRecord(_Row):
    id: str
    title: str
    createdAt: float
    updatedAt: float
    forkedFrom: str | None = None


class EventRecord(_Row):
    seq: int
    threadId: str
    type: str
    payload: dict[str, Any]
    createdAt: float


class AgentRunRecord(_Row):
    runId: str
    threadId: str
    task: str
    status: AgentRunStatus
    result: str | None = None
    createdAt: float
    updatedAt: float


class UsageRecord(_Row):

    threadId: str
    runId: str | None = None
    source: UsageSource
    model: str
    inputTokens: int
    cachedTokens: int | None = None
    outputTokens: int
    reasoningTokens: int = 0
    costUsd: float | None = None
    estimated: bool = False
    createdAt: float


class Storage(Protocol):

    def create_thread(self, title: str = DEFAULT_THREAD_TITLE) -> ThreadRecord: ...

    def get_thread(self, thread_id: str) -> ThreadRecord | None: ...

    def list_threads(self) -> list[ThreadRecord]: ...

    def rename_thread(self, thread_id: str, title: str) -> ThreadRecord | None: ...

    def fork_thread(self, thread_id: str, through: int | None = None) -> ThreadRecord | None: ...

    def delete_thread(self, thread_id: str) -> bool: ...

    def append_event(self, thread_id: str, event_type: str, payload: dict[str, Any], at: float) -> int | None: ...

    def events(self, *, after: int = 0, thread_id: str | None = None, limit: int | None = None) -> list[EventRecord]: ...

    def last_seq(self) -> int: ...

    def save_run(self, run: AgentRunRecord) -> None: ...

    def get_run(self, run_id: str) -> AgentRunRecord | None: ...

    def runs(self, thread_id: str) -> list[AgentRunRecord]: ...

    def add_usage(self, usage: UsageRecord) -> None: ...

    def usage_since(self, since: float, thread_id: str | None = None, limit: int = 5000) -> list[UsageRecord]: ...

    def unfinished_runs(self) -> list[AgentRunRecord]: ...

    def setting(self, key: str) -> str | None: ...

    def save_setting(self, key: str, value: str | None) -> None: ...


SCHEMA = """
CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    forked_from TEXT
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_thread ON events(thread_id, seq);
CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    task TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_thread ON runs(thread_id, created_at);
-- No foreign key to threads: spend stays counted after its thread is deleted.
CREATE TABLE IF NOT EXISTS usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    run_id TEXT,
    source TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    cached_tokens INTEGER,
    output_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER NOT NULL,
    cost_usd REAL,
    estimated INTEGER NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_by_time ON usage(created_at);
CREATE INDEX IF NOT EXISTS usage_by_thread ON usage(thread_id, created_at);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def thread_row(row: sqlite3.Row) -> ThreadRecord:
    return ThreadRecord(
        id=row["id"], title=row["title"], createdAt=row["created_at"], updatedAt=row["updated_at"], forkedFrom=row["forked_from"]
    )


def event_row(row: sqlite3.Row) -> EventRecord:
    return EventRecord(seq=row["seq"], threadId=row["thread_id"], type=row["type"], payload=json.loads(row["payload"]), createdAt=row["created_at"])


def run_row(row: sqlite3.Row) -> AgentRunRecord:
    return AgentRunRecord(
        runId=row["run_id"],
        threadId=row["thread_id"],
        task=row["task"],
        status=row["status"],
        result=row["result"],
        createdAt=row["created_at"],
        updatedAt=row["updated_at"],
    )


def usage_row(row: sqlite3.Row) -> UsageRecord:
    return UsageRecord(
        threadId=row["thread_id"],
        runId=row["run_id"],
        source=row["source"],
        model=row["model"],
        inputTokens=row["input_tokens"],
        cachedTokens=row["cached_tokens"],
        outputTokens=row["output_tokens"],
        reasoningTokens=row["reasoning_tokens"],
        costUsd=row["cost_usd"],
        estimated=bool(row["estimated"]),
        createdAt=row["created_at"],
    )


def events_from_before_the_log(db: sqlite3.Connection) -> None:
    tables = {row["name"] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "event_log_since" in {row["key"] for row in db.execute("SELECT key FROM settings")}:
        return
    rows: list[tuple[float, str, str, dict[str, Any]]] = []
    if "messages" in tables:
        for row in db.execute("SELECT * FROM messages WHERE role IN ('user', 'assistant') ORDER BY id"):
            said: dict[str, Any] = {"role": row["role"], "text": row["text"], "itemId": f"m{row['id']}", "final": True}
            if row["text"].startswith(TAPPED):
                said |= {"via": "tap", "display": row["text"].rsplit(" -> ", 1)[-1].removeprefix(TAPPED).strip()}
            rows.append((row["created_at"], row["thread_id"], "transcript.delta", said))
        db.execute("UPDATE runs SET status = 'waiting' WHERE status = 'waiting_approval'")
        for row in db.execute("SELECT * FROM runs ORDER BY created_at"):
            about = {"runId": row["run_id"], "task": row["task"]}
            rows.append((row["created_at"], row["thread_id"], "agent.update", about | {"status": "running"}))
            if row["status"] not in LIVE_STATUSES:
                rows.append((row["updated_at"], row["thread_id"], "agent.update", about | {"status": row["status"], "result": row["result"]}))
    rows.sort(key=lambda row: row[0])
    db.executemany(
        "INSERT INTO events (thread_id, type, payload, created_at) VALUES (?, ?, ?, ?)",
        [(thread_id, kind, json.dumps({"type": kind} | payload), at) for at, thread_id, kind, payload in rows],
    )
    db.execute("INSERT INTO settings (key, value) VALUES ('event_log_since', ?)", (str(time.time()),))


TAPPED = "[Tapped on screen]"
STOP_WAIT_S = 5.0


class DbClosed(Exception):
    pass


class SharedDb:

    def __init__(self, path: Path | None) -> None:
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(str(path) if path else ":memory:", check_same_thread=False)
        self.lock = threading.Lock()
        self.stopping = threading.Event()
        self.closed = False
        self.jobs = 0
        self.idle = threading.Condition()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self.lock:
            if self.closed:
                raise DbClosed("the database is closed")
            with self.connection:
                yield self.connection

    @contextmanager
    def job(self) -> Iterator[threading.Event]:
        with self.idle:
            self.jobs += 1
        try:
            yield self.stopping
        finally:
            with self.idle:
                self.jobs -= 1
                self.idle.notify_all()

    def close(self, wait_s: float = STOP_WAIT_S) -> bool:
        self.stopping.set()
        with self.idle:
            stopped = self.idle.wait_for(lambda: self.jobs == 0, timeout=wait_s)
        with self.lock:
            if not self.closed:
                self.closed = True
                self.connection.close()
        return stopped


class SQLiteStorage(SharedDb):

    def __init__(self, path: Path | None) -> None:
        super().__init__(path)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.executescript(SCHEMA)
        with self.transaction() as db:
            events_from_before_the_log(db)

    def create_thread(self, title: str = DEFAULT_THREAD_TITLE) -> ThreadRecord:
        with self.transaction() as db:
            return self._insert_thread(db, title, None)

    def _insert_thread(self, db: sqlite3.Connection, title: str, forked_from: str | None) -> ThreadRecord:
        now = time.time()
        thread = ThreadRecord(id=f"t-{uuid.uuid4().hex}", title=title, createdAt=now, updatedAt=now, forkedFrom=forked_from)
        db.execute(
            "INSERT INTO threads (id, title, created_at, updated_at, forked_from) VALUES (?, ?, ?, ?, ?)",
            (thread.id, thread.title, now, now, forked_from),
        )
        return thread

    def get_thread(self, thread_id: str) -> ThreadRecord | None:
        with self.transaction() as db:
            row = db.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
        return thread_row(row) if row is not None else None

    def list_threads(self) -> list[ThreadRecord]:
        with self.transaction() as db:
            rows = db.execute("SELECT * FROM threads ORDER BY updated_at DESC, id").fetchall()
        return [thread_row(row) for row in rows]

    def rename_thread(self, thread_id: str, title: str) -> ThreadRecord | None:
        with self.transaction() as db:
            db.execute("UPDATE threads SET title = ?, updated_at = ? WHERE id = ?", (title, time.time(), thread_id))
            row = db.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
        return thread_row(row) if row is not None else None

    def fork_thread(self, thread_id: str, through: int | None = None) -> ThreadRecord | None:
        with self.transaction() as db:
            source = db.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
            if source is None:
                return None
            fork = self._insert_thread(db, f"{source['title']} (fork)", thread_id)
            db.execute(
                "INSERT INTO events (thread_id, type, payload, created_at) SELECT ?, type, payload, created_at FROM events "
                "WHERE thread_id = ? AND (? IS NULL OR seq <= ?) AND (type IN ('transcript.delta', 'barge_in', 'widget.render', 'widget.update') "
                "OR (type = 'agent.update' AND json_extract(payload, '$.status') IN ('completed', 'failed', 'cancelled'))) ORDER BY seq",
                (fork.id, thread_id, through, through),
            )
        return fork

    def delete_thread(self, thread_id: str) -> bool:
        with self.transaction() as db:
            return db.execute("DELETE FROM threads WHERE id = ?", (thread_id,)).rowcount > 0


    def append_event(self, thread_id: str, event_type: str, payload: dict[str, Any], at: float) -> int | None:
        with self.transaction() as db:
            if db.execute("UPDATE threads SET updated_at = ? WHERE id = ?", (at, thread_id)).rowcount == 0:
                return None
            cursor = db.execute(
                "INSERT INTO events (thread_id, type, payload, created_at) VALUES (?, ?, ?, ?)",
                (thread_id, event_type, json.dumps(payload, ensure_ascii=False), at),
            )
        return cursor.lastrowid

    def events(self, *, after: int = 0, thread_id: str | None = None, limit: int | None = None) -> list[EventRecord]:
        with self.transaction() as db:
            rows = db.execute(
                "SELECT * FROM events WHERE seq > ? AND (? IS NULL OR thread_id = ?) ORDER BY seq LIMIT ?",
                (after, thread_id, thread_id, -1 if limit is None else limit),
            ).fetchall()
        return [event_row(row) for row in rows]

    def last_seq(self) -> int:
        with self.transaction() as db:
            row = db.execute("SELECT seq FROM sqlite_sequence WHERE name = 'events'").fetchone()
        return 0 if row is None else int(row["seq"])

    def save_run(self, run: AgentRunRecord) -> None:
        with self.transaction() as db:
            if db.execute("SELECT 1 FROM threads WHERE id = ?", (run.threadId,)).fetchone() is None:
                return
            db.execute(
                "INSERT INTO runs (run_id, thread_id, task, status, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(run_id) DO UPDATE SET status = excluded.status, result = excluded.result, updated_at = excluded.updated_at",
                (run.runId, run.threadId, run.task, run.status, run.result, run.createdAt, run.updatedAt),
            )

    def get_run(self, run_id: str) -> AgentRunRecord | None:
        with self.transaction() as db:
            row = db.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
        return run_row(row) if row is not None else None

    def runs(self, thread_id: str) -> list[AgentRunRecord]:
        with self.transaction() as db:
            rows = db.execute("SELECT * FROM runs WHERE thread_id = ? ORDER BY created_at, run_id", (thread_id,)).fetchall()
        return [run_row(row) for row in rows]

    def unfinished_runs(self) -> list[AgentRunRecord]:
        with self.transaction() as db:
            rows = db.execute("SELECT * FROM runs WHERE status IN ('running', 'waiting') ORDER BY created_at, run_id").fetchall()
        return [run_row(row) for row in rows]

    def add_usage(self, usage: UsageRecord) -> None:
        with self.transaction() as db:
            db.execute(
                "INSERT INTO usage (thread_id, run_id, source, model, input_tokens, cached_tokens, output_tokens, reasoning_tokens, cost_usd, estimated, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    usage.threadId,
                    usage.runId,
                    usage.source,
                    usage.model,
                    usage.inputTokens,
                    usage.cachedTokens,
                    usage.outputTokens,
                    usage.reasoningTokens,
                    usage.costUsd,
                    int(usage.estimated),
                    usage.createdAt,
                ),
            )

    def usage_since(self, since: float, thread_id: str | None = None, limit: int = 5000) -> list[UsageRecord]:
        with self.transaction() as db:
            rows = db.execute(
                "SELECT * FROM usage WHERE created_at >= ? AND (? IS NULL OR thread_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?",
                (since, thread_id, thread_id, limit),
            ).fetchall()
        return [usage_row(row) for row in rows]


    def setting(self, key: str) -> str | None:
        with self.transaction() as db:
            row = db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return None if row is None else str(row["value"])

    def save_setting(self, key: str, value: str | None) -> None:
        with self.transaction() as db:
            if value is None:
                db.execute("DELETE FROM settings WHERE key = ?", (key,))
            else:
                db.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, value)
                )
