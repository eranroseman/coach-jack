import { validateLocalDate } from "../convex/domain/isoCalendar";

const dayMs = 86_400_000;

export function localCalendar(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    calendar: "gregory",
    numberingSystem: "latn",
    timeZone,
    era: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  // Represent the zone's wall-clock fields in UTC so Date arithmetic does not
  // consult the browser's own zone.
  function wallTimeAt(epochMs: number) {
    const fields = Object.fromEntries(
      formatter.formatToParts(epochMs).map(({ type, value }) => [type, value]),
    );
    const year = Number(fields.year);
    const clock = new Date(epochMs);
    clock.setUTCFullYear(
      fields.era === "BC" ? 1 - year : year,
      Number(fields.month) - 1,
      Number(fields.day),
    );
    clock.setUTCHours(
      Number(fields.hour),
      Number(fields.minute),
      Number(fields.second),
    );
    return clock;
  }

  return {
    dateAt(epochMs: number) {
      const [date] = wallTimeAt(epochMs).toISOString().split("T");
      return validateLocalDate(date);
    },
    nextDayAt(epochMs: number) {
      const midnight = wallTimeAt(epochMs).setUTCHours(24, 0, 0, 0);
      const before = midnight - dayMs;
      const after = midnight + dayMs;
      const earlierOffset = wallTimeAt(before).getTime() - before;
      const laterOffset = wallTimeAt(after).getTime() - after;
      const first = midnight - Math.max(earlierOffset, laterOffset);
      const second = midnight - Math.min(earlierOffset, laterOffset);
      if (first > epochMs && wallTimeAt(first).getTime() === midnight)
        return first;
      if (second > epochMs && wallTimeAt(second).getTime() === midnight)
        return second;

      // A forward offset change can skip midnight or the entire date.
      // Find the transition that enters the next available local date.
      let low = Math.max(before, epochMs);
      let high = after;
      while (high - low > 1) {
        const middle = low + Math.floor((high - low) / 2);
        if (wallTimeAt(middle).getTime() >= midnight) high = middle;
        else low = middle;
      }
      return high;
    },
  };
}
