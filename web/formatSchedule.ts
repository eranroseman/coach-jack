import type { Pillar } from "../convex/domain/actions";
import { weekBounds } from "../convex/domain/isoCalendar";

const dates = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const times = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});
const ranges = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(date: string) {
  return dates.format(new Date(`${date}T12:00:00Z`));
}

export function formatTime(time: string) {
  return times.format(new Date(`1970-01-01T${time}Z`));
}

export function formatDateRange(start: string, end: string) {
  return ranges.formatRange(
    new Date(`${start}T00:00:00Z`),
    new Date(`${end}T00:00:00Z`),
  );
}

export function formatWeek(week: string) {
  const { start, end } = weekBounds(week);
  return formatDateRange(start, end);
}

export const pillarLabels: Record<Pillar, string> = {
  movement: "Physical activity",
  nutrition: "Nutrition",
  sleep: "Restorative sleep",
  stress: "Stress management",
  connection: "Positive social connection",
  substances: "Avoidance of risky substances",
};
