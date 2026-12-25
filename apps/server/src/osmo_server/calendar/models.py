"""The local calendar's records: events (an IANA zone and an optional RRULE), automations and their runs.

An automation fires on its own schedule (`time`: a moment, optionally repeating by RRULE) or around an event
(`event_start` / `event_end`, plus an offset in minutes), and does one thing: start a background agent run on a new
thread (`agent_task`), raise a desktop notification (`notify`) or append to a vault note (`note_append`).

When events happen and automations fire: RRULEs expanded on wall-clock time, so a weekly 2 PM stays 2 PM across DST.

Reading `.ics` VEVENTs (icalendar) into calendar events.
"""

from __future__ import annotations

import os
import secrets
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil.rrule import rrule, rrulestr
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

Trigger = Literal["time", "event_start", "event_end"]
Action = Literal["agent_task", "notify", "note_append"]
RunStatus = Literal["started", "ok", "error", "skipped"]


def zone(name: str) -> ZoneInfo:
    """The ZoneInfo of an IANA zone name; ValueError for a name the system does not know."""
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError(f"unknown time zone {name!r}") from exc


def checked_rule(value: str | None) -> str | None:
    """An RRULE body (`FREQ=WEEKLY;BYDAY=SA`), with or without an `RRULE:` prefix; ValueError when dateutil cannot read it."""
    if value is None or not value.strip():
        return None
    body = value.strip().removeprefix("RRULE:")
    if "\n" in body or "DTSTART" in body.upper():
        raise ValueError("give the RRULE alone (no DTSTART or extra lines)")
    rrulestr(body, dtstart=datetime(2026, 1, 1))
    return body


class Strict(BaseModel):
    """A request body that refuses fields it does not know."""

    model_config = ConfigDict(extra="forbid")


class EventInput(Strict):
    """An event as the user or a tool gives it: a title, an aware start and end in an IANA zone, an optional RRULE."""

    title: str = Field(min_length=1, max_length=200)
    start: AwareDatetime
    end: AwareDatetime
    timezone: str = "UTC"
    rrule: str | None = Field(default=None, max_length=300)
    location: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("timezone")
    @classmethod
    def _zone(cls, value: str) -> str:
        zone(value)
        return value

    @field_validator("rrule")
    @classmethod
    def _rule(cls, value: str | None) -> str | None:
        return checked_rule(value)

    @model_validator(mode="after")
    def _order(self) -> EventInput:
        if self.end <= self.start:
            raise ValueError("an event must end after it starts")
        return self


class CalendarEvent(EventInput):
    """A stored event: its id, and the iCalendar UID it imports and exports under."""

    id: str
    uid: str


class Occurrence(BaseModel):
    """One showing of an event in a range (a repeating event has many)."""

    eventId: str
    title: str
    start: datetime
    end: datetime
    rrule: str | None = None
    location: str | None = None


class AutomationInput(Strict):
    """An automation as given: when it fires (`trigger`, and `at`/`rrule` or an event and an offset) and what it does."""

    title: str = Field(min_length=1, max_length=120)
    trigger: Trigger
    # `time`: the first (or only) moment; repeats by `rrule` in `timezone`.
    at: AwareDatetime | None = None
    rrule: str | None = Field(default=None, max_length=300)
    timezone: str = "UTC"
    # `event_start` / `event_end`: the event, and minutes after (negative: before) that moment.
    eventId: str | None = None
    offsetMinutes: int = Field(default=0, ge=-7 * 24 * 60, le=7 * 24 * 60)
    action: Action
    prompt: str = Field(min_length=1, max_length=4000)
    # `note_append`: the vault note to add to (vault_paths checks the path).
    notePath: str | None = Field(default=None, max_length=300)
    enabled: bool = True

    @field_validator("timezone")
    @classmethod
    def _zone(cls, value: str) -> str:
        zone(value)
        return value

    @field_validator("rrule")
    @classmethod
    def _rule(cls, value: str | None) -> str | None:
        return checked_rule(value)

    @model_validator(mode="after")
    def _complete(self) -> AutomationInput:
        if self.trigger == "time" and self.at is None:
            raise ValueError("a time automation needs `at`")
        if self.trigger != "time" and self.eventId is None:
            raise ValueError(f"an {self.trigger} automation needs `eventId`")
        if self.action == "note_append" and not self.notePath:
            raise ValueError("note_append needs `notePath`")
        return self


class Automation(AutomationInput):
    """A stored automation, with its next planned run and how its last run went."""

    id: str
    lastRunAt: datetime | None = None
    lastStatus: RunStatus | None = None
    nextRunAt: datetime | None = None
    # Bumped on every write: the scheduler plans and claims a run only on the version it read (compare-and-set), so
    # an edit or a delete made while a run was starting always wins.
    version: int = 0


class AutomationRun(BaseModel):
    """One firing of an automation: when, how it went, and the agent task it started, if any."""

    id: int
    automationId: str
    title: str
    at: datetime
    status: RunStatus
    detail: str = ""
    runId: str | None = None
    threadId: str | None = None


Clock = Callable[[], datetime]


def utc_now() -> datetime:
    """The current moment, in UTC (the scheduler's default clock)."""
    return datetime.now(UTC)


def local_zone_name() -> str:
    """The machine's IANA zone (TZ, or the /etc/localtime link); UTC when neither names one."""
    named = os.environ.get("TZ", "").lstrip(":")
    if named:
        try:
            zone(named)
            return named
        except ValueError:
            pass
    link = Path("/etc/localtime")
    if link.is_symlink():
        target = str(link.resolve())
        if "zoneinfo/" in target:
            return target.split("zoneinfo/", 1)[1]
    return "UTC"


# The most occurrences one listing expands (a minutely RRULE over a year would be ~500k).
OCCURRENCES_MAX = 2000


def expand(event: EventInput, window_start: datetime, window_end: datetime, limit: int = OCCURRENCES_MAX) -> list[tuple[datetime, datetime]]:
    """The (start, end) of each showing of `event` that overlaps [window_start, window_end), in the event's zone."""
    tz = zone(event.timezone)
    start = event.start.astimezone(tz)
    length = event.end - event.start
    if event.rrule is None:
        return [(start, start + length)] if start < window_end and start + length > window_start else []
    rule = rrulestr(event.rrule, dtstart=start)
    assert isinstance(rule, rrule)
    shown: list[tuple[datetime, datetime]] = []
    for begin in rule.xafter(window_start - length, count=limit, inc=False):
        if begin >= window_end:
            break
        shown.append((begin, begin + length))
    return shown


def first_after(event: EventInput, after: datetime, shift: timedelta) -> datetime | None:
    """The first moment `showing start + shift` that is later than `after` (shift: duration and offset)."""
    tz = zone(event.timezone)
    start = event.start.astimezone(tz)
    if event.rrule is None:
        moment = start + shift
        return moment if moment > after else None
    rule = rrulestr(event.rrule, dtstart=start)
    assert isinstance(rule, rrule)
    begin = rule.after(after - shift, inc=False)
    return begin + shift if begin is not None else None


def next_run(automation: AutomationInput, after: datetime, event: EventInput | None) -> datetime | None:
    """When `automation` fires next, strictly after `after`; None when it never will again."""
    if automation.trigger == "time":
        assert automation.at is not None
        tz = zone(automation.timezone)
        at = automation.at.astimezone(tz)
        if automation.rrule is None:
            return at if at > after else None
        rule = rrulestr(automation.rrule, dtstart=at)
        assert isinstance(rule, rrule)
        found = rule.after(after, inc=False)
        return found
    if event is None:
        return None
    shift = timedelta(minutes=automation.offsetMinutes) + (event.end - event.start if automation.trigger == "event_end" else timedelta())
    return first_after(event, after, shift)


def ics_event(component: Any) -> tuple[EventInput, str] | None:
    """An .ics VEVENT as an event and its UID; None for what Osmo cannot place (no start)."""
    if component.get("dtstart") is None:
        return None
    start = component.decoded("dtstart")
    end = component.decoded("dtend") if component.get("dtend") is not None else None
    if isinstance(start, datetime):
        tzname = str(start.tzinfo.key) if isinstance(start.tzinfo, ZoneInfo) else "UTC"
        start_at = start if start.tzinfo is not None else start.replace(tzinfo=UTC)
        end_at = end if isinstance(end, datetime) else start_at + timedelta(hours=1)
        if end_at.tzinfo is None:
            end_at = end_at.replace(tzinfo=start_at.tzinfo)
    elif isinstance(start, date):
        tzname = "UTC"
        start_at = datetime(start.year, start.month, start.day, tzinfo=UTC)
        end_at = datetime(end.year, end.month, end.day, tzinfo=UTC) if isinstance(end, date) else start_at + timedelta(days=1)
    else:
        return None
    rule = component.get("rrule")
    try:
        given = EventInput(
            title=str(component.get("summary") or "Untitled")[:200],
            start=start_at,
            end=end_at if end_at > start_at else start_at + timedelta(minutes=30),
            timezone=tzname,
            rrule=rule.to_ical().decode() if rule is not None else None,
            location=str(component.get("location"))[:300] if component.get("location") else None,
            notes=str(component.get("description"))[:4000] if component.get("description") else None,
        )
    except (ValidationError, ValueError):
        return None
    return given, str(component.get("uid") or f"{secrets.token_hex(12)}@osmo")
