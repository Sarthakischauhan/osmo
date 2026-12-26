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
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError(f"unknown time zone {name!r}") from exc


def checked_rule(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    body = value.strip().removeprefix("RRULE:")
    if "\n" in body or "DTSTART" in body.upper():
        raise ValueError("give the RRULE alone (no DTSTART or extra lines)")
    rrulestr(body, dtstart=datetime(2026, 1, 1))
    return body


class Strict(BaseModel):

    model_config = ConfigDict(extra="forbid")


class EventInput(Strict):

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

    id: str
    uid: str


class Occurrence(BaseModel):

    eventId: str
    title: str
    start: datetime
    end: datetime
    rrule: str | None = None
    location: str | None = None


class AutomationInput(Strict):

    title: str = Field(min_length=1, max_length=120)
    trigger: Trigger
    at: AwareDatetime | None = None
    rrule: str | None = Field(default=None, max_length=300)
    timezone: str = "UTC"
    eventId: str | None = None
    offsetMinutes: int = Field(default=0, ge=-7 * 24 * 60, le=7 * 24 * 60)
    action: Action
    prompt: str = Field(min_length=1, max_length=4000)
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

    id: str
    lastRunAt: datetime | None = None
    lastStatus: RunStatus | None = None
    nextRunAt: datetime | None = None
    version: int = 0


class AutomationRun(BaseModel):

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
    return datetime.now(UTC)


def local_zone_name() -> str:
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


OCCURRENCES_MAX = 2000


def expand(event: EventInput, window_start: datetime, window_end: datetime, limit: int = OCCURRENCES_MAX) -> list[tuple[datetime, datetime]]:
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
