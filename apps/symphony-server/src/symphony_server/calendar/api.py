"""The calendar's HTTP API: events, automations, their runs and tasks, the pause switch, `.ics` import and export.

The calendar tools the voice model gets: `calendar_events`, `calendar_add_event` and `automation_create`.
"""

from __future__ import annotations

import asyncio
import json
from datetime import date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from core_harness import EventSink, Tool
from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import AwareDatetime, BaseModel, Field, ValidationError

from symphony_server.calendar.models import (
    Action,
    Automation,
    AutomationInput,
    AutomationRun,
    CalendarEvent,
    Clock,
    EventInput,
    Occurrence,
    RunStatus,
    Strict,
    Trigger,
    next_run,
    utc_now,
    zone,
)
from symphony_server.calendar.scheduler import Scheduler
from symphony_server.calendar.store import CalendarStore
from symphony_server.widgets import AgendaFooter, AgendaItem, AgendaProps, AgendaWidget, WidgetBoard, show


class Tick(BaseModel):
    """One planned run of an automation inside a listed range (the Calendar grid marks them)."""

    automationId: str
    title: str
    at: datetime


class EventList(BaseModel):
    """The occurrences in a listed range, the events they come from, and the automation runs planned in it."""

    occurrences: list[Occurrence]
    events: list[CalendarEvent]
    ticks: list[Tick]


def ticks(store: CalendarStore, start: datetime, end: datetime, limit: int = 400) -> list[Tick]:
    """Every planned run of every enabled automation in [start, end), soonest first."""
    planned: list[Tick] = []
    for automation in store.automations():
        if not automation.enabled:
            continue
        event = store.event(automation.eventId) if automation.eventId else None
        moment = next_run(automation, start - timedelta(microseconds=1), event)
        while moment is not None and moment < end and len(planned) < limit:
            planned.append(Tick(automationId=automation.id, title=automation.title, at=moment))
            moment = next_run(automation, moment, event)
    return sorted(planned, key=lambda tick: tick.at)


class AutomationList(BaseModel):
    """Every automation, earliest next run first."""

    automations: list[Automation]


class RunList(BaseModel):
    """Automation runs after a cursor, and the cursor to ask from next."""

    runs: list[AutomationRun]
    last: int


class SchedulerStatus(BaseModel):
    """Whether automations are paused, how many runs are under way, and the next one due."""

    paused: bool
    running: int
    next: Automation | None
    last: int


class PauseBody(Strict):
    """Pause or resume every automation."""

    paused: bool


class IcsImport(Strict):
    """An .ics file to import, as JSON: a cross-site form cannot send it (local_access refuses other content types)."""

    ics: str


class Imported(BaseModel):
    """How many events an .ics import added or updated."""

    imported: int


class TaskLink(BaseModel):
    """An agent task an automation started: what the Tasks screen shows beside it, and where it opens in the calendar."""

    runId: str
    threadId: str | None
    automationId: str
    title: str
    at: datetime
    status: RunStatus
    # None when the automation was deleted since.
    trigger: Trigger | None = None
    eventId: str | None = None
    eventTitle: str | None = None


class TaskLinks(BaseModel):
    """The agent tasks automations started, for Tasks to label."""

    links: list[TaskLink]


def task_links(store: CalendarStore) -> list[TaskLink]:
    """Each agent task an automation started, with the automation's title, newest first."""
    links: list[TaskLink] = []
    for run in store.task_runs():
        assert run.runId is not None
        automation = store.automation(run.automationId)
        event = store.event(automation.eventId) if automation is not None and automation.eventId else None
        links.append(
            TaskLink(
                runId=run.runId, threadId=run.threadId, automationId=run.automationId, title=run.title, at=run.at, status=run.status,
                trigger=automation.trigger if automation is not None else None, eventId=event.id if event else None, eventTitle=event.title if event else None,
            )
        )
    return links


def create_calendar_router(store: CalendarStore, scheduler: Scheduler) -> APIRouter:
    """Events, automations and the scheduler's state for the Calendar screen and the desktop tray."""
    router = APIRouter(prefix="/api", tags=["calendar"])

    def missing(kind: str, item_id: str) -> HTTPException:
        """A 404 naming what was not found."""
        return HTTPException(404, f"no {kind} {item_id!r}")

    @router.get("/calendar/events")
    async def list_events(start: AwareDatetime, end: AwareDatetime) -> EventList:
        """The occurrences of every event between `start` and `end` (at most 400 days), with the planned automation runs."""
        if end <= start or end - start > timedelta(days=400):
            raise HTTPException(400, "pick a range of up to 400 days that ends after it starts")
        occurrences = await asyncio.to_thread(store.occurrences, start, end)
        ids = {occurrence.eventId for occurrence in occurrences}
        planned = await asyncio.to_thread(ticks, store, start, end)
        return EventList(occurrences=occurrences, events=[event for event in store.events() if event.id in ids], ticks=planned)

    @router.get("/calendar/events/{event_id}")
    async def read_event(event_id: str) -> CalendarEvent:
        """Resolve a calendar event referenced from a markdown note."""
        event = store.event(event_id)
        if event is None:
            raise missing("event", event_id)
        return event

    @router.post("/calendar/events", status_code=201)
    async def add_event(body: EventInput) -> CalendarEvent:
        """Add an event and replan the automations around events."""
        event = store.add_event(body)
        scheduler.replan()
        return event

    @router.put("/calendar/events/{event_id}")
    async def update_event(event_id: str, body: EventInput) -> CalendarEvent:
        """Change an event and replan the automations around events."""
        event = store.update_event(event_id, body)
        if event is None:
            raise missing("event", event_id)
        scheduler.replan()
        return event

    @router.delete("/calendar/events/{event_id}", status_code=204)
    async def delete_event(event_id: str) -> None:
        """Delete an event and replan the automations around events."""
        if not store.delete_event(event_id):
            raise missing("event", event_id)
        scheduler.replan()

    @router.post("/calendar/import")
    async def import_ics(body: IcsImport) -> Imported:
        """Add or update the events of an .ics file (matched by UID)."""
        try:
            imported = await asyncio.to_thread(store.import_ics, body.ics.encode())
        except ValueError as exc:
            raise HTTPException(400, f"not an .ics calendar: {exc}") from exc
        scheduler.replan()
        return Imported(imported=imported)

    @router.get("/calendar/export.ics")
    async def export_ics() -> Response:
        """Every event as an .ics file."""
        return Response(await asyncio.to_thread(store.export_ics), media_type="text/calendar")

    @router.get("/automations")
    async def list_automations() -> AutomationList:
        """Every automation."""
        return AutomationList(automations=store.automations())

    @router.post("/automations", status_code=201)
    async def add_automation(body: AutomationInput) -> Automation:
        """Add an automation and wake the scheduler for it."""
        if body.eventId is not None and store.event(body.eventId) is None:
            raise missing("event", body.eventId)
        automation = store.add_automation(body, scheduler.clock())
        scheduler.wake()
        return automation

    @router.put("/automations/{automation_id}")
    async def update_automation(automation_id: str, body: AutomationInput) -> Automation:
        """Change an automation (its next run is planned again) and wake the scheduler."""
        automation = store.update_automation(automation_id, body, scheduler.clock())
        if automation is None:
            raise missing("automation", automation_id)
        scheduler.wake()
        return automation

    @router.delete("/automations/{automation_id}", status_code=204)
    async def delete_automation(automation_id: str) -> None:
        """Delete an automation; a run under way finishes, but it never fires again."""
        if not store.delete_automation(automation_id):
            raise missing("automation", automation_id)

    @router.post("/automations/{automation_id}/run")
    async def run_now(automation_id: str) -> AutomationRun:
        """Fire an automation now, outside its schedule."""
        automation = store.automation(automation_id)
        if automation is None:
            raise missing("automation", automation_id)
        return await scheduler.fire(automation, scheduler.clock())

    @router.get("/automations/runs")
    async def runs(after: int = Query(0, ge=0)) -> RunList:
        """Automation runs after the cursor `after`, oldest first."""
        listed = store.runs_after(after)
        return RunList(runs=listed, last=listed[-1].id if listed else max(after, 0))

    @router.get("/automations/tasks")
    async def tasks() -> TaskLinks:
        """The agent tasks automations started, newest first (the Tasks screen links each to its automation and event)."""
        return TaskLinks(links=await asyncio.to_thread(task_links, store))

    @router.get("/automations/status")
    async def status() -> SchedulerStatus:
        """Whether automations are paused, the runs under way and the next automation due."""
        upcoming = [a for a in store.automations() if a.enabled and a.nextRunAt is not None]
        return SchedulerStatus(paused=store.paused, running=scheduler.running, next=upcoming[0] if upcoming else None, last=store.last_run_id())

    @router.post("/automations/pause")
    async def pause(body: PauseBody) -> SchedulerStatus:
        """Pause or resume every automation; resuming plans each one's next run from now."""
        store.set_paused(body.paused)
        if not body.paused:
            scheduler.replan()
        scheduler.wake()
        return await status()

    return router


def clock_label(moment: datetime) -> str:
    """`2:00` / `14:05` style: hours and minutes, 12-hour, no AM/PM (the agenda's column)."""
    hour = moment.hour % 12 or 12
    return f"{hour}:{moment.minute:02d}"


def agenda(store: CalendarStore, day: date, days: int, tz: ZoneInfo, now: datetime) -> AgendaProps:
    """The agenda widget's props: the occurrences of `days` days from `day`, in `tz`."""
    start = datetime(day.year, day.month, day.day, tzinfo=tz)
    end = start + timedelta(days=days)
    items: list[AgendaItem] = []
    for occurrence in store.occurrences(start, end)[:40]:
        begin, finish = occurrence.start.astimezone(tz), occurrence.end.astimezone(tz)
        state: Literal["past", "now", "upcoming"] = "past" if finish <= now else "now" if begin <= now else "upcoming"
        time_label = clock_label(begin) if days == 1 else f"{begin:%a} {clock_label(begin)}"
        items.append(AgendaItem(time=time_label, title=occurrence.title[:200], state=state, tag={"past": "done", "now": "now", "upcoming": None}[state]))
    upcoming = [a for a in store.automations() if a.enabled and a.nextRunAt is not None]
    footer = None
    if upcoming and upcoming[0].nextRunAt is not None:
        at = upcoming[0].nextRunAt.astimezone(tz)
        minutes = int((at - now).total_seconds() // 60)
        detail = f"{at:%-I:%M %p}" + (f" · in {minutes} min" if 0 <= minutes < 120 else f" · {at:%a %b %-d}" if at.date() != now.date() else "")
        footer = AgendaFooter(label="Next automation", value=upcoming[0].title[:120], detail=detail[:60])
    title = "Today" if day == now.date() and days == 1 else f"{day:%a %b %-d}" + (f" + {days - 1} days" if days > 1 else "")
    return AgendaProps(title=title, subtitle=f"{day:%a %b %-d}", items=items, footer=footer)


class EventsArgs(Strict):
    """calendar_events' arguments."""

    day: date | None = Field(default=None, description="First day to list (YYYY-MM-DD); omit for today.")
    days: int = Field(default=1, ge=1, le=31)
    show: bool = Field(default=False, description="Also show the days as an agenda card on screen.")


class AddEventArgs(Strict):
    """calendar_add_event's arguments."""

    title: str = Field(min_length=1, max_length=200)
    start: datetime = Field(description="Local start time, e.g. 2026-11-22T11:00 (the user's time zone).")
    minutes: int = Field(default=60, ge=5, le=24 * 60, description="How long it lasts.")
    rrule: str | None = Field(default=None, description="An RRULE to repeat it, e.g. FREQ=WEEKLY;BYDAY=SA.")
    location: str | None = Field(default=None, max_length=300)


class CreateAutomationArgs(Strict):
    """automation_create's arguments."""

    title: str = Field(min_length=1, max_length=120)
    trigger: Trigger
    at: datetime | None = Field(default=None, description="time trigger: local time of the first run, e.g. 2026-11-22T08:00.")
    rrule: str | None = Field(default=None, description="time trigger: repeat by this RRULE, e.g. FREQ=DAILY.")
    eventId: str | None = Field(default=None, description="event_start/event_end trigger: the event id from calendar_events.")
    offsetMinutes: int = Field(default=0, description="Minutes after (negative: before) the event moment.")
    action: Action
    prompt: str = Field(min_length=1, max_length=4000, description="agent_task: the task; notify: the message; note_append: the text.")
    notePath: str | None = Field(default=None, description="note_append: the vault note path.")


def localized(moment: datetime, tz: ZoneInfo) -> datetime:
    """A moment in `tz` when the model gave it without a zone."""
    return moment.replace(tzinfo=tz) if moment.tzinfo is None else moment


class CalendarEventsTool(Tool):
    """List the calendar's events for a day or a few, optionally as an agenda widget."""

    def __init__(self, store: CalendarStore, board: WidgetBoard, timezone: str, clock: Clock = utc_now) -> None:
        super().__init__(
            name="calendar_events",
            description="List the user's local calendar for a day or a few (events with ids, and automations due). show=true also puts an agenda card on screen.",
            parameters=EventsArgs.model_json_schema(),
        )
        self.store, self.board, self.tz, self.clock = store, board, zone(timezone), clock

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        """List the events of the asked days (and show the agenda when asked)."""
        try:
            command = EventsArgs.model_validate(args)
        except ValidationError as exc:
            return json.dumps({"error": str(exc)})
        now = self.clock().astimezone(self.tz)
        day = command.day or now.date()
        start = datetime(day.year, day.month, day.day, tzinfo=self.tz)
        listed = await asyncio.to_thread(self.store.occurrences, start, start + timedelta(days=command.days))
        result: dict[str, Any] = {
            "timezone": str(self.tz.key),
            "events": [
                {"id": o.eventId, "title": o.title, "start": o.start.astimezone(self.tz).isoformat(), "end": o.end.astimezone(self.tz).isoformat(), "repeats": o.rrule}
                for o in listed
            ],
            "automations": [
                {"id": a.id, "title": a.title, "next": a.nextRunAt.astimezone(self.tz).isoformat() if a.nextRunAt else None, "action": a.action, "enabled": a.enabled}
                for a in self.store.automations()
            ],
        }
        if command.show:
            shown = json.loads(await show(self.board, sink, AgendaWidget(type="agenda", props=agenda(self.store, day, command.days, self.tz, now))))
            result["shown"] = shown
        return json.dumps(result)


class CalendarAddEventTool(Tool):
    """Add an event to the calendar."""

    def __init__(self, store: CalendarStore, scheduler: Scheduler, timezone: str) -> None:
        super().__init__(
            name="calendar_add_event",
            description="Add an event to the user's local calendar (times are in the user's time zone).",
            parameters=AddEventArgs.model_json_schema(),
        )
        self.store, self.scheduler, self.timezone = store, scheduler, timezone

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        """Add the event and replan the automations around events."""
        del sink
        try:
            command = AddEventArgs.model_validate(args)
            start = localized(command.start, zone(self.timezone))
            given = EventInput(title=command.title, start=start, end=start + timedelta(minutes=command.minutes), timezone=self.timezone, rrule=command.rrule, location=command.location)
        except (ValidationError, ValueError) as exc:
            return json.dumps({"error": str(exc)})
        event = self.store.add_event(given)
        self.scheduler.replan()
        return json.dumps({"added": event.id, "title": event.title, "start": event.start.isoformat()})


class AutomationCreateTool(Tool):
    """Create an automation (an agent task, a notification or a note append, at a time or around an event)."""

    def __init__(self, store: CalendarStore, scheduler: Scheduler, timezone: str) -> None:
        super().__init__(
            name="automation_create",
            description=(
                "Schedule an automation that runs from the tray even when the window is closed: at a time (optionally repeating), "
                "or at an event's start or end. It starts a background agent task, shows a notification, or appends to a vault note. "
                "The user approves it first."
            ),
            parameters=CreateAutomationArgs.model_json_schema(),
        )
        self.store, self.scheduler, self.timezone = store, scheduler, timezone

    async def execute(self, *, sink: EventSink, args: dict[str, Any]) -> str:
        """Create the automation and wake the scheduler for it."""
        del sink
        try:
            command = CreateAutomationArgs.model_validate(args)
            tz = zone(self.timezone)
            given = AutomationInput(
                **command.model_dump(exclude={"at"}),
                at=localized(command.at, tz) if command.at is not None else None,
                timezone=self.timezone,
            )
        except (ValidationError, ValueError) as exc:
            return json.dumps({"error": str(exc)})
        if given.eventId is not None and self.store.event(given.eventId) is None:
            return json.dumps({"error": f"no event {given.eventId!r}; list events with calendar_events"})
        automation = self.store.add_automation(given, self.scheduler.clock())
        self.scheduler.wake()
        next_at = automation.nextRunAt.astimezone(tz).isoformat() if automation.nextRunAt else None
        return json.dumps({"created": automation.id, "title": automation.title, "next": next_at})


def calendar_tools(store: CalendarStore, scheduler: Scheduler, board: WidgetBoard, timezone: str) -> list[Tool]:
    """The calendar tools, sharing one store and scheduler."""
    return [
        CalendarEventsTool(store, board, timezone, scheduler.clock),
        CalendarAddEventTool(store, scheduler, timezone),
        AutomationCreateTool(store, scheduler, timezone),
    ]


CALENDAR_TOOL_NAMES = frozenset({"calendar_events", "calendar_add_event", "automation_create"})
