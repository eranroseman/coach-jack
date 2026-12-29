import { expect, test } from "vitest";
import { localCalendar } from "./localCalendar";

test.each([
  [
    "America/Chicago",
    "2026-03-08T06:15:00Z",
    "2026-03-09T05:00:00Z",
    "2026-03-09",
  ],
  [
    "America/Chicago",
    "2026-11-01T05:15:00Z",
    "2026-11-02T06:00:00Z",
    "2026-11-02",
  ],
  [
    "America/Santiago",
    "2026-09-05T13:00:00Z",
    "2026-09-06T04:00:00Z",
    "2026-09-06",
  ],
  [
    "America/Havana",
    "2026-10-31T19:00:00Z",
    "2026-11-01T04:00:00Z",
    "2026-11-01",
  ],
  [
    "Pacific/Apia",
    "2011-12-29T22:00:00Z",
    "2011-12-30T10:00:00Z",
    "2011-12-31",
  ],
  [
    "Asia/Kathmandu",
    "2026-12-29T15:00:00Z",
    "2026-12-29T18:15:00Z",
    "2026-12-30",
  ],
])(
  "finds the next local date in %s after %s",
  (zone, start, boundary, date) => {
    const calendar = localCalendar(zone);
    const nextDay = calendar.nextDayAt(Date.parse(start));

    expect(nextDay).toBe(Date.parse(boundary));
    expect(calendar.dateAt(nextDay - 1)).toBe(
      calendar.dateAt(Date.parse(start)),
    );
    expect(calendar.dateAt(nextDay)).toBe(date);
  },
);
