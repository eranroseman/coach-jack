/** The calendar date in the record's time zone, as YYYY-MM-DD. */
export function localDate(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The ISO week that contains a date, such as 2026-W53. */
export function isoWeek(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  // The week belongs to the year that contains its Thursday.
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const number = Math.ceil(
    ((day.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7,
  );
  return `${year}-W${String(number).padStart(2, "0")}`;
}
