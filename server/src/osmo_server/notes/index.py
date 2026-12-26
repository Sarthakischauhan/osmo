"""Vaults and the one door to their files on disk: which vaults there are, and the checked path of a note inside one.

A vault is a named root folder (OSMO_VAULTS). Every path the tools, the editor or the watcher hand in is a
path *relative to that root*, and `resolve_note` is the one door to the disk: it rejects absolute paths, `..`
that climbs out, anything but a `.md` file, and any path whose real location (symlinks followed) is outside the
root. Then `open_note` opens it the same way it was checked, at open time: from the vault root down, one folder at
a time relative to the last (dir_fd), every component with O_NOFOLLOW, so a symlink swapped in after the check is
refused; and it refuses a note with more than one hard link (st_nlink > 1), which could be a file outside the vault.

The vaults' search index: an SQLite FTS5 index of every note (title, body, wiki-links), and reading and writing notes.

`VaultIndex` keeps an SQLite FTS5 index of every note (title, body, wiki-links) that `sync` brings up to date by
mtime and size, and `watch` keeps fresh from a file watcher (watchfiles). The voice model's tools search, read
and write through it; `vault_write` is an approval tool (settings.DEFAULT_APPROVAL_TOOLS), so the voice model
never changes a note without the user's OK. The user's own edits in the editor (`PUT
/api/vault/note`) need none.
"""

from __future__ import annotations

import asyncio
import errno
import json
import os
import re
import stat
import threading
from collections.abc import Iterable, Iterator
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from pydantic import BaseModel
from watchfiles import Change, awatch

from osmo_server.threads.storage import DbClosed, SharedDb

NOTE_SUFFIX = ".md"
NOTE_BYTES_MAX = 1_000_000
SKIPPED_DIRS = frozenset({".git", ".obsidian", ".trash", "node_modules"})

NOFOLLOW = os.O_NOFOLLOW if os.name == "posix" else 0
DIRECTORY = os.O_DIRECTORY if os.name == "posix" else 0
WALKS_BY_FD = os.open in os.supports_dir_fd and os.mkdir in os.supports_dir_fd

WriteMode = Literal["create", "replace", "append"]


class VaultError(Exception):
    pass


@dataclass(frozen=True)
class Vault:

    name: str
    root: Path


def parse_vaults(value: str | None, default: Path) -> tuple[Vault, ...]:
    if value is None:
        return (Vault("notes", default.expanduser()),)
    vaults: list[Vault] = []
    for part in (piece.strip() for piece in value.split(",") if piece.strip()):
        name, sep, path = part.partition("=")
        if not sep or not name.strip() or not path.strip():
            raise ValueError(f"OSMO_VAULTS: {part!r} is not name=path")
        if any(v.name == name.strip() for v in vaults):
            raise ValueError(f"OSMO_VAULTS: vault {name.strip()!r} is listed twice")
        vaults.append(Vault(name.strip(), Path(path.strip()).expanduser()))
    return tuple(vaults)


def resolve_note(root: Path, relative: str) -> Path:
    if not relative or "\0" in relative:
        raise VaultError("a note path is required")
    pure = PurePosixPath(relative.replace("\\", "/"))
    if pure.is_absolute() or (pure.parts and re.fullmatch(r"[A-Za-z]:", pure.parts[0])):
        raise VaultError(f"{relative!r} must be a path inside the vault, not an absolute path")
    if ".." in pure.parts:
        raise VaultError(f"{relative!r} leaves the vault")
    if pure.suffix.lower() != NOTE_SUFFIX:
        raise VaultError(f"{relative!r} is not a markdown (.md) note")
    if any(part.startswith(".") for part in pure.parts):
        raise VaultError(f"{relative!r} is inside a hidden folder or is a hidden file")
    real_root = root.resolve(strict=True)
    resolved = (real_root / pure).resolve(strict=False)
    if not resolved.is_relative_to(real_root) or resolved == real_root:
        raise VaultError(f"{relative!r} resolves outside the vault (a symlink out of it?)")
    return resolved


def relative_name(root: Path, path: Path) -> str:
    return path.relative_to(root.resolve()).as_posix()


def ends_without_newline(fd: int) -> bool:
    size = os.fstat(fd).st_size
    return size > 0 and os.pread(fd, 1, size - 1) != b"\n"


def open_note(root: Path, relative: str, flags: int) -> int:
    resolved = resolve_note(root, relative)
    truncate = bool(flags & os.O_TRUNC)
    flags = (flags & ~os.O_TRUNC) | NOFOLLOW
    try:
        fd = walk_open(root.resolve(strict=True), resolved.relative_to(root.resolve()).parts, flags)
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENOTDIR, errno.EMLINK):
            raise VaultError(f"{relative!r} goes through a symlink") from exc
        raise
    try:
        status = os.fstat(fd)
        if not stat.S_ISREG(status.st_mode):
            raise VaultError(f"{relative!r} is not a file")
        if status.st_nlink > 1:
            raise VaultError(f"{relative!r} has other hard links (it may be a file outside the vault)")
        if truncate:
            os.ftruncate(fd, 0)
    except BaseException:
        os.close(fd)
        raise
    return fd


def walk_open(real_root: Path, parts: tuple[str, ...], flags: int) -> int:
    if not WALKS_BY_FD:
        return os.open(real_root.joinpath(*parts), flags, 0o644)
    folder = os.open(real_root, os.O_RDONLY | DIRECTORY | NOFOLLOW)
    try:
        for part in parts[:-1]:
            if flags & os.O_CREAT:
                try:
                    os.mkdir(part, 0o755, dir_fd=folder)
                except FileExistsError:
                    pass
            inner = os.open(part, os.O_RDONLY | DIRECTORY | NOFOLLOW, dir_fd=folder)
            os.close(folder)
            folder = inner
        return os.open(parts[-1], flags, 0o644, dir_fd=folder)
    finally:
        os.close(folder)


SEARCH_LIMIT_MAX = 25
WIKI_LINK = re.compile(r"\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]")
HEADING = re.compile(r"^#\s+(.+?)\s*#*\s*$", re.MULTILINE)


def note_title(relative: str, text: str) -> str:
    heading = HEADING.search(text)
    return heading.group(1).strip() if heading else PurePosixPath(relative).stem


def note_links(text: str) -> list[str]:
    return sorted({link.strip() for link in WIKI_LINK.findall(text) if link.strip()})


FRONTMATTER = re.compile(r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)", re.DOTALL)
TAG_LINE = re.compile(r"^tags:[ \t]*(.*)$", re.MULTILINE)
TAG_ITEM = re.compile(r"^[ \t]*-[ \t]+(.+?)[ \t]*$", re.MULTILINE)


def frontmatter_tags(text: str) -> list[str]:
    head = FRONTMATTER.match(text)
    if head is None:
        return []
    rows = head.group(1).splitlines()
    start = next((i for i, line in enumerate(rows) if TAG_LINE.fullmatch(line)), None)
    if start is None:
        return []
    value = rows[start].partition(":")[2].strip()
    if value.startswith("[") and value.endswith("]"):
        raw = value[1:-1].split(",")
    elif value:
        raw = [value]
    else:
        raw = []
        for line in rows[start + 1:]:
            matched = TAG_ITEM.fullmatch(line)
            if not matched:
                break
            raw.append(matched.group(1))
    result: list[str] = []
    for entry in raw:
        tag = entry.strip().strip("'\"").strip().lstrip("#").strip()
        if tag and len(tag) <= 64 and tag not in result:
            result.append(tag)
        if len(result) >= 32:
            break
    return result

def fts_query(text: str) -> str | None:
    words = [word for word in re.findall(r"\w+", text, flags=re.UNICODE)]
    if not words:
        return None
    quoted = ['"' + word.replace('"', '""') + '"' for word in words]
    quoted[-1] += "*"
    return " ".join(quoted)


class NoteHit(BaseModel):

    vault: str
    path: str
    title: str
    snippet: str
    tags: list[str] = []


class NoteEntry(BaseModel):

    vault: str
    path: str
    title: str
    modified: float
    size: int
    tags: list[str] = []


class Note(BaseModel):

    vault: str
    path: str
    title: str
    text: str
    modified: float
    backlinks: list[str] = []
    tags: list[str] = []


SCHEMA = """
CREATE TABLE IF NOT EXISTS notes (
    vault TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT NOT NULL,
    mtime REAL NOT NULL,
    size INTEGER NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (vault, path)
);
CREATE TABLE IF NOT EXISTS links (
    vault TEXT NOT NULL,
    source TEXT NOT NULL,
    target TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS links_target ON links (vault, target);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5 (
    vault UNINDEXED, path UNINDEXED, title, body, tokenize = 'porter unicode61'
);
"""


class VaultIndex:

    def __init__(self, vaults: Iterable[Vault], index_file: Path | None = None) -> None:
        self.vaults = {vault.name: vault for vault in vaults}
        self.db = SharedDb(index_file)
        self.ready = asyncio.Event()
        with self.db.transaction() as db:
            db.executescript(SCHEMA)
            columns = {row[1] for row in db.execute("PRAGMA table_info(notes)")}
            if "tags" not in columns:
                db.execute("ALTER TABLE notes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
                db.execute("UPDATE notes SET mtime = -1")

    def close(self) -> None:
        self.db.close()

    def vault(self, name: str | None) -> Vault:
        if name is None:
            if not self.vaults:
                raise VaultError("no vault is configured (OSMO_VAULTS)")
            return next(iter(self.vaults.values()))
        vault = self.vaults.get(name)
        if vault is None:
            raise VaultError(f"no vault named {name!r}; vaults: {', '.join(self.vaults) or 'none'}")
        return vault

    def ensure_roots(self) -> None:
        for vault in self.vaults.values():
            vault.root.mkdir(parents=True, exist_ok=True)


    def note_files(self, vault: Vault) -> Iterator[Path]:
        root = vault.root.resolve()
        for folder, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [name for name in dirs if name not in SKIPPED_DIRS and not name.startswith(".")]
            for name in files:
                if not name.lower().endswith(NOTE_SUFFIX) or name.startswith("."):
                    continue
                path = Path(folder) / name
                try:
                    resolve_note(root, relative_name(root, path))
                except (VaultError, ValueError):
                    continue
                yield path

    def sync(self) -> int:
        changed = 0
        with self.db.job() as stop:
            for vault in self.vaults.values():
                if stop.is_set() or not vault.root.is_dir():
                    continue
                changed += self.sync_vault(vault, stop)
        return changed

    def sync_vault(self, vault: Vault, stop: threading.Event) -> int:
        changed = 0
        root = vault.root.resolve()
        try:
            with self.db.transaction() as db:
                known = {row[0]: (row[1], row[2]) for row in db.execute("SELECT path, mtime, size FROM notes WHERE vault = ?", (vault.name,))}
        except DbClosed:
            return 0
        seen: set[str] = set()
        for path in self.note_files(vault):
            if stop.is_set():
                return changed
            relative = relative_name(root, path)
            seen.add(relative)
            stat = path.stat()
            if known.get(relative) != (stat.st_mtime, stat.st_size):
                self.index_file(vault, relative)
                changed += 1
        for gone in set(known) - seen:
            self.drop(vault, gone)
            changed += 1
        return changed

    def index_file(self, vault: Vault, relative: str) -> None:
        try:
            with os.fdopen(open_note(vault.root, relative, os.O_RDONLY), "rb") as handle:
                stat = os.fstat(handle.fileno())
                text = handle.read(NOTE_BYTES_MAX).decode("utf-8", errors="replace")
        except (VaultError, OSError):
            self.drop(vault, relative)
            return
        title = note_title(relative, text)
        with suppress(DbClosed), self.db.transaction() as db:
            db.execute("DELETE FROM notes_fts WHERE vault = ? AND path = ?", (vault.name, relative))
            db.execute("DELETE FROM links WHERE vault = ? AND source = ?", (vault.name, relative))
            db.execute(
                "INSERT OR REPLACE INTO notes (vault, path, title, mtime, size, tags) VALUES (?, ?, ?, ?, ?, ?)",
                (vault.name, relative, title, stat.st_mtime, stat.st_size, json.dumps(frontmatter_tags(text))),
            )
            db.execute("INSERT INTO notes_fts (vault, path, title, body) VALUES (?, ?, ?, ?)", (vault.name, relative, title, text))
            db.executemany("INSERT INTO links (vault, source, target) VALUES (?, ?, ?)", [(vault.name, relative, link) for link in note_links(text)])

    def drop(self, vault: Vault, relative: str) -> None:
        with suppress(DbClosed), self.db.transaction() as db:
            db.execute("DELETE FROM notes WHERE vault = ? AND path = ?", (vault.name, relative))
            db.execute("DELETE FROM notes_fts WHERE vault = ? AND path = ?", (vault.name, relative))
            db.execute("DELETE FROM links WHERE vault = ? AND source = ?", (vault.name, relative))

    def apply(self, changes: Iterable[tuple[Change, str]]) -> int:
        applied = 0
        with self.db.job() as stop:
            for _, changed in changes:
                if stop.is_set():
                    break
                path = Path(changed)
                for vault in self.vaults.values():
                    root = vault.root.resolve()
                    if not path.is_relative_to(root):
                        continue
                    relative = path.relative_to(root).as_posix()
                    if relative.lower().endswith(NOTE_SUFFIX):
                        self.index_file(vault, relative)
                        applied += 1
        return applied

    async def watch(self, stop: asyncio.Event | None = None) -> None:
        roots = [vault.root.resolve() for vault in self.vaults.values() if vault.root.is_dir()]
        if not roots:
            return
        async for changes in awatch(*roots, stop_event=stop, watch_filter=lambda _, path: path.lower().endswith(NOTE_SUFFIX)):
            await asyncio.to_thread(self.apply, changes)


    def search(self, query: str, vault: str | None = None, limit: int = 10) -> list[NoteHit]:
        if vault is not None:
            self.vault(vault)
        match = fts_query(query)
        if match is None:
            return []
        limit = max(1, min(limit, SEARCH_LIMIT_MAX))
        sql = (
            "SELECT vault, path, title, snippet(notes_fts, 3, '[', ']', '…', 16) FROM notes_fts "
            "WHERE notes_fts MATCH ?" + (" AND vault = ?" if vault else "") + " ORDER BY bm25(notes_fts, 0, 0, 5.0, 1.0) LIMIT ?"
        )
        params: tuple[Any, ...] = (match, vault, limit) if vault else (match, limit)
        with self.db.transaction() as db:
            rows = db.execute(sql, params).fetchall()
        with self.db.transaction() as db:
            metadata = {(row[0], row[1]): json.loads(row[2]) for row in db.execute("SELECT vault, path, tags FROM notes")}
        return [NoteHit(vault=row[0], path=row[1], title=row[2], snippet=row[3], tags=metadata.get((row[0], row[1]), [])) for row in rows]

    def entries(self, vault: str | None = None) -> list[NoteEntry]:
        name = self.vault(vault).name
        with self.db.transaction() as db:
            rows = db.execute("SELECT path, title, mtime, size, tags FROM notes WHERE vault = ? ORDER BY path", (name,)).fetchall()
        return [NoteEntry(vault=name, path=row[0], title=row[1], modified=row[2], size=row[3], tags=json.loads(row[4])) for row in rows]

    def backlinks(self, vault: Vault, relative: str) -> list[str]:
        stem = PurePosixPath(relative).stem
        with self.db.transaction() as db:
            rows = db.execute(
                "SELECT DISTINCT source FROM links WHERE vault = ? AND (target = ? OR target = ?) AND source != ? ORDER BY source",
                (vault.name, stem, relative.removesuffix(NOTE_SUFFIX), relative),
            ).fetchall()
        return [row[0] for row in rows]

    def read(self, relative: str, vault: str | None = None) -> Note:
        chosen = self.vault(vault)
        path = resolve_note(chosen.root, relative)
        try:
            with os.fdopen(open_note(chosen.root, relative, os.O_RDONLY), "rb") as handle:
                status = os.fstat(handle.fileno())
                if status.st_size > NOTE_BYTES_MAX:
                    raise VaultError(f"{relative!r} is larger than {NOTE_BYTES_MAX // 1000} kB")
                text = handle.read().decode("utf-8", errors="replace")
        except FileNotFoundError as exc:
            raise VaultError(f"no note {relative!r} in vault {chosen.name!r}") from exc
        clean = relative_name(chosen.root, path)
        return Note(vault=chosen.name, path=clean, title=note_title(clean, text), text=text, modified=status.st_mtime, backlinks=self.backlinks(chosen, clean), tags=frontmatter_tags(text))

    def write(self, relative: str, text: str, mode: WriteMode, vault: str | None = None) -> Note:
        chosen = self.vault(vault)
        if len(text.encode("utf-8")) > NOTE_BYTES_MAX:
            raise VaultError(f"a note may be at most {NOTE_BYTES_MAX // 1000} kB")
        path = resolve_note(chosen.root, relative)
        flags = os.O_RDWR | os.O_CREAT
        if mode == "create":
            flags |= os.O_EXCL
        elif mode == "replace":
            flags |= os.O_TRUNC
        else:
            flags |= os.O_APPEND
        try:
            fd = open_note(chosen.root, relative, flags)
        except FileExistsError as exc:
            raise VaultError(f"{relative!r} already exists; replace or append to it instead") from exc
        except OSError as exc:
            raise VaultError(f"could not write {relative!r}: {exc.strerror}") from exc
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            if mode == "append" and ends_without_newline(fd) and not text.startswith("\n"):
                handle.write("\n")
            handle.write(text)
        clean = relative_name(chosen.root, path)
        self.index_file(chosen, clean)
        return self.read(clean, chosen.name)
