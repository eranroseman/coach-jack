import { Temporal } from "@js-temporal/polyfill";
import { weekBounds } from "../convex/domain/calendar";

export function formatDate(date: string) {
  return Temporal.PlainDate.from(date).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatTime(time: string) {
  return Temporal.PlainTime.from(time).toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatDateRange(start: string, end: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`));
}

export function formatWeek(week: string) {
  const { start, end } = weekBounds(week);
  return formatDateRange(start, end);
}
