import { ConvexError } from "convex/values";

export type LocalDate = string;
export type IsoWeek = string;

const dayMs = 86_400_000;
const weekMs = 7 * dayMs;
const firstLocalDate = "0000-01-03";
const lastLocalDate = "9999-12-31";

function utcDate(date: LocalDate) {
  const parsed = new Date(`${date}T00:00:00Z`);
  // January 1–2 of year 0000 belong to a signed ISO week-year.
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date < firstLocalDate ||
    date > lastLocalDate ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new ConvexError("INVALID_DATE");
  }
  return parsed;
}

export function validateLocalDate(date: string): LocalDate {
  utcDate(date);
  return date;
}

function mondayOf(date: Date) {
  return date.getTime() - ((date.getUTCDay() + 6) % 7) * dayMs;
}

function firstMondayOfYear(year: string) {
  return mondayOf(utcDate(`${year}-01-04`));
}

export function weekOf(date: LocalDate): IsoWeek {
  const monday = mondayOf(utcDate(date));
  // Thursday is always in the calendar year that names this ISO week.
  const year = String(new Date(monday + 3 * dayMs).getUTCFullYear()).padStart(
    4,
    "0",
  );
  const week = (monday - firstMondayOfYear(year)) / weekMs + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function weekBounds(week: IsoWeek): {
  start: LocalDate;
  end: LocalDate;
} {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 53)
    throw new ConvexError("INVALID_WEEK");
  const monday = firstMondayOfYear(match[1]) + (Number(match[2]) - 1) * weekMs;
  if (new Date(monday + 3 * dayMs).getUTCFullYear() !== Number(match[1]))
    throw new ConvexError("INVALID_WEEK");
  const sunday = new Date(monday + 6 * dayMs);
  return {
    start: new Date(monday).toISOString().slice(0, 10),
    end:
      sunday.getUTCFullYear() > 9999
        ? lastLocalDate
        : sunday.toISOString().slice(0, 10),
  };
}

export function shiftWeek(date: LocalDate, offset: -1 | 1): IsoWeek {
  const shifted = new Date(utcDate(date).getTime() + offset * weekMs);
  return weekOf(shifted.toISOString().slice(0, 10));
}

export function splitProgressDates(
  start: LocalDate,
  end: LocalDate,
): Array<{ week: IsoWeek; start: LocalDate; end: LocalDate }> {
  const first = utcDate(start);
  const last = utcDate(end);
  if (start > end) throw new ConvexError("INVALID_PROGRESS_RANGE");
  if (last.getTime() - first.getTime() >= 84 * dayMs)
    throw new ConvexError("PROGRESS_RANGE_TOO_LONG");

  const slices = [];
  let date = start;
  while (true) {
    const week = weekOf(date);
    const weekEnd = weekBounds(week).end;
    const sliceEnd = weekEnd < end ? weekEnd : end;
    slices.push({ week, start: date, end: sliceEnd });
    if (sliceEnd === end) return slices;
    date = new Date(utcDate(sliceEnd).getTime() + dayMs)
      .toISOString()
      .slice(0, 10);
  }
}
