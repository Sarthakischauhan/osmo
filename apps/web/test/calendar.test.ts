import { describe, expect, it } from "vitest";
import { addDays, calendarApi, dragWindow, gridMinutes, isoWithOffset, placement, rangeLabel, spanLabel, taskOrigin, taskPrompt, triggerLabel, weekStart } from "../src/lib/calendar";

describe("the week grid", () => {
  it("starts weeks on Monday and labels the range like the mockup", () => {
    const start = weekStart(new Date(2026, 10, 21, 14, 30));
    expect([start.getDate(), start.getDay(), start.getHours()]).toEqual([16, 1, 0]);
    expect(rangeLabel(start)).toBe("Nov 16–22, 2026");
    expect(rangeLabel(weekStart(new Date(2026, 11, 2)))).toBe("Nov 30 – Dec 6, 2026");
    expect(addDays(start, 7).getDate()).toBe(23);
  });

  it("places spans at 36px an hour from 8 AM and clamps them to 8 AM–10 PM", () => {
    expect(placement(new Date(2026, 10, 21, 14), new Date(2026, 10, 21, 15))).toEqual({ top: 216, height: 36 });
    expect(placement(new Date(2026, 10, 21, 9, 30), new Date(2026, 10, 21, 10, 30))).toEqual({ top: 54, height: 36 });
    expect(placement(new Date(2026, 10, 21, 6), new Date(2026, 10, 21, 9))).toEqual({ top: 0, height: 36 });
    expect(placement(new Date(2026, 10, 21, 23), new Date(2026, 10, 21, 23, 30)).top).toBe(504);
    expect(spanLabel(new Date(2026, 10, 21, 14), new Date(2026, 10, 21, 15))).toBe("2:00–3:00");
  });

  it("turns a drag down a day column into a quarter-hour window, whichever way it goes", () => {
    expect(gridMinutes(0, 36)).toBe(0);
    expect(gridMinutes(53, 36)).toBe(75); // 1h28m down snaps to 1h15m, 9:15
    expect(gridMinutes(-20, 36)).toBe(0);
    expect(gridMinutes(10_000, 36)).toBe(14 * 60 - 15);
    expect(gridMinutes(72, 72, 30)).toBe(60);
    const day = new Date(2026, 11, 16);
    const down = dragWindow(day, gridMinutes(54, 36), gridMinutes(117, 36));
    expect(spanLabel(down.start, down.end)).toBe("9:30–11:30");
    const up = dragWindow(day, 120, 60);
    expect([up.start.getHours(), up.start.getMinutes(), up.end.getHours(), up.end.getMinutes()]).toEqual([9, 0, 10, 15]);
    expect(dragWindow(day, 0, 0).end.getTime() - dragWindow(day, 0, 0).start.getTime()).toBe(15 * 60_000);
    expect(placement(down.start, down.end)).toEqual({ top: 54, height: 72 });
  });

  it("labels triggers and writes local times with their offset", () => {
    expect(triggerLabel({ trigger: "event_end", offsetMinutes: 0, rrule: null })).toBe("At event end");
    expect(triggerLabel({ trigger: "event_start", offsetMinutes: -10, rrule: null })).toBe("At event start − 10 min");
    expect(triggerLabel({ trigger: "time", offsetMinutes: 0, rrule: "FREQ=DAILY" })).toBe("On a schedule");
    expect(isoWithOffset(new Date(2026, 10, 21, 14))).toMatch(/^2026-11-21T14:00:00[+-]\d\d:\d\d$/);
  });
});

describe("the calendar API", () => {
  it("asks for a week with offsets and reads occurrences and ticks", async () => {
    const asked: string[] = [];
    const api = calendarApi(async (input) => {
      asked.push(input);
      return new Response(JSON.stringify({ occurrences: [{ eventId: "e", title: "Run", start: "2026-11-22T11:00:00-08:00", end: "2026-11-22T12:00:00-08:00" }], events: [], ticks: [{ automationId: "a", title: "Brief", at: "2026-11-16T08:00:00-08:00" }] }));
    });
    const week = await api.week(new Date(2026, 10, 16), new Date(2026, 10, 23));
    expect(week.occurrences[0]?.title).toBe("Run");
    expect(week.ticks[0]?.title).toBe("Brief");
    expect(asked[0]).toContain("/api/calendar/events?start=2026-11-16T00%3A00%3A00");
  });

  it("reads the tasks automations started and says where each came from", async () => {
    const api = calendarApi(async (input) => {
      expect(input).toBe("/api/automations/tasks");
      return new Response(JSON.stringify({ links: [
        { runId: "r1", threadId: "t1", automationId: "a1", title: "Weekly notes", at: "2026-11-21T15:00:00-08:00", status: "ok", trigger: "event_end", eventId: "e1", eventTitle: "Weekly notes" },
        { runId: "r2", threadId: "t2", automationId: "a2", title: "Brief", at: "2026-11-21T08:00:00-08:00", status: "started", trigger: "time" },
      ] }));
    });
    const [weekly, brief] = await api.tasks();
    expect(taskOrigin(weekly!)).toBe("Weekly notes · end of \u201cWeekly notes\u201d");
    expect(taskOrigin(brief!)).toBe("Brief");
    expect(taskOrigin({ ...weekly!, trigger: "event_start", eventTitle: "Standup" })).toBe("Weekly notes · start of \u201cStandup\u201d");
  });
});

describe("taskPrompt", () => {
  it("drops the origin note the agent got, keeping the prompt's own paragraphs", () => {
    const task = "Summarize the week.\n\nKeep it short.\n\n(This is the Osmo automation “Weekly”, run on Fri Nov 20 at 3:30 PM. Nobody is watching it run: a step that needs approval waits for the user in Tasks.)";
    expect(taskPrompt(task)).toBe("Summarize the week.\n\nKeep it short.");
    expect(taskPrompt("Fix the build (the CI one)")).toBe("Fix the build (the CI one)");
  });
});
